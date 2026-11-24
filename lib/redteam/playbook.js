/**
 * 战法库（playbook）：把 skills/redteam/ 里的 40 篇说明书变成可执行编排。
 *
 * 设计约束（和本目录其它模块一致）：
 *   · 零外部依赖，只用 node: 内置能力；
 *   · 表结构用 CREATE TABLE IF NOT EXISTS 幂等建，挂在**知识库**（knowledge.db，和 poc 同库）里：
 *     战法目录是全局的（跨舵标复用），只有 playbook_run 带 engagement 列；
 *     资产/漏洞/得分仍在舵标库 assets.db，跨库关联靠 asset_id + engagement 两个字段，不做 SQL JOIN；
 *   · 内置战法只写「先决条件 + 步骤 + 判定 + 回退」，不写死任何目标地址——目标永远来自资产库；
 *   · 每次跑一条战法都会把 current_seq 落在 playbook_run 上，模型下一轮直接用 run_id 续，
 *     不靠上下文记忆（长会话压缩之后上下文会丢，库不会）。
 *
 * 和 skill 的关系：skill 是「怎么用某个工具」的说明书，playbook 是「什么时候用哪个 skill」的编排。
 * 两者都是磁盘文件，但 playbook 带状态（跑到第几步、哪一步失败了、失败原因），所以必须入库。
 */

/** 与 schema.js 保持同一套时间格式：ISO 8601 带时区偏移。 */
function nowIso() {
  const d = new Date()
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  const abs = Math.abs(off)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export const PLAYBOOK_DDL = `
CREATE TABLE IF NOT EXISTS playbook (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stage TEXT,
  category TEXT,
  summary TEXT,
  prerequisites TEXT,
  exit_criteria TEXT,
  source_skills TEXT,
  builtin INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS playbook_step (
  playbook_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  tool TEXT,
  action TEXT,
  expect TEXT,
  fallback TEXT,
  score TEXT,
  PRIMARY KEY (playbook_id, seq)
);
CREATE TABLE IF NOT EXISTS playbook_run (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engagement TEXT NOT NULL,
  playbook_id TEXT NOT NULL,
  asset_id INTEGER,
  status TEXT DEFAULT 'running',
  current_seq INTEGER DEFAULT 1,
  notes TEXT,
  auto INTEGER DEFAULT 1,
  started_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_playbook_run_eng ON playbook_run(engagement, status);
`

/* ------------------------------------------------------------------ *
 * 内置战法：8 条覆盖「外网打点 → 内网横向 → 域控 → 收尾」全链。
 * prerequisites 里只放「能判定」的东西：端口、服务名、指纹关键词、标签、已有资产状态。
 * 判定不了的东西（比如"这个站很好打"）不写进去，否则匹配会变成玄学。
 * ------------------------------------------------------------------ */
export const BUILTIN_PLAYBOOKS = [
  {
    id: 'external-recon',
    name: '外网资产测绘',
    stage: 'recon',
    category: '信息收集',
    summary: '从企业名/域名/证书出发把外网暴露面摸全：主域、子域、旁站、C 段、云存储。目标是把 asset 表填到「能按 C 段和域名双维度看」的程度。',
    prerequisites: { ports: [], services: [], fingerprints: [], tags: [], needs: ['一个已知域名或企业名'] },
    exit_criteria: '每个主域至少有一条 asset_name 记录；每个开放端口都有 banner 或指纹；C 段归属已落 segment。',
    source_skills: ['passive-recon', 'fofa-recon', 'recon-pipeline', 'web-fingerprint'],
    steps: [
      { seq: 1, title: '被动收集：证书透明度 + 搜索引擎 + 企查类', tool: 'redteam_asset_add', action: '用 passive-recon 的算子把 crt.sh / FOFA / Hunter 的语法跑一遍，结果逐条 redteam_asset_add（provenance=passive，带 tool 名）', expect: '资产表新增条目，segment_cidr 自动归段', fallback: '单一数据源被限流就换源，别在同一源上重试超过 3 次', score: null },
      { seq: 2, title: '子域枚举与存活确认', tool: 'redteam_asset_link', action: 'subfinder/oneforall 出子域 → httpx 探活 → 存活的用 redteam_asset_link 把域名挂到 IP 资产上', expect: 'asset_name 有 A 记录，port 有 80/443 且 title 非空', fallback: '解析不到就说明是泛解析或已下线，直接丢弃不要入库', score: null },
      { seq: 3, title: '端口与服务指纹', tool: 'redteam_asset_test', action: 'fscan/nmap 快速段扫（前 2000 端口）→ 对 Web 端口跑 whatweb/wappalyzer，指纹进 fingerprint 表', expect: '每个 Web 端口至少一条 fingerprint（vendor/product/version）', fallback: '指纹识别空手就退化成「端口 + banner」，不要把未知当无风险', score: null },
      { seq: 4, title: '旁站与 C 段扩展', tool: 'redteam_asset_query', action: '按 segment_cidr 看整段，把同段内 200/403 的站点都登记；云存储桶单独打 tag=cloud-storage', expect: 'segment 表覆盖率 = 已探测 IP / 段内 IP 数', fallback: '段太大（/16 以上）先抽样 1/16 再决定是否扩', score: null },
      { seq: 5, title: '收敛成可执行清单', tool: 'redteam_asset_next', action: 'redteam_asset_next 拿「下一步该打谁」清单，按 priority 排序后交给 web-entry 战法', expect: '得到 ≥1 个 priority=high 的 Web 入口', fallback: '清单为空说明测绘没收敛，回到第 3 步补指纹', score: 'recon' },
    ],
  },
  {
    id: 'web-entry',
    name: 'Web 打点',
    stage: 'initial-access',
    category: '入口获取',
    summary: '对单个 Web 目标从指纹走到可用入口：未授权访问 / 弱口令 / 已知 CVE / 文件上传 / 反序列化。拿到 shell 后立刻转 webshell 与 tunnel 两条战法。',
    prerequisites: { ports: [80, 443, 8080, 8443, 8000, 9000], services: ['http', 'https'], fingerprints: ['nginx', 'tomcat', 'weblogic', 'shiro', 'spring', 'struts', 'fastjson', 'thinkphp', 'php', 'asp.net', 'jenkins', 'gitlab', 'nacos'], tags: [], needs: ['至少一个 Web 端口 + 指纹'] },
    exit_criteria: '拿到 webshell 或有效凭据或可复现的未授权数据读取；每条都要有 http_evidence 原始请求响应。',
    source_skills: ['web-fingerprint', 'dir-bruteforce', 'unauth-exploit', 'nuclei-scan', 'webshell-toolkit', 'oob-verify'],
    steps: [
      { seq: 1, title: '指纹定版本', tool: 'redteam_asset_test', action: 'whatweb + 手工看 favicon/JS 注释/报错页，把 vendor/product/version 写进 fingerprint', expect: 'version 精确到小版本（决定后面能不能用现成 CVE）', fallback: '版本拿不到就走「行为指纹」：错误页特征、默认路径、Cookie 名', score: null },
      { seq: 2, title: '敏感路径与未授权', tool: 'redteam_asset_query', action: 'dirsearch/ffuf 跑通用字典 + 各组件默认路径（/actuator、/nacos、/console、/druid）；命中 200 的先判断是否需要登录', expect: '至少一条未授权可读的敏感接口（heapdump/env/swagger）', fallback: '全部 302 到登录页就转弱口令，别在目录爆破上耗时间', score: 'unauth' },
      { seq: 3, title: '已知漏洞验证', tool: 'redteam_vuln_add', action: '按指纹查 kb（redteam_kb scope=cve）→ 拉对应 nuclei 模板跑一遍；命令执行类必须用 OAST 回连确认，不能只看响应回显', expect: 'vuln 表出现 status=confirmed 且带 http_evidence', fallback: '模板不命中就手工构造（Shiro rememberMe、Fastjson @type、Log4j ${jndi}）', score: 'rce' },
      { seq: 4, title: '拿入口', tool: 'redteam_webshell_add', action: '上传/写文件/反序列化拿 webshell，立刻 redteam_webshell_add（含 url + pass_key + privilege）', expect: 'webshell 表 status=alive，能执行 id/whoami', fallback: '命令执行不回显就走 OAST 外带（dnslog）或盲写文件到 web 目录', score: 'webshell' },
      { seq: 5, title: '留证与转场', tool: 'redteam_http_evidence_add', action: '把每一步的原始请求响应存证据；然后转 pivot-tunnel 建隧道，或 brute-and-reuse 抓本机配置里的口令', expect: '证据齐、隧道或凭据至少一条', fallback: '入口不稳（webshell 时好时坏）先做持久化再谈横向', score: null },
    ],
  },
  {
    id: 'brute-and-reuse',
    name: '口令攻击与凭据复用',
    stage: 'credential',
    category: '凭据',
    summary: '只打「能打且值得打」的认证面：先撞已知用户名 + 弱口令，再找配置文件/数据库/内存里的明文，最后做跨系统复用。撞库前必须确认不会锁账号。',
    prerequisites: { ports: [22, 23, 445, 1433, 3306, 5432, 6379, 3389, 8080], services: ['ssh', 'smb', 'mssql', 'mysql', 'postgres', 'redis', 'rdp'], fingerprints: [], tags: [], needs: ['认证面 + 至少一个已知用户名'] },
    exit_criteria: 'credential 表有可用凭据，且 access_session 证明真的能登进去（凭据不算账号）。',
    source_skills: ['credential-attack', 'fscan-intranet', 'host-post-exploit', 'lateral-movement'],
    steps: [
      { seq: 1, title: '枚举用户名', tool: 'redteam_asset_query', action: '从 Web 登录页报错、OAuth 回调、邮件地址、GitHub 泄露里收集用户名，先去重再动手', expect: '拿到 ≥3 个真实用户名', fallback: '拿不到就走「单用户名 + 常见弱口令」，别用 admin 撞到锁定', score: null },
      { seq: 2, title: '选对协议与字典', tool: 'redteam_credential_add', action: '按服务选工具：hydra（ssh/ftp/rdp）、crackmapexec（smb/winrm）、自定义脚本（Web 登录）；字典用企业名 + 年份 + 季节变体', expect: '命中一条有效凭据', fallback: '连续 5 次失败就停，换协议或换目标——锁定比没打进去更糟', score: 'credential' },
      { seq: 3, title: '找明文口令', tool: 'redteam_credential_add', action: 'webshell 上翻 .env / config.php / application.yml / web.config / 数据库连接串 / 浏览器保存的密码', expect: '拿到数据库或中间件口令', fallback: '配置加密就找解密脚本（ druid / nacos 的默认 key）', score: 'credential' },
      { seq: 4, title: '落地成访问会话', tool: 'redteam_access_add', action: '用凭据真的登一次（ssh/smb/数据库客户端），把 access_session 记下来，privilege 写清是 user 还是 admin', expect: 'access_session 有一条 host + username + method', fallback: '登不进说明凭据过期或限源 IP，回头找内网跳板', score: 'access' },
      { seq: 5, title: '跨系统复用', tool: 'redteam_credential_list', action: '同一个口令在其它主机/服务上再试（尤其 445 与 3389），命中就横向', expect: '复用成功 ≥1 台', fallback: '全域同口令很少见，别把时间全压在复用上', score: 'lateral' },
    ],
  },
  {
    id: 'pivot-tunnel',
    name: '隧道与枢轴',
    stage: 'pivot',
    category: '通道',
    summary: '把「一个点」变成「一片网」：在已控主机上建 socks/端口转发，确认能到达哪些内网段，并把隧道登记进库供后续所有角色复用。',
    prerequisites: { ports: [], services: [], fingerprints: [], tags: [], needs: ['至少一个已控主机（webshell 或 access_session）'] },
    exit_criteria: 'tunnel 表有 entry_kind=webshell|access 的隧道，且从本机能 curl 通内网目标。',
    source_skills: ['suo5-tunnel', 'frp-tunnel', 'chisel-tunnel', 'shell-handler', 'vps-reverse-shell'],
    steps: [
      { seq: 1, title: '判断出网方向', tool: 'redteam_preflight', action: '在已控主机上测：能不能直连外网、能不能回连 VPS、DNS 能不能出（这三件事决定用正向还是反向隧道）', expect: '明确 outbound=yes/no 与可用端口', fallback: '完全不出网就只能做内网正向，靠已有入口当跳板', score: null },
      { seq: 2, title: '建隧道', tool: 'redteam_tunnel_add', action: '出网：suo5/chisel 反向到 VPS；不出网：frp 正向或 ssh -L；每条都记 listen + entry + reach（能到哪些段）', expect: '本机 socks5 端口可连，能访问内网 HTTP', fallback: '被流量设备拦就换协议（http 伪装 / websocket / dns 隧道）', score: 'tunnel' },
      { seq: 3, title: '验证可达面', tool: 'redteam_pivot_probe', action: '通过隧道扫 3 个最常见网段的前 200 端口，确认哪些段真的活着', expect: '得到 ≥1 个内网存活段', fallback: '全不通说明隧道只到单机，回头确认路由与 ACL', score: null },
      { seq: 4, title: '登记并交给内网战法', tool: 'redteam_tunnel_update', action: '把 tunnel.status 设为 alive，reach 写实测可达段，然后转 intranet-sweep', expect: '后续角色能 redteam_tunnel_list 直接复用，不用重建', fallback: '隧道不稳定就做多路（webshell + 独立进程各一条）', score: null },
    ],
  },
  {
    id: 'intranet-sweep',
    name: '内网横向扫描',
    stage: 'lateral',
    category: '横向',
    summary: '在隧道之上做内网资产测绘与弱点定位：先找存活、再找认证面、再找「一台机器上的多个漏洞」。禁止无差别全端口轰炸。',
    prerequisites: { ports: [], services: [], fingerprints: [], tags: [], needs: ['一条 alive 隧道或一台已控主机'] },
    exit_criteria: '内网资产入库且标出 ≥3 个高价值目标（域控候选、数据库、运维跳板）。',
    source_skills: ['fscan-intranet', 'gogo-intranet', 'netspy-recon', 'network-device', 'active-scan', 'asset-deep-scan'],
    steps: [
      { seq: 1, title: '快速存活与常见端口', tool: 'redteam_asset_add', action: 'fscan -h <cidr> -p 21,22,80,135,139,443,445,1433,3306,3389,5432,6379,8080,9200 —— 先只跑这些，别全端口', expect: '存活主机与开放端口入库', fallback: '被 IDS 拦就降速（-t 5）或改用 gogo 的 smart 模式', score: null },
      { seq: 2, title: '找域与运维面', tool: 'redteam_domain_index', action: '看 88/389/445 判断域控候选；看 8080/8443 找运维平台（Jenkins/禅道/Nacos）；看 1433/3306/6379 找数据', expect: '标出域控候选与数据库清单', fallback: '没有域就走单机提权路线', score: null },
      { seq: 3, title: '弱点定向验证', tool: 'redteam_vuln_add', action: '对每个高价值目标只打「有把握的」：永恒之蓝类、Weblogic、未授权 Redis、弱口令；每条都要证据', expect: 'vuln 表新增 confirmed 条目', fallback: '批量打点容易触发告警，一台一台来', score: 'vuln' },
      { seq: 4, title: '选主攻方向', tool: 'redteam_attack_path', action: '用攻击路径图谱算「从当前入口到域控/核心库」的最短可行路径，缺哪环补哪环', expect: '得到一条 ≤3 跳的可行路径', fallback: '路径过长就先扩入口（多拿 1–2 台跳板）', score: null },
    ],
  },
  {
    id: 'ad-takeover',
    name: '域控攻击',
    stage: 'impact',
    category: '域',
    summary: '从「一台域内机器」到「域管理员」：先摸域结构，再打 Kerberos/ACL/委派，最后拿 DCSync 或域控本地管理员。每一步都要留证据。',
    prerequisites: { ports: [88, 389, 445, 636, 3268], services: ['ldap', 'kerberos', 'smb'], fingerprints: ['active directory', 'exchange'], tags: ['domain-controller'], needs: ['域内一台已控主机 + 一个域用户'] },
    exit_criteria: '拿到域管凭据或域控本地管理员，且有 DCSync / Golden Ticket 之类可复现证据。',
    source_skills: ['ad-attack', 'credential-attack', 'lateral-movement', 'host-post-exploit'],
    steps: [
      { seq: 1, title: '摸域结构', tool: 'redteam_domain_index', action: 'bloodhound-python / adfind 拉用户、组、计算机、OU、GPO；重点看「谁对谁有 GenericAll/WriteDACL」', expect: '得到域内对象图与可疑 ACL', fallback: '采集被拦就用 net group / dsquery 手工拉关键组', score: null },
      { seq: 2, title: 'Kerberos 面', tool: 'redteam_credential_add', action: 'AS-REP roasting（无预认证账号）、Kerberoasting（SPN 账号）→ hashcat 离线破解；注意 rc4 与 aes 的取舍', expect: '拿到一个可破解的 hash 并破出明文', fallback: '破不出来就转 ACL 滥用（GenericAll 改密码）', score: 'credential' },
      { seq: 3, title: '委派与 ACL 滥用', tool: 'redteam_access_add', action: '非约束委派（printbug/SpoolSample）、约束委派（S4U2Self）、基于资源的约束委派；每步都落 access_session', expect: '拿到一台机器的机器账户或域管会话', fallback: '全被硬化就找 Exchange（WriteDACL → DCSync 权限）', score: 'access' },
      { seq: 4, title: '拿域控', tool: 'redteam_chain_add', action: 'DCSync 拉 krbtgt 与域管 hash；或直接登域控（若已拿到域管凭据）；立刻记 attack_step 与证据', expect: 'ntds.dit 或 krbtgt hash 到手', fallback: 'DCSync 被拦就做 Golden Ticket（需要 krbtgt hash，回到上一步）', score: 'domain' },
    ],
  },
  {
    id: 'cloud-k8s',
    name: '云与 K8s 侧翼',
    stage: 'lateral',
    category: '云',
    summary: '当边界打不动时的侧翼：暴露的云存储、云函数、K8s API、CI/CD、镜像仓库、元数据服务。经常比正面好打，而且直接给凭据。',
    prerequisites: { ports: [6443, 10250, 2379, 8080, 9000, 5000], services: ['kubernetes', 'docker', 'registry', 'minio'], fingerprints: ['kube', 'harbor', 'gitlab', 'jenkins', 'argo'], tags: ['cloud-storage'], needs: ['一个云厂商线索（域名/IP 归属/证书）'] },
    exit_criteria: '拿到云凭据（AK/SK、token）或 K8s 集群权限，且能证明影响面。',
    source_skills: ['cloud-k8s', 'supply-chain', 'ai-agent-attack', 'mobile-code-recon'],
    steps: [
      { seq: 1, title: '找暴露面', tool: 'redteam_asset_query', action: 'OSS/S3 桶名爆破（企业名 + 常见后缀）、K8s 6443/10250 未授权、Harbor/MinIO 弱口令、GitLab 公开仓库', expect: '至少一个可读的桶或未授权 API', fallback: '全私有就转 CI/CD：看 GitHub Actions / Jenkins 的公开构建日志', score: null },
      { seq: 2, title: '拿凭据', tool: 'redteam_credential_add', action: '桶里翻 .env / id_rsa / AK；K8s 未授权读 secrets；容器内打元数据服务 169.254.169.254 拿实例角色', expect: '拿到 AK/SK 或 serviceaccount token', fallback: '元数据被 IMDSv2 挡住就找 SSRF 打进去', score: 'credential' },
      { seq: 3, title: '扩权', tool: 'redteam_access_add', action: 'AK 权限枚举（enumerate-iam）、K8s RBAC 看能不能 create pod / get secret；能建 pod 就挂宿主目录', expect: '从单点权限扩到集群或账号级', fallback: '权限太窄就回到第 1 步找第二个入口', score: 'access' },
      { seq: 4, title: '落到业务数据', tool: 'redteam_data_proof', action: '读对象存储/数据库里的业务数据做影响证明（只取最小样本 + 哈希，不外传全量）', expect: 'data_proof 有一条可核验的样本记录', fallback: '数据加密就先证明「能读到 schema」，别硬来', score: 'data' },
    ],
  },
  {
    id: 'cleanup-and-report',
    name: '收尾与报告',
    stage: 'closeout',
    category: '收尾',
    summary: '演练结束不是打完就走：清痕迹、留证据、按得分规则自查覆盖、出报告。没落库的成果等于没发生。',
    prerequisites: { ports: [], services: [], fingerprints: [], tags: [], needs: ['本轮有可报告成果'] },
    exit_criteria: 'cleanup_item 全部 done；score_hit 覆盖所有得分点；report 能一键导出且每条结论可复现。',
    source_skills: ['opsec-hygiene', 'score-coverage', 'specialist-paths'],
    steps: [
      { seq: 1, title: '痕迹清理', tool: 'redteam_cleanup', action: '删上传文件、删计划任务、还原配置、撤 webshell（或按演练要求保留并登记）；每条清理动作落 cleanup_item', expect: 'cleanup_item 无 pending', fallback: '删不掉的（比如改了域策略）必须写进报告的「遗留风险」', score: null },
      { seq: 2, title: '证据补齐', tool: 'redteam_shot_add', action: '每个得分点都要有截图或原始请求响应；缺图的补图，缺请求的补 http_evidence', expect: '每个 score_hit 都能点开证据', fallback: '现场已过就补时间线 + 日志，别编造', score: null },
      { seq: 3, title: '得分覆盖自查', tool: 'redteam_score_report', action: '跑得分报告，看哪些 score_point 还没命中；能补的回去补，补不了的写「未覆盖原因」', expect: '覆盖率达到本轮目标', fallback: '时间不够就优先保高分行（RCE/域控/数据）', score: null },
      { seq: 4, title: '出报告', tool: 'redteam_report', action: 'redteam_report 出 markdown，检查：每条结论有证据、每步可复现、影响面写清、修复建议具体到配置项', expect: '报告可直接交付', fallback: '报告被审核打回就把「复现步骤」写到命令级', score: null },
    ],
  },
]

/** 幂等建表。任何入口（工具/面板/CLI）第一次用到 playbook 时调一次即可。 */
export function ensurePlaybookSchema(db) {
  db.exec(PLAYBOOK_DDL)
  /* 老库补列：auto 是 2.4.0 加的（自动推进开关），CREATE TABLE IF NOT EXISTS 不会给已存在的表加列。 */
  try {
    const cols = db.prepare('PRAGMA table_info(playbook_run)').all().map((c) => c.name)
    if (!cols.includes('auto')) db.exec('ALTER TABLE playbook_run ADD COLUMN auto INTEGER DEFAULT 1')
  } catch { /* 补列失败不阻断使用：读的时候按默认 1 处理 */ }
  return true
}

/**
 * 写入内置战法。用 INSERT ... ON CONFLICT DO UPDATE 只更新「文案类字段」，
 * 不动 builtin 以外用户自建的战法（id 撞了就跳过），这样升级插件不会覆盖用户改过的步骤。
 */
export function seedPlaybooks(db) {
  ensurePlaybookSchema(db)
  const t = nowIso()
  const insPb = db.prepare(`INSERT INTO playbook(id,name,stage,category,summary,prerequisites,exit_criteria,source_skills,builtin,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, stage=excluded.stage, category=excluded.category, summary=excluded.summary,
      prerequisites=excluded.prerequisites, exit_criteria=excluded.exit_criteria,
      source_skills=excluded.source_skills, builtin=1, updated_at=excluded.updated_at`)
  const insStep = db.prepare(`INSERT INTO playbook_step(playbook_id,seq,title,tool,action,expect,fallback,score)
    VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(playbook_id,seq) DO UPDATE SET
      title=excluded.title, tool=excluded.tool, action=excluded.action,
      expect=excluded.expect, fallback=excluded.fallback, score=excluded.score`)
  let n = 0
  for (const pb of BUILTIN_PLAYBOOKS) {
    insPb.run(pb.id, pb.name, pb.stage, pb.category, pb.summary,
      JSON.stringify(pb.prerequisites || {}), pb.exit_criteria || '',
      JSON.stringify(pb.source_skills || []), t, t)
    for (const s of pb.steps) {
      insStep.run(pb.id, s.seq, s.title, s.tool || '', s.action || '', s.expect || '', s.fallback || '', s.score || '')
    }
    n += 1
  }
  return { seeded: n, steps: BUILTIN_PLAYBOOKS.reduce((a, p) => a + p.steps.length, 0) }
}

function parseJson(text, fallback) {
  try { return JSON.parse(text) } catch { return fallback }
}

/** 战法列表。q 同时匹配 id/name/summary/category。 */
export function listPlaybooks(db, filter = {}) {
  ensurePlaybookSchema(db)
  const where = []
  const args = []
  if (filter.stage) { where.push('stage = ?'); args.push(String(filter.stage)) }
  if (filter.category) { where.push('category = ?'); args.push(String(filter.category)) }
  if (filter.q) {
    where.push('(id LIKE ? OR name LIKE ? OR summary LIKE ? OR category LIKE ?)')
    const like = `%${String(filter.q)}%`
    args.push(like, like, like, like)
  }
  const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 200)
  const rows = db.prepare(`SELECT * FROM playbook ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY stage, id LIMIT ${limit}`).all(...args)
  return rows.map((r) => ({ ...r, prerequisites: parseJson(r.prerequisites, {}), source_skills: parseJson(r.source_skills, []), step_count: db.prepare('SELECT COUNT(*) AS n FROM playbook_step WHERE playbook_id = ?').get(r.id)?.n ?? 0 }))
}

/** 单条战法（含步骤）。 */
export function getPlaybook(db, id) {
  ensurePlaybookSchema(db)
  const row = db.prepare('SELECT * FROM playbook WHERE id = ?').get(String(id))
  if (!row) return null
  const steps = db.prepare('SELECT * FROM playbook_step WHERE playbook_id = ? ORDER BY seq').all(row.id)
  return { ...row, prerequisites: parseJson(row.prerequisites, {}), source_skills: parseJson(row.source_skills, []), steps }
}

/**
 * 先决条件匹配：把「目标已知事实」（端口、服务名、指纹、标签、文本）和战法的 prerequisites 求交集。
 * 打分规则：端口命中权重 1，服务 1.5，指纹 2，标签 3（因为标签是人工确认过的强信号）。
 * 没有任何可匹配先决条件时返回 0 分而不是 null——「无门槛战法」也是有效推荐（比如 external-recon）。
 */
export function matchPlaybooks(db, facts = {}) {
  ensurePlaybookSchema(db)
  const ports = new Set((facts.ports || []).map((p) => Number(p)).filter((n) => Number.isFinite(n)))
  const services = new Set((facts.services || []).map((s) => String(s).toLowerCase()))
  const fingerprints = new Set((facts.fingerprints || []).map((s) => String(s).toLowerCase()))
  const tags = new Set((facts.tags || []).map((s) => String(s).toLowerCase()))
  const hay = `${facts.text || ''}`.toLowerCase()
  const rows = db.prepare('SELECT * FROM playbook').all()
  const scored = []
  for (const row of rows) {
    const pre = parseJson(row.prerequisites, {})
    let score = 0
    let max = 0
    const hits = []
    const misses = []
    for (const p of pre.ports || []) {
      max += 1
      if (ports.has(Number(p))) { score += 1; hits.push(`port:${p}`) } else misses.push(`port:${p}`)
    }
    for (const s of pre.services || []) {
      max += 1.5
      const needle = String(s).toLowerCase()
      if (services.has(needle) || hay.includes(needle)) { score += 1.5; hits.push(`service:${s}`) } else misses.push(`service:${s}`)
    }
    for (const f of pre.fingerprints || []) {
      max += 2
      const needle = String(f).toLowerCase()
      if (fingerprints.has(needle) || hay.includes(needle)) { score += 2; hits.push(`fp:${f}`) } else misses.push(`fp:${f}`)
    }
    for (const tg of pre.tags || []) {
      max += 3
      const needle = String(tg).toLowerCase()
      if (tags.has(needle) || hay.includes(needle)) { score += 3; hits.push(`tag:${tg}`) } else misses.push(`tag:${tg}`)
    }
    const ratio = max === 0 ? 0 : score / max
    scored.push({ id: row.id, name: row.name, stage: row.stage, category: row.category, score: Number(score.toFixed(2)), max, ratio: Number(ratio.toFixed(2)), hits, misses, step_count: db.prepare('SELECT COUNT(*) AS n FROM playbook_step WHERE playbook_id = ?').get(row.id)?.n ?? 0 })
  }
  scored.sort((a, b) => b.ratio - a.ratio || b.score - a.score || a.id.localeCompare(b.id))
  return scored
}

/** 起跑：把 run 落库，返回第一、二步（第二步是「预告」，避免模型跑完第一步忘了下一步）。 */
export function startPlaybookRun(db, engagement, playbookId, options = {}) {
  ensurePlaybookSchema(db)
  const pb = getPlaybook(db, playbookId)
  if (!pb) return { ok: false, error: `未知战法：${playbookId}` }
  if (!pb.steps.length) return { ok: false, error: `战法 ${playbookId} 没有步骤` }
  const eng = String(engagement ?? '').trim()
  if (!eng) return { ok: false, error: '必须给 engagement（舵标 id）：战法进度按舵标隔离，空 id 会让 run 查不到' }
  const t = nowIso()
  const auto = options.auto === false ? 0 : 1
  const info = db.prepare(`INSERT INTO playbook_run(engagement, playbook_id, asset_id, status, current_seq, notes, auto, started_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(
    eng, pb.id, options.asset_id ?? null, 'running', pb.steps[0].seq,
    options.notes ?? null, auto, t, t,
  )
  const runId = Number(info.lastInsertRowid)
  return { ok: true, run_id: runId, auto, playbook: { id: pb.id, name: pb.name, stage: pb.stage }, current: pb.steps[0], next: pb.steps[1] ?? null, total: pb.steps.length }
}

/**
 * 推进：把当前步标记 done/failed/skip，current_seq 移到下一步。
 * 语义故意简单——不自动判定「成功」，因为判定必须来自库里的证据（vuln/webshell/credential 有没有新增）。
 */
export function advancePlaybookRun(db, runId, options = {}) {
  ensurePlaybookSchema(db)
  const run = db.prepare('SELECT * FROM playbook_run WHERE id = ?').get(Number(runId))
  if (!run) return { ok: false, error: `未知 run：${runId}` }
  const pb = getPlaybook(db, run.playbook_id)
  if (!pb) return { ok: false, error: `该战法已不存在：${run.playbook_id}` }
  /* 已结束/已阻塞的 run 不能再推进：原来会把 current_seq 拉回第 1 步重新开跑（审计 A10）。 */
  if (run.status !== 'running') return { ok: false, error: `run #${run.id} 已经 ${run.status}，不能再推进；要重跑请新开一个 run` }
  const status = String(options.status || 'done').toLowerCase()
  if (!['done', 'failed', 'skip', 'blocked'].includes(status)) return { ok: false, error: `status 只能是 done|failed|skip|blocked，收到 ${status}` }
  const current = pb.steps.find((s) => s.seq === Number(run.current_seq)) || pb.steps[0]
  const idx = pb.steps.findIndex((s) => s.seq === current.seq)
  const next = pb.steps[idx + 1] ?? null
  const noteLine = `#${current.seq} ${status}${options.note ? ' — ' + options.note : ''}`
  const notes = run.notes ? `${run.notes}\n${noteLine}` : noteLine
  const t = nowIso()
  const finished = next === null || status === 'blocked'
  db.prepare('UPDATE playbook_run SET status = ?, current_seq = ?, notes = ?, updated_at = ? WHERE id = ?')
    .run(finished ? (status === 'blocked' ? 'blocked' : 'finished') : 'running', next ? next.seq : current.seq, notes, t, run.id)
  return {
    ok: true,
    run_id: run.id,
    playbook_id: pb.id,
    finished,
    just_finished: { seq: current.seq, title: current.title, status },
    current: finished ? null : next,
    next: finished ? null : (pb.steps[idx + 2] ?? null),
    remaining: finished ? 0 : pb.steps.length - (idx + 2),
  }
}

/* ------------------------------------------------------------------ *
 * 自动推进（2.4.0）
 *
 * 旧行为：只有模型显式调 redteam_playbook_run action=advance 才会走下一步，
 * 于是「战法」实际是一张检查表，跑完一圈还得手工对一遍。
 * 新行为：每次工具成功执行后，把「工具名 + 结果正文」喂进来，当前步若对得上就自动打勾。
 *
 * 判定只认两条，且只对**当前步**生效（不跳步）：
 *   1) step.tool === 工具名           —— 最强信号，跑的就是这一步指定的工具；
 *   2) step.expect 里的英文 token 出现在结果正文里 —— 兜底，给没写 tool 的步骤用。
 * 判定结果写进 notes（`自动：redteam_asset_add`），所以事后还能看出「谁点的这一步」。
 * 自动推进可以按 run 关掉（start 时 auto:false，或 setRunAuto 事后改）。
 * ------------------------------------------------------------------ */

function expectTokens(text) {
  return String(text || '').toLowerCase().match(/[a-z0-9_./:-]{4,}/g) || []
}

function matchStep(step, tool, text) {
  const t = String(step?.tool || '').trim()
  if (t && t === tool) return 'tool'
  const hay = String(text || '').toLowerCase()
  if (!hay) return null
  const hit = expectTokens(step?.expect).find((tok) => hay.includes(tok))
  return hit ? 'expect:' + hit : null
}

/** 一次工具结果最多推进一条 run；返回推进了哪些步。 */
export function autoAdvanceFromTool(db, engagement, input = {}) {
  const eng = String(engagement ?? '').trim()
  const tool = String(input.tool || '').trim()
  if (!eng || !tool) return { advanced: [] }
  ensurePlaybookSchema(db)
  const runs = db.prepare(`SELECT * FROM playbook_run WHERE engagement = ? AND status = 'running' AND COALESCE(auto, 1) = 1 ORDER BY id`).all(eng)
  const advanced = []
  for (const run of runs) {
    const pb = getPlaybook(db, run.playbook_id)
    if (!pb) continue
    const cur = pb.steps.find((s) => s.seq === Number(run.current_seq))
    if (!cur) continue
    const why = matchStep(cur, tool, input.text)
    if (!why) continue
    const r = advancePlaybookRun(db, run.id, { status: 'done', note: `自动：${tool}${why === 'tool' ? '' : ' · ' + why}` })
    if (!r.ok) continue
    advanced.push({ run_id: run.id, playbook_id: pb.id, seq: cur.seq, title: cur.title, why, finished: r.finished, current: r.current })
  }
  return { advanced }
}

/** 开关自动推进。 */
export function setRunAuto(db, runId, on) {
  ensurePlaybookSchema(db)
  const run = db.prepare('SELECT id FROM playbook_run WHERE id = ?').get(Number(runId))
  if (!run) return { ok: false, error: `未知 run：${runId}` }
  db.prepare('UPDATE playbook_run SET auto = ?, updated_at = ? WHERE id = ?').run(on ? 1 : 0, nowIso(), run.id)
  return { ok: true, run_id: run.id, auto: on ? 1 : 0 }
}

/** 读一次 run 的完整状态（含每步是否已走过）。 */
export function playbookRunState(db, runId) {
  ensurePlaybookSchema(db)
  const run = db.prepare('SELECT * FROM playbook_run WHERE id = ?').get(Number(runId))
  if (!run) return null
  const pb = getPlaybook(db, run.playbook_id)
  const doneSeq = new Set()
  for (const line of String(run.notes || '').split('\n')) {
    const m = /^#(\d+)\s+(done|failed|skip|blocked)/.exec(line.trim())
    if (m) doneSeq.add(Number(m[1]))
  }
  return {
    run: { id: run.id, engagement: run.engagement, playbook_id: run.playbook_id, status: run.status, current_seq: run.current_seq, auto: run.auto === 0 ? 0 : 1, started_at: run.started_at, updated_at: run.updated_at },
    playbook: pb ? { id: pb.id, name: pb.name, stage: pb.stage } : null,
    steps: (pb?.steps || []).map((s) => ({ ...s, done: doneSeq.has(s.seq), current: s.seq === Number(run.current_seq) })),
    notes: run.notes || '',
  }
}

/** 当前 engagement 的活跃 run（面板与模型都能用）。 */
export function listActiveRuns(db, engagement, limit = 20) {
  ensurePlaybookSchema(db)
  const eng = String(engagement ?? '').trim()
  if (!eng) return []
  return db.prepare(`SELECT r.*, p.name AS playbook_name FROM playbook_run r
    LEFT JOIN playbook p ON p.id = r.playbook_id
    WHERE r.engagement = ? AND r.status = 'running' ORDER BY r.updated_at DESC LIMIT ?`).all(String(engagement), limit)
}

/** 人读渲染：列表 / 单条 / run 状态三种。 */
export function formatPlaybookList(rows) {
  if (!rows.length) return '战法库为空。跑一次 seed 或检查 schema。'
  const lines = [`战法库 ${rows.length} 条：`, '']
  for (const r of rows) {
    lines.push(`· ${r.id}  [${r.stage}] ${r.name}  ${r.step_count} 步`)
    lines.push(`    ${r.summary}`)
  }
  return lines.join('\n')
}

export function formatPlaybook(pb) {
  if (!pb) return '没有这条战法。'
  const lines = [`${pb.name}  (${pb.id})`, `阶段：${pb.stage} · 分类：${pb.category} · ${pb.steps.length} 步`, '', pb.summary, '']
  const pre = pb.prerequisites || {}
  const bits = []
  if (pre.ports?.length) bits.push(`端口 ${pre.ports.join('/')}`)
  if (pre.services?.length) bits.push(`服务 ${pre.services.join('/')}`)
  if (pre.fingerprints?.length) bits.push(`指纹 ${pre.fingerprints.join('/')}`)
  if (pre.tags?.length) bits.push(`标签 ${pre.tags.join('/')}`)
  if (pre.needs?.length) bits.push(`需要 ${pre.needs.join('；')}`)
  if (bits.length) lines.push(`先决条件：${bits.join(' · ')}`, '')
  for (const s of pb.steps) {
    lines.push(`${s.seq}. ${s.title}${s.tool ? `  →  ${s.tool}` : ''}`)
    if (s.action) lines.push(`   做什么：${s.action}`)
    if (s.expect) lines.push(`   判定：${s.expect}`)
    if (s.fallback) lines.push(`   回退：${s.fallback}`)
    if (s.score) lines.push(`   得分：${s.score}`)
  }
  if (pb.exit_criteria) lines.push('', `完成标准：${pb.exit_criteria}`)
  if (pb.source_skills?.length) lines.push(`相关 skill：${pb.source_skills.join(', ')}`)
  return lines.join('\n')
}

export function formatRunState(state) {
  if (!state) return '没有这个 run。'
  const { run, playbook, steps } = state
  const lines = [`#${run.id}  ${playbook?.name || run.playbook_id}  [${run.status}]  第 ${run.current_seq} 步`]
  for (const s of steps) {
    const mark = s.done ? '✓' : s.current ? '▶' : '·'
    lines.push(`${mark} ${s.seq}. ${s.title}${s.tool ? `  (${s.tool})` : ''}`)
  }
  if (state.notes) lines.push('', '执行记录：', state.notes)
  return lines.join('\n')
}
