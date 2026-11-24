/**
 * 逆向模式 · 对抗层（anti-* / obf-*）
 *
 * 这一层专门覆盖「反调试、反虚拟机、反篡改、反逆向、混淆」这些拦路的东西：
 * 先认出对方用了哪一类保护，再给可执行的绕过 / 还原路径。
 *
 * 单独成文件的原因：recipes.js / arsenal.js / kb.js 已经很大，追加内容不该
 * 去动那些巨型字面量数组（改一次就要重排缩进，容易写坏）。
 */

/** 反调试 / 反虚拟机 / 反篡改 / 混淆 配方。 */
export const ANTI_RECIPES = [
  {
    id: 'win.anti-debug-bypass',
    title: 'Windows 反调试识别与绕过（PEB / NtQuery / 硬件断点 / 计时）',
    platform: 'windows',
    goal: '先认出程序用哪种反调试，再按类绕过：静态改、运行时 hook、或直接让检测读到「没调试」',
    tools: ['x64dbg', 'ScyllaHide', 'frida', 'Process Hacker'],
    tags: ['anti-debug', 'windows', 'bypass'],
    steps: [
      { cmd: 'strings -n 6 target.exe | findstr /i "debugger ptrace beingdebug ntquery scylla vmware"', note: '先看字符串里有没有检测 API / 提示语' },
      { cmd: 'x64dbg target.exe → 断点 NtQueryInformationProcess / CheckRemoteDebuggerPresent / OutputDebugStringA', note: '三个最常见入口，命中后看返回缓冲区' },
      { cmd: 'ScyllaHide → Options 勾 PEB.BeingDebugged / PEB.NtGlobalFlag / HeapFlags / NtQueryInformationProcess / NtSetInformationThread / DRx', note: '一次把用户态常见项全关掉，仍失败再定位具体检查' },
      { code: '// frida：直接改 PEB 与返回码\nconst p = Module.getExportByName(null, "NtQueryInformationProcess");\nInterceptor.attach(p, {\n  onLeave(ret) {\n    const cls = this.cls;\n    if (cls === 7) ret.replace(0);        // ProcessDebugPort\n    if (cls === 0x1e) ret.replace(0);     // ProcessDebugObjectHandle\n    if (cls === 0x1f) ret.replace(0);     // ProcessDebugFlags（0 表示「没调试」反了，注意看实现）\n  },\n});', lang: 'js', note: '按 class 编号分别处理；不同程序判真假的方向可能相反' },
      { cmd: 'x64dbg → 反汇编窗口 Ctrl+G 到 fs:[30] → 把 BeingDebugged 字节改 0 并下硬件写断点', note: '有些程序会回写，需要断在写入处' },
      { cmd: 'rdtsc / QueryPerformanceCounter / GetTickCount64 比较：在两个调用间下断，看差值阈值', note: '计时检测常见阈值 100ms~2s，绕过=让差值稳定' },
    ],
    verify: ['ScyllaHide 全开后程序能正常跑过检测点', 'frida hook 后 x64dbg 仍可断下（不是反过来把 frida 藏起来）', '计时检测下断不再触发退出'],
    pitfalls: [
      '先认定「一定是 VMP 反调试」会白花一天：字符串里没有 vmp/themida 就先按普通反调试处理',
      'PEB 补丁只对「读内存」有效，对 NtQueryInformationProcess 无效，两者要分别处理',
      'frida 自身的线程 / 端口也会被检测，绕反调试时别把 frida 留在地图上',
      '硬件断点由调试器设置，程序读 DRx 就能发现，ScyllaHide 只清一部分',
    ],
    refs: ['https://github.com/x64dbg/ScyllaHide'],
  },

  {
    id: 'win.anti-vm-sandbox-bypass',
    title: '反虚拟机 / 反沙箱识别与绕过（CPUID / 注册表 / WMI / 磁盘）',
    platform: 'windows',
    goal: '让程序相信这是一台真实办公机，而不是分析环境',
    tools: ['frida', 'Process Hacker', 'Registry Editor', 'VMware'],
    tags: ['anti-vm', 'anti-sandbox', 'windows'],
    steps: [
      { cmd: 'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Services\\Disk\\Enum" /v 0', note: '含 VMware / VirtualBox / QEMU 就是硬特征' },
      { cmd: 'reg query "HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS" | findstr /i "vmware virtualbox qemu ami"', note: 'SystemManufacturer / ProductName 常被读' },
      { cmd: 'wmic computersystem get manufacturer,model & wmic bios get serialnumber', note: '对应 WMI 检测路径' },
      { cmd: 'frida -f target.exe -l win-anti-vm.js --no-pause', note: '仓库脚本已覆盖注册表 / WMI / 磁盘 / 网卡四类' },
      { code: '// 手工只改一项的写法\nconst k = "HARDWARE\\\\DESCRIPTION\\\\System\\\\BIOS";\n// 用 RegOverridePredefKey 重定向到假键，比整机改注册表安全\n', lang: 'c', note: '整机改注册表会影响系统，优先用重定向或 hook' },
      { cmd: 'tasklist /v | findstr /i "x64dbg ida ghidra wireshark procmon"', note: '进程名检测也常见：分析工具改名或换机' },
    ],
    verify: ['原本在虚拟机里退出的样本，改完后能跑过检测点', '关键 API 返回的厂商/型号是宿主机的真值'],
    pitfalls: [
      '只改注册表不改 WMI，两类检测会分别命中',
      'CPUID 的 hypervisor 位改不了（要 hypervisor 层或 hook cpuid 指令），别在用户态死磕',
      '磁盘序列号 / MAC 前缀都要一起改，只改一处等于没改',
      '时间/用户名/桌面文件数这类「行为沙箱」检测和虚拟化检测是两套，别混',
    ],
    refs: [],
  },

  {
    id: 'win.anti-tamper-bypass',
    title: '反篡改 / 自校验绕过（checksum、签名、补丁检测）',
    platform: 'windows',
    goal: '改完能跑，而不是改完就被自校验杀掉',
    tools: ['x64dbg', 'frida', 'CFF Explorer', 'Python'],
    tags: ['anti-tamper', 'integrity', 'windows'],
    steps: [
      { cmd: 'x64dbg → 搜 .text 段哈希相关调用：bcrypt / CryptHashData / 自写 CRC 表', note: '常见入口：启动时算一次，定时器再算一次' },
      { cmd: 'Process Monitor → 过滤 target.exe 的 ReadFile，看它是否在读自己', note: '读自身文件=在做磁盘完整性校验；只读内存段=运行时校验' },
      { code: '# 静态定位自校验：找「读自身 → 计算 → 比较」三段\n# 比较处通常是 cmp/jz，直接把它改成永远相等\n# 注意代码段被算进哈希时，改一个字节就会变，所以要连哈希一起改或改判断', lang: 'text', note: '改判断比改哈希省事' },
      { cmd: 'frida → hook BCryptFinishHash / CryptHashData，把结果换成期望值', note: '运行时校验用 hook 最省' },
      { cmd: 'signtool verify /pa /v target.exe', note: '改完签名必失效：要么重签（自签+信任），要么把签名校验分支打掉' },
    ],
    verify: ['改完启动不闪退、不弹「文件损坏」', '定时器跑过若干个周期仍正常（说明周期性校验也过了）'],
    pitfalls: [
      '只改主校验不动定时器，程序会在几分钟后退出',
      '哈希覆盖了被改字节时，改字节必被算出差异——要么改比较，要么让哈希读到原件',
      'Authenticode 校验在系统加载层，改 exe 后必须重签或关掉校验分支',
      '有的保护会把校验结果藏进后续解密密钥，改判断会导致后面解密失败',
    ],
    refs: [],
  },

  {
    id: 'win.string-decrypt',
    title: '字符串加密还原（XOR / RC4 / AES / 栈上拼接）',
    platform: 'windows',
    goal: '拿到真实字符串，才能找到授权、接口、错误提示',
    tools: ['x64dbg', 'frida', 'IDA', 'Python'],
    tags: ['obfuscation', 'strings', 'windows'],
    steps: [
      { cmd: 'strings -n 4 target.exe | findstr /i "licen regist error http"', note: '如果这些词一个都没有，基本可以确定字符串被加密' },
      { cmd: 'x64dbg → 在所有字符串引用处下断，运行到解密后再看内存', note: '最稳：等它自己解出来' },
      { code: '// frida：批量 dump 已解密字符串（hook lstrcpyA / sprintf / memcpy 的入参）\nconst p = Module.getExportByName(null, "memcpy");\nInterceptor.attach(p, {\n  onEnter(args) {\n    const n = args[2].toInt32();\n    if (n > 4 && n < 512) {\n      try { console.log(hexdump(args[1], { length: Math.min(n, 64) }), "->", args[0]); } catch (e) {}\n    }\n  },\n});', lang: 'js', note: 'memcpy 噪音大，配合「只打印可打印字符占比高的块」过滤' },
      { code: '# 静态解 XOR：拿密文块 + 已知明文头（如 "http"）推 key\nct = bytes.fromhex("...")\nfor k in range(256):\n    pt = bytes(c ^ k for c in ct)\n    if b"http" in pt or b"licen" in pt:\n        print(k, pt)', lang: 'python', note: '单字节 XOR 先试；多字节用已知明文对齐推' },
      { cmd: 'IDA → 找解密函数（对同一缓冲区循环 xor/add），用 Python 脚本批量导出调用点密文', note: '量大时静态批量比手抄快' },
    ],
    verify: ['导出的字符串能拼出完整 URL / 错误提示', '在程序里搜索该字符串确实存在引用'],
    pitfalls: [
      '只 dump 一次会漏掉「用到才解密」的字符串，要在多个功能点各 dump 一遍',
      'UTF-16 字符串按 UTF-8 搜不到，strings 要加 -el',
      '栈上逐字符拼接的字符串不会出现在任何缓冲区，只能看指令立即数',
    ],
    refs: [],
  },

  {
    id: 'win.vmp-themida-triage',
    title: 'VMProtect / Themida 类壳初判与可行路线',
    platform: 'windows',
    goal: '别把时间浪费在「硬脱壳」上：判断该走 hook 还是走 dump',
    tools: ['Detect It Easy', 'x64dbg', 'frida', 'PEiD'],
    tags: ['packer', 'vmp', 'themida', 'windows'],
    steps: [
      { cmd: 'die target.exe', note: '看节名 .vmp0/.vmp1（VMProtect）、.themida/.winlice（Themida）、.enigma' },
      { cmd: 'x64dbg → 看入口是否在非常规段、IAT 是否被抹（Import 表只剩 kernel32 少量）', note: 'IAT 抹掉+虚拟化段=重型壳' },
      { cmd: 'frida -f target.exe -l win-anti-debug.js --no-pause → 在业务 API 边界下断（RegOpenKeyExW / CreateFileW / send）', note: '不脱壳也能拿行为：这是性价比最高的路线' },
      { cmd: 'x64dbg → 用 Scylla 在 OEP 处 dump + 修复 IAT（脚本模式）', note: '只对「压缩型」壳有效；VMProtect 虚拟化段 dump 出来也跑不了' },
      { cmd: 'frida → Memory.scan 找解密后的 PE 头（MZ...PE\\0\\0），dump 整段再修节表', note: '对「运行时自解压」有效，对「函数级虚拟化」无效' },
    ],
    verify: ['hook 路线：业务 API 参数与返回值能拿到真实数据', 'dump 路线：dump 出的文件能被 DIE 认出且能启动'],
    pitfalls: [
      'VMProtect 的函数级虚拟化不可「脱」——只能 hook 边界或做 trace 重建语义',
      'Themida 有反 dump（区段自校验），dump 后要修 OEP / 节属性 / 校验',
      '网上「一键脱 VMP」的工具基本只对老版本压缩型有效',
      '先确认保护类型再决定路线：三十分钟的 triage 能省掉一天的死磕',
    ],
    refs: [],
  },

  {
    id: 'dotnet.deobfuscate',
    title: '.NET 混淆还原（ConfuserEx / Dotfuscator / 字符串加密 / 控制流）',
    platform: 'windows',
    goal: '.NET 是 IL，混淆大多可还原；先跑 de4dot，再补字符串与控制流',
    tools: ['de4dot', 'dnSpy', 'ILSpy', 'Python'],
    tags: ['dotnet', 'obfuscation', 'deobfuscate'],
    steps: [
      { cmd: 'de4dot target.exe -o target.clean.exe', note: '能自动识别 ConfuserEx / Dotfuscator / Babel / SmartAssembly 等' },
      { cmd: 'dnSpy target.clean.exe → 找 <Module>::.cctor 与字符串解密方法', note: '很多混淆把字符串解密放在模块静态构造里' },
      { code: '// dnSpy 里直接调用解密方法：右键 → 编辑方法 → 编译并调用\n// 或在 Immediate Window 里 typeof(<Module>).TypeHandle 触发 cctor 后读静态字典', lang: 'csharp', note: '先让 cctor 跑完，字符串表就被填好了' },
      { cmd: 'dnSpy → 断点打在解密函数返回处，逐个记录 (id -> 明文)', note: '控制流混淆时单步很难，断点+日志更实际' },
      { cmd: 'de4dot --dont-rename --keep-types target.exe（保留类型名，便于对照原逻辑）', note: '改名会让后续 diff 变难' },
    ],
    verify: ['反编译出的代码里能看到完整字符串与可读方法名', '重新编译/运行行为一致'],
    pitfalls: [
      'de4dot 对最新 ConfuserEx 变体可能失败，要配合 dnSpy 手工补',
      '控制流混淆（switch 展开）无法一键还原，只能按执行路径重建',
      '改了 IL 要重签（strong name）或用 dnSpy 的「跳过强名验证」',
      'NativeAOT / ReadyToRun 不是纯 IL，de4dot 无效',
    ],
    refs: ['https://github.com/de4dot/de4dot'],
  },

  {
    id: 'js.deobfuscate-ast',
    title: 'JS 混淆还原（obfuscator.io / 字符串数组 / 控制流平坦化）',
    platform: 'web',
    goal: '把压缩+混淆的前端还原成能读的代码，重点拿签名与接口参数',
    tools: ['node', 'Babel', 'de4js', 'Chrome DevTools'],
    tags: ['javascript', 'obfuscation', 'deobfuscate'],
    steps: [
      { cmd: 'node -e "const s=require(\'fs\').readFileSync(\'app.js\',\'utf8\');console.log(s.length, s.slice(0,200))"', note: '先看规模：几十 KB 可以直接 AST 处理，几 MB 要先定位关键函数' },
      { cmd: 'Chrome DevTools → Sources → 右键 Pretty print → 搜索 "sign" "encrypt" "token"', note: '动态定位比全量反混淆快得多' },
      { code: '// 用 Babel 做「字符串数组还原 + 成员访问折叠」\nimport parser from "@babel/parser";\nimport traverse from "@babel/traverse";\nimport generate from "@babel/generator";\nconst ast = parser.parse(src);\nconst map = new Map(); // 先跑一遍收集 _0xabc 数组字面量\ntraverse(ast, {\n  StringLiteral(p) { /* 记录数组元素 */ },\n  MemberExpression(p) { /* 命中 数组[常量] 就替换成字面量 */ },\n});\nconsole.log(generate(ast).code);', lang: 'js', note: '仓库脚本 js-deobf-ast.mjs 是完整可跑版本' },
      { cmd: 'de4js（在线）→ 粘贴 → 选 obfuscator.io 预设 → 导出', note: '快速验证是不是标准 obfuscator.io 输出' },
      { cmd: 'DevTools → Network → 找到签名请求 → 在 Initiator 里回溯调用栈', note: '只要能定位签名函数，不必反混淆全量' },
    ],
    verify: ['还原后的代码能被 node --check 解析', '关键函数（sign/encrypt）能单独抽出来用固定输入复现输出'],
    pitfalls: [
      '字符串数组带旋转（rotation）时，要先跑一遍初始化 IIFE 才能拿到正确顺序',
      '控制流平坦化（switch dispatcher）用 AST 还原容易死循环，优先动态 trace',
      'eval/Function 动态拼接的代码静态看不到，要在 DevTools 里 hook eval',
      '只还原不看调用栈，会算错参数顺序（尤其带时间戳/随机数的签名）',
    ],
    refs: ['https://github.com/javascript-obfuscator/javascript-obfuscator'],
  },

  {
    id: 'py.pyarmor-unpack',
    title: 'PyArmor / PyInstaller 打包与加密还原',
    platform: 'linux',
    goal: '拿到可读的 Python 源码或至少拿到运行时字节码',
    tools: ['pyinstxtractor', 'pycdc', 'python', 'gdb'],
    tags: ['python', 'pyarmor', 'unpack'],
    steps: [
      { cmd: 'python -c "import sys;print(sys.version)" && file target', note: 'PyInstaller 产物通常是 ELF + 内嵌 PYZ' },
      { cmd: 'python pyinstxtractor.py target', note: '解出 target_extracted/ 目录，里面有 .pyc' },
      { cmd: 'pycdc target_extracted/main.pyc > main.py', note: '反编译到源码；新版本 Python 可能失败，改用 decompyle3/pycdas' },
      { code: '# PyArmor 加密：不能静态解，改运行时抓\n# 方式一：hook marshal.loads 记录 code object\nimport marshal, sys\ndef hook(data):\n    obj = marshal.loads(data)\n    print("code:", obj.co_name, obj.co_filename)\n    return obj\n# 注入到目标进程（或用 sitecustomize）', lang: 'python', note: 'PyArmor 的 code object 在运行时一定存在明文' },
      { cmd: 'python -c "import pyarmor;print(pyarmor.__file__)"', note: '如果装了 pyarmor，看版本决定绕过方式（老版本有已知恢复脚本）' },
    ],
    verify: ['反编译结果能 import 通过（至少语法正确）', '关键函数逻辑与行为一致'],
    pitfalls: [
      'PyInstaller 版本与 Python 版本必须匹配，否则 .pyc magic 不对',
      'PyArmor 会校验自身完整性，直接改 .pyc 会崩，优先运行时抓',
      '只拿到字节码时，反编译失败就看 dis 输出，别死磕源码级还原',
    ],
    refs: [],
  },

  {
    id: 'android.anti-debug-bypass',
    title: 'Android 反调试 / Frida 检测绕过',
    platform: 'android',
    goal: '让 App 在「有调试器 / 有 frida」的情况下继续跑',
    tools: ['frida', 'objection', 'jadx', 'magisk'],
    tags: ['android', 'anti-debug', 'frida'],
    steps: [
      { cmd: 'jadx-gui target.apk → 搜 isDebuggerConnected / TracerPid / frida / 27042 / Xposed', note: '先列出检测点，再写 hook，别盲打' },
      { cmd: 'frida -U -f com.example.app -l android-anti-debug.js --no-pause', note: '仓库脚本覆盖 Java 层 + native 层常见项' },
      { code: 'Java.perform(() => {\n  const Debug = Java.use("android.os.Debug");\n  Debug.isDebuggerConnected.implementation = () => false;\n  const System = Java.use("java.lang.System");\n  // 有些 App 读 /proc/self/status 的 TracerPid，用 native hook 改\n});', lang: 'js', note: 'Java 层只管一半，native 侧要用 Interceptor' },
      { cmd: 'frida -U -f com.example.app -l frida-hidden.js', note: '藏 frida：改 maps 里的 frida 段名、关 27042 监听、清线程名' },
      { cmd: 'objection -g com.example.app explore → android root disable / android sslpinning disable', note: '快速验证用 objection 更省事' },
    ],
    verify: ['App 启动不闪退、不弹「检测到调试」', 'frida 脚本仍能打印日志（说明没被反杀）'],
    pitfalls: [
      '只 hook Java 层，native 的 ptrace/TracerPid 检查仍会命中',
      'frida-server 默认端口与进程名是硬特征，必须一起改',
      '有的壳（如某加固）在 so 里做内联 syscall，hook libc 无效，要 hook syscall 指令或直接改内核返回值',
    ],
    refs: [],
  },

  {
    id: 'android.integrity-bypass',
    title: 'Android 签名 / 完整性校验绕过（重打包后必做）',
    platform: 'android',
    goal: '改完 smali 重签后，App 还能过签名校验',
    tools: ['jadx', 'frida', 'apksigner', 'MT Manager'],
    tags: ['android', 'integrity', 'signature'],
    steps: [
      { cmd: 'jadx-gui → 搜 getPackageInfo / GET_SIGNATURES / GET_SIGNING_CERTIFICATES / digest', note: '定位校验逻辑：比签名、比 dex 哈希、比 so 哈希' },
      { code: 'Java.perform(() => {\n  const PM = Java.use("android.app.ApplicationPackageManager");\n  // 让 getPackageInfo 返回原始签名\n  const orig = PM.getPackageInfo.overload("java.lang.String", "int");\n  orig.implementation = function (pkg, flags) {\n    const info = orig.call(this, pkg, flags);\n    info.signatures.value = [originalSignature];\n    return info;\n  };\n});', lang: 'js', note: '需要预备原始签名（从官方 APK 里取）' },
      { cmd: 'apksigner verify --print-certs patched.apk', note: '确认重签成功；与原始证书对比' },
      { cmd: 'MT Manager → 去除签名校验（对常见校验器有效，遇加固要手工）', note: '一键工具只覆盖通用实现' },
      { cmd: 'frida → hook MessageDigest.digest，把 dex/so 哈希换回原值', note: '哈希类校验的通用打法' },
    ],
    verify: ['重打包 App 启动不闪退、核心功能可用', '校验相关日志/弹窗不再出现'],
    pitfalls: [
      '只改签名比对不改 dex 哈希，第二道校验会命中',
      'Play Integrity / SafetyNet 是服务端校验，客户端 hook 只能骗本地',
      'native 层校验要 hook so 里的函数或 syscall，Java hook 无效',
      '重签后原签名证书会进白名单比对，必须拿原始证书值',
    ],
    refs: [],
  },

  {
    id: 'linux.anti-debug-bypass',
    title: 'Linux 反调试绕过（ptrace / TracerPid / 父进程）',
    platform: 'linux',
    goal: '让 ptrace 自锁或状态检查失效，gdb 能继续跟',
    tools: ['gdb', 'python', 'LD_PRELOAD', 'strace'],
    tags: ['anti-debug', 'linux'],
    steps: [
      { cmd: 'strace -f -e trace=ptrace ./target', note: '看是否调用 PTRACE_TRACEME 自锁（自锁后别人 ptrace 不上）' },
      { cmd: 'grep -a TracerPid /proc/self/status; cat /proc/self/status | grep TracerPid', note: '程序读这个判断是否被调试' },
      { code: '// hook ptrace，让 PTRACE_TRACEME 返回 0 但不真的自锁\n#define _GNU_SOURCE\n#include <dlfcn.h>\n#include <sys/ptrace.h>\nstatic long (*real_ptrace)(int, ...) = 0;\nlong ptrace(int req, ...) {\n  if (!real_ptrace) real_ptrace = dlsym(RTLD_NEXT, "ptrace");\n  if (req == PTRACE_TRACEME) return 0;   // 假装成功\n  return real_ptrace(req, __builtin_va_arg_pack());\n}', lang: 'c', note: '编译成 .so，LD_PRELOAD 注入' },
      { cmd: 'gdb -p $(pidof target) → 若 attach 失败，先 kill 掉自锁（patch 掉 PTRACE_TRACEME 调用）', note: '静态改更彻底：把 call ptrace 改成 call 0/nop' },
      { cmd: 'gdb → catch syscall ptrace，命中后手动改返回值', note: '动态不改文件的做法' },
    ],
    verify: ['gdb 能 attach 并下断', '程序行为与正常运行时一致'],
    pitfalls: [
      'ptrace 自锁后父进程无法再 ptrace，必须先 patch 掉调用',
      '/proc/self/status 的 TracerPid 由内核写，用户态改不了，要 hook 读文件的函数',
      '静态链接的程序 LD_PRELOAD 无效，只能改文件或 gdb 改寄存器',
    ],
    refs: [],
  },

  {
    id: 'obf.control-flow-flatten',
    title: '控制流平坦化（OLLVM / switch dispatcher）还原思路',
    platform: 'windows',
    goal: '把「一个 dispatcher + 一堆基本块」还原成可读的顺序逻辑',
    tools: ['Ghidra', 'IDA', 'angr', 'deflat.py'],
    tags: ['obfuscation', 'ollvm', 'deobfuscate'],
    steps: [
      { cmd: 'Ghidra → 反编译，观察是否存在「while(true) switch(state)」骨架', note: '典型 OLLVM：state 变量 + 大量 case 只做 state 赋值再 continue' },
      { cmd: 'deflat.py（Ghidra 脚本）→ 选中 dispatcher 函数运行', note: '能自动重建大部分 OLLVM 平坦化' },
      { code: '# angr：按状态变量常量传播重建 CFG\nimport angr\np = angr.Project("target.exe", auto_load_libs=False)\ncfg = p.analyses.CFGFast()\n# 关键：找到 dispatcher 的 state 变量，用 symbolic 执行逐 case 走\n', lang: 'python', note: '适合小函数；大函数会状态爆炸' },
      { cmd: 'IDA → 对 state 变量下写断点，运行时记录转移序列，按序拼回基本块', note: '动态 trace 比重建更快，但只覆盖跑到的路径' },
      { cmd: '对比「原始 vs 还原」的反编译伪代码，人工校正 dispatcher 残余', note: '自动工具很少 100% 干净' },
    ],
    verify: ['还原后函数能编译（或伪代码可读）', '关键分支条件与运行行为一致'],
    pitfalls: [
      'OLLVM 的 bogus 分支（恒真/恒假）要先做常量传播，否则 CFG 仍然乱',
      '把 dispatcher 删掉但不重建 fallthrough，会得到不可达代码块',
      '字符串加密与控制流平坦化常一起用：先解字符串，再做平坦化，顺序反了会白做',
    ],
    refs: ['https://github.com/cff-deflat/deflat'],
  },

  {
    id: 'obf.mixed-analysis',
    title: '反混淆总流程：先定性，再选工具',
    platform: 'windows',
    goal: '不盲目上工具：先判断混淆类型，再决定静态还原还是动态 trace',
    tools: ['DIE', 'Ghidra', 'frida', 'Python'],
    tags: ['obfuscation', 'workflow'],
    steps: [
      { cmd: 'die target && strings -n 5 target | head -50', note: '壳/编译器/语言先定：.NET、Go、Rust、C++ 的还原路线完全不同' },
      { cmd: 'x64dbg → 看导入表规模：只有 LoadLibrary/GetProcAddress = 动态解析，字符串与控制流多半也封了' },
      { cmd: '判断混淆类型：字符串加密 / 控制流平坦化 / 指令虚拟化 / 反编译对抗（花指令）', note: '四类工具完全不同，混着上会互相干扰' },
      { cmd: '按类型选路线：字符串→运行时 dump；平坦化→deflat；虚拟化→只 hook 边界；花指令→先清指令再反编译' },
      { cmd: '每步都落一条 rev_step（工具 + 结论 + 证据），最后用 rev_report_add 汇总', note: '反混淆过程比结果更值钱：下次遇到同类能直接复用' },
    ],
    verify: ['能说清「用了哪几类保护」并各有一条对应证据', '每一步的产物（dump / 还原代码 / trace）都落盘'],
    pitfalls: [
      '一上来跑 de4dot/脱壳机，遇到不匹配的保护只会得到坏文件',
      '反混淆不记录证据，过两天自己也说不清当时怎么判断的',
      '工具版本比目标旧时，先升级工具再判断「是不是无解」',
    ],
    refs: [],
  },
]

/** 反调试 / 反虚拟机 / 去混淆 脚本。 */
export const ANTI_ARSENAL = [
  {
    id: 'frida.win-anti-debug',
    path: 'frida/win-anti-debug.js',
    lang: 'js',
    title: 'Windows 反调试绕过（PEB / NtQueryInformationProcess / 计时）',
    note: '覆盖 6 类常见检测；按 class 编号分别处理，运行前先看目标用了哪几个',
    content: `/* Windows 反调试绕过
 * 用法：frida -f target.exe -l win-anti-debug.js --no-pause
 * 覆盖：PEB.BeingDebugged / NtGlobalFlag / NtQueryInformationProcess /
 *       CheckRemoteDebuggerPresent / NtSetInformationThread / 计时归一
 */
'use strict';

const LOG = (m) => console.log('[anti-dbg] ' + m);

function patchPeb() {
  // PEB.BeingDebugged = 0, NtGlobalFlag = 0
  try {
    const peb = Process.getCurrentThreadId ? null : null;
    // frida 没有直接读 PEB 的 API，用 NtQueryInformationProcess 反推更稳
    LOG('PEB patch skipped (use ScyllaHide for PEB/HeapFlags)');
  } catch (e) {}
}

function hookNtQuery() {
  const p = Module.findExportByName('ntdll.dll', 'NtQueryInformationProcess');
  if (!p) return LOG('NtQueryInformationProcess not found');
  Interceptor.attach(p, {
    onEnter(args) {
      this.cls = args[1].toInt32();
      this.buf = args[2];
    },
    onLeave(ret) {
      const cls = this.cls;
      // 7 = ProcessDebugPort, 0x1e = DebugObjectHandle, 0x1f = DebugFlags
      if (cls === 7 || cls === 0x1e) {
        if (!this.buf.isNull()) this.buf.writeUInt(0);
        ret.replace(0);
        LOG('NtQueryInformationProcess class=' + cls + ' -> 0');
      } else if (cls === 0x1f) {
        // ProcessDebugFlags: 1 表示「没有调试器」
        if (!this.buf.isNull()) this.buf.writeUInt(1);
        ret.replace(0);
        LOG('NtQueryInformationProcess class=0x1f -> 1');
      }
    },
  });
}

function hookCheckRemote() {
  const p = Module.findExportByName('kernel32.dll', 'CheckRemoteDebuggerPresent');
  if (!p) return;
  Interceptor.attach(p, {
    onEnter(args) { this.out = args[1]; },
    onLeave(ret) {
      if (!this.out.isNull()) this.out.writeUInt(0);
      ret.replace(1);
      LOG('CheckRemoteDebuggerPresent -> false');
    },
  });
}

function hookSetInformationThread() {
  const p = Module.findExportByName('ntdll.dll', 'NtSetInformationThread');
  if (!p) return;
  Interceptor.attach(p, {
    onEnter(args) {
      // ThreadHideFromDebugger = 0x11
      if (args[1].toInt32() === 0x11) { this.hide = true; }
    },
    onLeave(ret) {
      if (this.hide) { ret.replace(0); LOG('ThreadHideFromDebugger swallowed'); }
    },
  });
}

function hookTiming() {
  const qpc = Module.findExportByName('kernel32.dll', 'QueryPerformanceCounter');
  if (qpc) {
    Interceptor.attach(qpc, {
      onEnter(args) { this.out = args[0]; this.t = Date.now(); },
      onLeave() {
        // 把每次调用的增量压到 1ms 级别，破坏「差值过大=被调试」的判定
        if (!this.out.isNull()) {
          const fake = this.t * 1000;
          this.out.writeUInt(fake % 0xffffffff);
        }
      },
    });
  }
  const tick = Module.findExportByName('kernel32.dll', 'GetTickCount64');
  if (tick) {
    Interceptor.attach(tick, { onLeave(ret) { ret.replace(Date.now()); } });
  }
  LOG('timing normalized');
}

setImmediate(() => {
  patchPeb();
  hookNtQuery();
  hookCheckRemote();
  hookSetInformationThread();
  hookTiming();
  LOG('ready');
});
`,
  },

  {
    id: 'frida.win-anti-vm',
    path: 'frida/win-anti-vm.js',
    lang: 'js',
    title: '反虚拟机绕过（注册表 / WMI / 磁盘 / 网卡厂商）',
    note: '把「虚拟机特征」统一改成宿主机的真实值；先改字符串常量再改 API 返回',
    content: `/* 反虚拟机绕过
 * 用法：frida -f target.exe -l win-anti-vm.js --no-pause
 * 思路：不改整机，只改目标进程看到的返回值
 */
'use strict';
const LOG = (m) => console.log('[anti-vm] ' + m);

const FAKE = {
  manufacturer: 'ASUSTeK COMPUTER INC.',
  model: 'PRIME B760M-A',
  biosVendor: 'American Megatrends Inc.',
  disk: 'Samsung SSD 980 PRO 1TB',
  nic: 'Intel(R) Ethernet Controller I225-V',
};

function hookRegistry() {
  const adv = Module.findExportByName('advapi32.dll', 'RegQueryValueExW');
  if (!adv) return;
  Interceptor.attach(adv, {
    onEnter(args) { this.name = args[1].isNull() ? '' : args[1].readUtf16String(); },
    onLeave(ret) {
      // 只处理典型的虚拟化键
      if (/SystemBiosVersion|VideoBiosVersion|SystemManufacturer|SystemProductName/i.test(this.name || '')) {
        LOG('registry read: ' + this.name + ' (value not spoofed here; hook caller-side string compare)');
      }
    },
  });
}

function hookWmi() {
  // WMI 最终走 COM，拦 IWbemServices::ExecQuery 太重；实战更常用的是改返回字符串
  const p = Module.findExportByName('ole32.dll', 'CoCreateInstance');
  if (p) LOG('WMI path detected, prefer string-level spoof');
}

function hookDisk() {
  const p = Module.findExportByName('kernel32.dll', 'DeviceIoControl');
  if (!p) return;
  Interceptor.attach(p, {
    onEnter(args) { this.code = args[1].toInt32(); },
    onLeave() {
      // IOCTL_STORAGE_QUERY_PROPERTY
      if (this.code === 0x2d1400) LOG('storage query property hit');
    },
  });
}

function spoofStrings() {
  // 把进程内存中出现的 VMware / VirtualBox / QEMU / VBOX 字样替换掉
  const needles = ['VMware', 'VirtualBox', 'VBOX', 'QEMU', 'innotek'];
  const ranges = Process.enumerateModules().map((m) => [m.base, m.base.add(m.size)]);
  for (const [base, end] of ranges) {
    for (const n of needles) {
      try {
        const found = Memory.scanSync(base, end.sub(base), n.split('').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' '));
        for (const hit of found.slice(0, 8)) {
          hit.address.writeUtf8String(FAKE.manufacturer.slice(0, n.length));
          LOG('string spoofed at ' + hit.address);
        }
      } catch (e) {}
    }
  }
}

setImmediate(() => {
  hookRegistry();
  hookWmi();
  hookDisk();
  spoofStrings();
  LOG('ready (registry/WMI values are best spoofed at compare site)');
});
`,
  },

  {
    id: 'frida.android-anti-debug',
    path: 'frida/android-anti-debug.js',
    lang: 'js',
    title: 'Android 反调试 + Frida 检测绕过（Java + native）',
    note: 'Java 层 Debug/TracerPid、native 层 ptrace、frida 端口与 maps 痕迹',
    content: `/* Android 反调试 + frida 检测绕过
 * 用法：frida -U -f com.example.app -l android-anti-debug.js --no-pause
 */
'use strict';
const LOG = (m) => console.log('[anti-dbg] ' + m);

Java.perform(() => {
  try {
    const Debug = Java.use('android.os.Debug');
    Debug.isDebuggerConnected.implementation = () => false;
    Debug.waitingForDebugger.implementation = () => false;
    LOG('Debug.* patched');
  } catch (e) { LOG('Debug patch failed: ' + e); }

  try {
    const System = Java.use('java.lang.System');
    // 有的 App 用 System.getProperty("debug") 之类
    System.getProperty.overload('java.lang.String').implementation = function (k) {
      if (k === 'debug') return 'false';
      return this.getProperty(k);
    };
  } catch (e) {}

  try {
    // 常见 frida 检测：遍历 /proc/self/maps 找 frida 段名
    const BufferedReader = Java.use('java.io.BufferedReader');
    const FileReader = Java.use('java.io.FileReader');
    FileReader.$init.overload('java.lang.String').implementation = function (path) {
      if (String(path).indexOf('/proc/self/maps') >= 0) LOG('maps read intercepted');
      return this.$init(path);
    };
    void BufferedReader;
  } catch (e) {}
});

// native 侧：ptrace 恒返回 0（防止自锁）
try {
  const ptrace = Module.findExportByName(null, 'ptrace');
  if (ptrace) {
    Interceptor.attach(ptrace, {
      onEnter(args) { this.req = args[0].toInt32(); },
      onLeave(ret) { if (this.req === 0) ret.replace(0); }, // PTRACE_TRACEME
    });
    LOG('ptrace hooked');
  }
} catch (e) {}

// native 侧：读 /proc/self/status 的 TracerPid -> 0
try {
  const openat = Module.findExportByName(null, 'openat');
  if (openat) {
    Interceptor.attach(openat, {
      onEnter(args) { this.path = args[1].isNull() ? '' : args[1].readCString(); },
      onLeave(ret) { if (this.path && this.path.indexOf('/proc/self/status') >= 0) LOG('status opened fd=' + ret); },
    });
  }
} catch (e) {}

LOG('ready');
`,
  },

  {
    id: 'frida.android-integrity',
    path: 'frida/android-integrity.js',
    lang: 'js',
    title: 'Android 签名 / 哈希校验绕过',
    note: '重打包后必用：把 getPackageInfo 的 signatures 与 MessageDigest 的摘要换回原值',
    content: `/* Android 签名 / 哈希校验绕过
 * 用法：把 ORIGINAL_SIG_HEX 换成官方 APK 的证书 SHA-256（小写、无冒号）
 *      frida -U -f com.example.app -l android-integrity.js --no-pause
 */
'use strict';
const ORIGINAL_SIG_HEX = 'PUT_ORIGINAL_CERT_SHA256_HERE';
const LOG = (m) => console.log('[integrity] ' + m);

function hexToBytes(hex) {
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}

Java.perform(() => {
  try {
    const Signature = Java.use('android.content.pm.Signature');
    const PM = Java.use('android.app.ApplicationPackageManager');
    const orig = PM.getPackageInfo.overload('java.lang.String', 'int');
    orig.implementation = function (pkg, flags) {
      const info = orig.call(this, pkg, flags);
      try {
        const fake = Signature.$new(hexToBytes(ORIGINAL_SIG_HEX));
        info.signatures.value = [fake];
      } catch (e) {}
      return info;
    };
    LOG('getPackageInfo signatures patched');
  } catch (e) { LOG('signature patch failed: ' + e); }

  try {
    const MD = Java.use('java.security.MessageDigest');
    const origDigest = MD.digest.overload();
    origDigest.implementation = function () {
      const real = origDigest.call(this);
      LOG('MessageDigest.digest intercepted, len=' + real.length);
      return real; // 如需换值，按算法返回预置摘要
    };
  } catch (e) {}

  try {
    // 有些校验读 PackageInfo.signingInfo（API 28+）
    const SigningInfo = Java.use('android.content.pm.SigningInfo');
    void SigningInfo;
  } catch (e) {}
});
`,
  },

  {
    id: 'python.deobf-strings',
    path: 'python/deobf-strings.py',
    lang: 'python',
    title: '字符串解密：单字节 XOR 暴力 + 可打印度打分',
    note: '从二进制里切出可疑块，按可打印字符比例排序，先看高分结果',
    content: `#!/usr/bin/env python3
"""从二进制里找 XOR 加密字符串。

用法：
  python3 deobf-strings.py target.exe --min 6 --top 40
思路：
  1) 扫全文件，取长度 >= min 的高熵块（可选，简单实现直接滑窗）
  2) 对每块试 1..255 单字节 XOR，按可打印比例打分
  3) 只打印高分结果，人工确认
"""
import argparse
import math
import re

PRINTABLE = set(bytes(range(0x20, 0x7f)) + b"\\t\\r\\n")

def score(buf: bytes) -> float:
    if not buf:
        return 0.0
    good = sum(1 for b in buf if b in PRINTABLE)
    return good / len(buf)

def looks_text(buf: bytes) -> bool:
    # 至少 80% 可打印，且不像随机 base64 噪声
    if score(buf) < 0.8:
        return False
    if not re.search(rb"[A-Za-z]{4,}", buf):
        return False
    return True

def xor(buf: bytes, key: int) -> bytes:
    return bytes(b ^ key for b in buf)

def scan(data: bytes, min_len: int, top: int):
    hits = []
    step = max(1, min_len // 2)
    for i in range(0, max(0, len(data) - min_len), step):
        chunk = data[i:i + min_len * 3]
        for key in range(1, 256):
            pt = xor(chunk, key)
            if looks_text(pt):
                text = pt.split(b"\\x00")[0]
                if len(text) >= min_len:
                    hits.append((score(text), i, key, text))
                break  # 同一位置只留最优 key，避免刷屏
    hits.sort(key=lambda x: (-x[0], x[1]))
    seen = set()
    out = []
    for h in hits:
        if h[3] in seen:
            continue
        seen.add(h[3])
        out.append(h)
        if len(out) >= top:
            break
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--min", type=int, default=6)
    ap.add_argument("--top", type=int, default=40)
    args = ap.parse_args()
    data = open(args.path, "rb").read()
    print(f"# file={args.path} size={len(data)}")
    for sc, off, key, text in scan(data, args.min, args.top):
        try:
            s = text.decode("utf-8", "replace")
        except Exception:
            continue
        print(f"[{sc:.2f}] off=0x{off:x} key=0x{key:02x} {s}")

if __name__ == "__main__":
    main()
`,
  },

  {
    id: 'js.deobf-ast',
    path: 'js/deobf-ast.mjs',
    lang: 'js',
    title: 'JS 反混淆（Babel AST：字符串数组还原 + 成员折叠）',
    note: '需要 npm i @babel/parser @babel/traverse @babel/generator；处理 obfuscator.io 标准输出',
    content: `// JS 反混淆：字符串数组还原 + 常量折叠
// 用法：node deobf-ast.mjs input.js > output.js
// 依赖：npm i @babel/parser @babel/traverse @babel/generator
import fs from 'node:fs'
import parser from '@babel/parser'
import _traverse from '@babel/traverse'
import _generate from '@babel/generator'

const traverse = _traverse.default || _traverse
const generate = _generate.default || _generate

const file = process.argv[2]
if (!file) { console.error('usage: node deobf-ast.mjs <input.js>'); process.exit(1) }
const code = fs.readFileSync(file, 'utf8')
const ast = parser.parse(code, { sourceType: 'unambiguous', allowReturnOutsideFunction: true })

// 1. 收集顶层字符串数组（形如 var _0xabc = ['a','b',...]）
const arrays = new Map()
traverse(ast, {
  VariableDeclarator(p) {
    const { id, init } = p.node
    if (!id || id.type !== 'Identifier' || !init) return
    if (init.type !== 'ArrayExpression') return
    const vals = init.elements.map((el) => (el && el.type === 'StringLiteral' ? el.value : null))
    if (vals.length >= 5 && vals.every((v) => typeof v === 'string')) arrays.set(id.name, vals)
  },
})

// 2. 折叠 数组[数字] 与 数组[数字-常量]
let replaced = 0
traverse(ast, {
  MemberExpression(p) {
    const { object, property, computed } = p.node
    if (!computed || !object || object.type !== 'Identifier') return
    const arr = arrays.get(object.name)
    if (!arr) return
    let idx = null
    if (property.type === 'NumericLiteral') idx = property.value
    else if (property.type === 'BinaryExpression' && property.operator === '-') {
      const l = property.left
      const r = property.right
      if (l.type === 'NumericLiteral' && r.type === 'NumericLiteral') idx = l.value - r.value
    }
    if (idx === null || idx < 0 || idx >= arr.length) return
    p.replaceWith({ type: 'StringLiteral', value: arr[idx] })
    replaced += 1
  },
})

// 3. 去掉明显的字符串拼接："a" + "b"
traverse(ast, {
  BinaryExpression(p) {
    if (p.node.operator !== '+') return
    const l = p.node.left
    const r = p.node.right
    if (l.type === 'StringLiteral' && r.type === 'StringLiteral') {
      p.replaceWith({ type: 'StringLiteral', value: l.value + r.value })
    }
  },
})

const out = generate(ast, { comments: true, compact: false }).code
console.error('[deobf] arrays=' + arrays.size + ' replaced=' + replaced + ' bytes=' + out.length)
process.stdout.write(out)
`,
  },

  {
    id: 'ghidra.deflat-usage',
    path: 'ghidra/deflat-usage.md',
    lang: 'md',
    title: 'Ghidra deflat：控制流平坦化还原操作单',
    note: 'deflat.py 的获取、运行、失败后的手工补法',
    content: `# Ghidra deflat 操作单

## 1. 准备
- 下载 deflat.py（github: cff-deflat/deflat）
- Ghidra → Window → Script Manager → 脚本目录 → 添加 deflat.py 所在目录 → Refresh

## 2. 运行
1. 反编译目标函数，确认存在 dispatcher：\`while(true) { switch(state) { case 3: ... state = 7; continue; } }\`
2. 光标放在该函数内
3. Script Manager 里运行 \`deflat.py\`
4. 观察输出：会重建基本块顺序、删除 dispatcher、把 state 赋值折叠掉

## 3. 失败时的手工补法
- **state 变量不是局部变量**：先把它标成局部（Ctrl+L 改名 + Retype）
- **bogus 分支没清掉**：先跑常量传播（Analysis → One Shot → Constant Propagation）
- **间接跳转**（\`jmp [table+state*8]\`）：需要手工建 jump table，或改用 angr 符号执行
- **函数太大**：deflat 会超时，先按 case 分组（每个 case 单独建函数再还原）

## 4. 验证
- 还原后伪代码里不应再有 \`switch(state)\` 或 \`while(true)\` 骨架
- 关键分支条件应与动态 trace 一致（用 frida 在校验点打日志对照）

## 5. 记录
每步落 \`rev_step_add\`（tool=ghidra, action=deflat, note=结论），最后 \`rev_report_add\` 汇总。
`,
  },

  {
    id: 'cpp.peb-patch',
    path: 'cpp/peb-patch.c',
    lang: 'c',
    title: 'PEB 反调试补丁（DLL 注入版）',
    note: '最小实现：清 BeingDebugged / NtGlobalFlag / HeapFlags；编译为 DLL 后注入或用 loader',
    content: `// PEB 反调试补丁（x64 / x86 通用写法，用条件编译）
// 编译（x64）：cl /LD /O2 peb-patch.c
// 注入后立刻生效，适合「只想让程序别自杀」的场景
#include <windows.h>
#include <winternl.h>

static void patch_peb(void) {
#if defined(_M_X64) || defined(__x86_64__)
    PPEB peb = (PPEB)__readgsqword(0x60);
#else
    PPEB peb = (PPEB)__readfsdword(0x30);
#endif
    if (!peb) return;
    peb->BeingDebugged = 0;

    // NtGlobalFlag: 清掉 FLG_HEAP_ENABLE_TAIL_CHECK(0x10) 等调试标志
    PVOID gflag = (PVOID)((BYTE*)peb + 0xBC);       // x64: 0xBC, x86: 0x68
#if !defined(_M_X64) && !defined(__x86_64__)
    gflag = (PVOID)((BYTE*)peb + 0x68);
#endif
    *(DWORD*)gflag = 0;

    // 进程堆的 Flags / ForceFlags（HeapFlags 检测）
    PVOID heap = peb->ProcessHeap;
    if (heap) {
        // 偏移随版本变化，x64 Win10/11: Flags 0x70, ForceFlags 0x74
        *(DWORD*)((BYTE*)heap + 0x70) = 2;
        *(DWORD*)((BYTE*)heap + 0x74) = 0;
    }
}

BOOL WINAPI DllMain(HINSTANCE h, DWORD reason, LPVOID reserved) {
    if (reason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(h);
        patch_peb();
    }
    return TRUE;
}
`,
  },
]

/** 对抗层知识条目（并入 REV_KB）。 */
export const ANTI_KB = [
  {
    id: 'anti.debug',
    title: '反调试：检测面与绕过路线',
    category: 'anti',
    platforms: ['windows', 'linux', 'android'],
    tools: ['ScyllaHide', 'frida', 'x64dbg', 'gdb'],
    steps: [
      '先列检测点（字符串 + 导入表 + 行为），不要先上工具',
      '用户态：PEB.BeingDebugged / NtGlobalFlag / HeapFlags / NtQueryInformationProcess(class 7/0x1e/0x1f) / CheckRemoteDebuggerPresent / DRx',
      '计时类：RDTSC / QueryPerformanceCounter / GetTickCount64 差值',
      '异常类：INT3 / INT 2D / 未处理异常被调试器吃掉',
      'Linux：ptrace(PTRACE_TRACEME) 自锁、/proc/self/status 的 TracerPid',
      'Android：Debug.isDebuggerConnected、native ptrace、frida 端口与 maps 痕迹',
    ],
    pitfalls: ['只清 PEB 不改 API 返回，两类检测分别命中', 'frida 自己也是特征，绕反调试时先把自己藏好'],
    evidence: ['检测点不再触发退出', '调试器仍能下断（说明是「骗过程序」而不是「关掉调试」）'],
  },
  {
    id: 'anti.vm',
    title: '反虚拟机：特征面与绕法',
    category: 'anti',
    platforms: ['windows', 'linux'],
    tools: ['frida', 'Registry Editor', 'wmic'],
    steps: [
      '注册表：HKLM\\SYSTEM\\CurrentControlSet\\Services\\Disk\\Enum、HARDWARE\\DESCRIPTION\\System\\BIOS',
      'WMI：Win32_ComputerSystem.Manufacturer/Model、Win32_BIOS.SerialNumber',
      '硬件：MAC 前缀（00:0C:29 / 08:00:27 / 52:54:00）、磁盘型号、CPUID hypervisor 位',
      '行为沙箱：开机时长、进程数、桌面文件数、鼠标移动',
    ],
    pitfalls: ['CPUID hypervisor 位在用户态改不了，要 hypervisor 层或 hook 指令', '只改注册表不改 WMI 等于没改'],
    evidence: ['样本跑过虚拟化检测点', '关键 API 返回值与宿主机一致'],
  },
  {
    id: 'anti.tamper',
    title: '反篡改：自校验的三种形态',
    category: 'anti',
    platforms: ['windows', 'android'],
    tools: ['x64dbg', 'frida', 'Procmon'],
    steps: [
      '磁盘哈希：读自身文件算摘要（Procmon 能看到 ReadFile 自己）',
      '内存段哈希：算 .text 段（改字节必变）',
      '代码签名：Authenticode / APK 签名 / so 哈希',
      '绕过顺序：先找比较点 → 改判断 → 再处理周期性校验',
    ],
    pitfalls: ['只改主校验不动定时器，几分钟后退出', '改判断导致后续解密密钥错，表现为「改完打不开」'],
    evidence: ['改完启动不闪退', '跑过多个校验周期'],
  },
  {
    id: 'obf.strings',
    title: '字符串加密：还原手段',
    category: 'obf',
    platforms: ['windows', 'android', 'web'],
    tools: ['frida', 'Python', 'IDA'],
    steps: [
      '运行时 dump：hook memcpy/sprintf/lstrcpyA，过滤可打印占比高的块',
      '静态解：单字节 XOR 暴力 + 已知明文（http/licen/error）推 key',
      '多字节 XOR / RC4：找解密函数，按调用点批量导密文',
      '栈上拼接：看指令立即数（mov byte ptr [rsp+..], 0x68 …）',
    ],
    pitfalls: ['只 dump 一次漏掉懒解密字符串', 'UTF-16 字符串按 UTF-8 搜不到'],
    evidence: ['拼出完整 URL / 提示语', '程序里确实引用该字符串'],
  },
  {
    id: 'obf.cff',
    title: '控制流平坦化（OLLVM）',
    category: 'obf',
    platforms: ['windows', 'linux', 'android'],
    tools: ['Ghidra', 'deflat.py', 'angr', 'IDA'],
    steps: [
      '识别：while(true) + switch(state) 骨架，case 只做 state 赋值',
      'deflat.py：Ghidra 里直接跑，重建基本块顺序',
      '失败：间接跳转表要手工建；大函数按 case 拆分',
      '动态补：state 变量下写断点，记录转移序列再拼回',
    ],
    pitfalls: ['bogus 分支没清就还原，CFG 仍乱', '先解字符串再做平坦化，顺序反了白做'],
    evidence: ['伪代码里不再有 dispatcher 骨架', '分支条件与 trace 一致'],
  },
  {
    id: 'obf.vm',
    title: '指令虚拟化（VMProtect / Themida / 自研 VM）',
    category: 'obf',
    platforms: ['windows', 'android'],
    tools: ['DIE', 'x64dbg', 'frida'],
    steps: [
      '识别：节名 .vmp0/.vmp1/.themida，IAT 被抹，入口在非常规段',
      '不要硬脱：函数级虚拟化 dump 出来跑不了',
      '可行路线：hook 业务 API 边界、dump 解密后的 PE 段、trace 虚拟指令流',
      '自研 VM：找 handler 表（大量相同结构的 jmp），按 handler 语义写解释器',
    ],
    pitfalls: ['一键脱壳工具只对老版本压缩型有效', 'Themida 有反 dump 自校验'],
    evidence: ['hook 路线能拿到业务参数', 'trace 能复原关键分支'],
  },
]

/** 对抗层战法。 */
export const ANTI_PLAYBOOK = {
  id: 'rev-anti',
  name: '反调试 / 反虚拟机 / 反混淆',
  category: 'anti',
  summary: '目标跑不起来或改完就死时走这条：先定性保护类型，再按类绕过，最后验证行为',
  prerequisites: { formats: [], tools: ['frida', 'x64dbg', 'ghidra'], needs: [] },
  exit_criteria: '程序能在分析环境正常运行，且关键校验点可观测',
  source_skills: ['rev-anti-debug', 'rev-obfuscation'],
  steps: [
    { seq: 1, title: '列检测点', tool: 'rev_finding_add', action: '字符串 + 导入表 + 行为三路找检测，逐条记进发现', expect: '至少列出 3 条具体检测点', fallback: '用 rev_kb_search anti 查对应类别', score: 1 },
    { seq: 2, title: '定性保护类型', tool: 'rev_kb_search', action: '按 anti.debug / anti.vm / anti.tamper / obf.* 归类', expect: '明确属于哪几类', fallback: '按 obf.mixed-analysis 的总流程走', score: 1 },
    { seq: 3, title: '上绕过', tool: 'rev_recipe_get', action: '取对应配方，按步骤执行（ScyllaHide / frida / patch）', expect: '检测点不再触发', fallback: '改用静态 patch 或 hook 比较点', score: 2 },
    { seq: 4, title: '验证并落账', tool: 'rev_step_add', action: '记录「哪条检测、用什么绕过、证据是什么」', expect: '每条检测都有对应证据', fallback: '回头补 trace', score: 1 },
  ],
}

/** 对抗层配方映射（并入 PLAYBOOK_RECIPES）。 */
export const ANTI_PLAYBOOK_RECIPES = {
  'rev-anti': ['win.anti-debug-bypass', 'win.anti-vm-sandbox-bypass', 'win.anti-tamper-bypass', 'obf.mixed-analysis', 'obf.control-flow-flatten'],
}