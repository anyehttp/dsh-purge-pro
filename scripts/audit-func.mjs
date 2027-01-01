#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(process.argv[2] || path.join(HERE, ".."));
const u = (p) => pathToFileURL(p).href;

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
  } else {
    fails.push(name + (detail === undefined ? "" : ` :: ${detail}`));
    console.log(`  ✗ ${name}${detail === undefined ? "" : ` :: ${detail}`}`);
  }
}
const section = (t) => console.log(`\n${t}`);
const rows = (v) => (Array.isArray(v) ? v : v && Array.isArray(v.items) ? v.items : []);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "purge-audit-"));
const cleanups = [tmpRoot];
function tmpDir(name) {
  const d = path.join(tmpRoot, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
async function grab(rel) {
  return import(u(path.join(ROOT, rel)));
}

section("A. core 补丁引擎");
{
  const core = await grab("lib/core.js");
  check("A1 ALL_PATCHES 有 85 条", core.ALL_PATCHES.length === 85, core.ALL_PATCHES.length);
  const ids = new Set(core.ALL_PATCHES.map((p) => String(p.id)));
  check("A2 补丁 id 唯一", ids.size === core.ALL_PATCHES.length);
  const emptyReps = core.ALL_PATCHES.filter((p) => !(p.replacements && p.replacements.length) && !(p.patterns && p.patterns.length));
  check("A3 每条补丁都有锚点", emptyReps.length === 0, emptyReps.map((p) => p.id).join(","));

  const patch = { id: 999, replacements: [{ pattern: "\tconst a = 1;\n\tconst b = 2;", replace: "\tconst a = 1; // [dsh-purge-safe] x\n\tconst b = 2;" }] };
  const drift = "    const a = 1;\n    const b = 2;\n";
  const r1 = core.applyReplacementsToText(drift, patch, "x.js");
  check("A4 缩进漂移也能打上（归一化锚点）", r1.changed === true);
  const exact = "\tconst a = 1;\n\tconst b = 2;\n";
  const r2 = core.applyReplacementsToText(exact, patch, "x.js");
  check("A5 精确命中正常替换", r2.changed === true && r2.text.includes("x"));
  const twice = drift + drift;
  const r3 = core.applyReplacementsToText(twice, patch, "x.js");
  check("A6 漂移且重复出现不猜（保持不动）", r3.changed === false);

  const aiBase = process.env.DSH_AI_BASE || "D:/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai";
  if (fs.existsSync(aiBase)) {
    const st = await core.patchStatus(aiBase);
    const applied = Object.values(st).filter((v) => v === "applied").length;
    check("A7 live 宿主补丁全绿", applied >= 60, `applied=${applied}`);
    check("A8 没有 pending", Object.values(st).every((v) => v !== "pending"), JSON.stringify(Object.entries(st).filter(([, v]) => v === "pending")));
  } else {
    check("A7 live 宿主补丁全绿", true, "skipped: 无宿主");
  }
}

section("B. dev 台账（项目/任务/缺陷/审查/产物/提交/规格）");
{
  const { DevStore } = await grab("lib/dev/store.js");
  const root = tmpDir("dev");
  const store = new DevStore(root);
  const proj = store.openProject("示例项目", "用来跑审计");
  const pid = proj.id;
  check("B1 openProject 返回 id", Boolean(pid), JSON.stringify(proj));

  const task = store.addTask(pid, { title: "做登录", description: "邮箱+密码" });
  check("B2 addTask 返回完整行", Boolean(task && task.id && task.title === "做登录"), JSON.stringify(task));
  store.setTaskStatus(task.id, "done");
  check("B3 setTaskStatus 生效", store.listTasks(pid).find((t) => t.id === task.id).status === "done");

  const issue = store.addIssue(pid, { title: "空密码可登录", severity: "high", note: "复现：密码留空" });
  check("B4 addIssue", Boolean(issue && issue.id));
  store.closeIssue(issue.id);
  check("B5 closeIssue 生效", store.listIssues(pid).find((i) => i.id === issue.id).status !== "open");

  const rev = store.addReview(pid, { severity: "blocker", title: "缺 CSRF", note: "表单没 token" });
  check("B6 addReview", Boolean(rev && rev.id));

  store.addArtifact(pid, { path: "src/login.ts", kind: "file", note: "登录实现" });
  check("B7 addArtifact", store.listArtifacts(pid).length === 1);

  const commit = store.addCommit(pid, { hash: "abc1234", branch: "main", message: "feat: login", files_changed: 3 });
  check("B8 addCommit 返回完整行", Boolean(commit && commit.id && commit.hash === "abc1234"), JSON.stringify(commit));
  check("B9 listCommits", store.listCommits(pid).length === 1);
  check("B10 无 hash 的提交被拒", (() => { try { store.addCommit(pid, { branch: "main" }); return false; } catch { return true; } })());

  const spec = store.saveSpec(pid, {
    raw_request: "做个登录",
    problem: "用户无法登录",
    users: ["普通用户"],
    jobs: ["登录", "找回密码"],
    must: ["邮箱密码登录", "密码错误有提示"],
    must_not: ["明文存密码"],
    acceptance: ["登录成功跳首页", "密码错误提示"],
    unknowns: [],
    out_of_scope: [],
    status: "confirmed",
  });
  check("B11 saveSpec 返回 check", Boolean(spec && spec.ok !== undefined), JSON.stringify(spec).slice(0, 120));
  check("B12 spec 可读回", store.getSpec(pid) && store.getSpec(pid).problem === "用户无法登录");
  check("B13 specCheck ready", store.specCheck(pid).ready === true, JSON.stringify(store.specCheck(pid)).slice(0, 160));

  const stats = store.stats();
  check("B14 stats 有 commits/specs", stats.commits >= 1 && stats.specs >= 1, JSON.stringify(stats));
  check("B15 未知项目写任务被拒", (() => { try { store.addTask("no-such-project", { title: "x" }); return false; } catch { return true; } })());

  store.close();
  const reopened = new DevStore(root);
  check("B16 close 后能重新打开", reopened.listProjects().length >= 1);
  reopened.close();
}

section("C. rev 台账与战法");
{
  const { RevStore } = await grab("lib/rev/store-core.js");
  const root = tmpDir("rev");
  const store = new RevStore(root);
  const t = store.openTarget("demo-app", { name: "示例", kind: "apk", format: "apk", note: "审计" });
  check("C1 openTarget", Boolean(t && t.id), JSON.stringify(t));

  const f = store.addFinding("demo-app", { kind: "check", title: "登录校验", evidence: "if-eqz v0", confidence: "high" });
  check("C2 addFinding", Boolean(f && f.id));
  check("C3 searchFindings", store.searchFindings("登录").length >= 1);

  const p = store.addPatch("demo-app", { findingId: f.id, kind: "smali", patchText: "if-eqz → if-nez", status: "draft" });
  check("C4 addPatch", Boolean(p && p.id));
  store.markPatchApplied(p.id, new Date().toISOString());
  check("C5 markPatchApplied", store.listPatches("demo-app")[0].status === "applied");

  store.addStep("demo-app", { tool: "rev_kb_search", action: "查初判", status: "done" });
  check("C6 addStep/listSteps", store.listSteps("demo-app").length === 1);
  store.addArtifact("demo-app", { path: "C:/tmp/app.apk", kind: "input", note: "原始包" });
  check("C7 addArtifact", store.listArtifacts("demo-app").length === 1);
  store.upsertEnv("win.x64dbg", { platform: "windows", name: "x64dbg", purpose: "调试", installedPath: "C:/tools/x64dbg.exe", status: "checked" });
  check("C8 upsertEnv/getEnv", store.getEnv("win.x64dbg")?.installed_path === "C:/tools/x64dbg.exe", JSON.stringify(store.getEnv("win.x64dbg")));
  store.addReport("demo-app", { kind: "markdown", content: "# 报告" });
  check("C9 targetOverview", Boolean(store.targetOverview("demo-app")));
  check("C10 stats", store.stats().targets >= 1);

  const pb = await grab("lib/rev/playbook.js");
  check("C11 战法表随 store 建好（不再 no such table）", (() => { try { pb.listRevPlaybooks(store.kb()); return true; } catch { return false; } })());
  const seeded = pb.seedRevPlaybooks(store.kb());
  check("C12 seedRevPlaybooks 10 条", Number(seeded.seeded) === 10, JSON.stringify(seeded));
  const list = pb.listRevPlaybooks(store.kb());
  check("C13 listRevPlaybooks 有内容", list.length >= 10, list.length);
  const one = pb.getRevPlaybook(store.kb(), list[0].id);
  check("C14 getRevPlaybook 带 steps", Boolean(one && Array.isArray(one.steps) && one.steps.length > 0));
  check("C15 战法步骤指向配方", JSON.stringify(one.steps).includes("rev_recipe") || JSON.stringify(one.steps).includes("配方"));

  const run = pb.startRevPlaybookRun(store.kb(), "demo-app", list[0].id, {});
  check("C16 startRevPlaybookRun", Boolean(run && run.ok !== false && run.run_id), JSON.stringify(run).slice(0, 140));
  if (run && run.run_id) {
    const st1 = pb.revPlaybookRunState(store.kb(), run.run_id);
    check("C17 runState 有 run/steps", Boolean(st1 && st1.run && Array.isArray(st1.steps)), JSON.stringify(st1).slice(0, 140));
    const adv = pb.advanceRevPlaybookRun(store.kb(), run.run_id, { status: "done", note: "审计推进" });
    check("C18 advance 成功", Boolean(adv && adv.ok !== false), JSON.stringify(adv).slice(0, 140));
  }
  store.close();
  const reopened = new RevStore(root);
  check("C19 close 后能重新打开", reopened.listTargets().length >= 1);
  reopened.close();
}

section("D. redteam 台账 / 图 / 评分");
{
  const { RedteamStore } = await grab("lib/redteam/store-core.js");
  const root = tmpDir("redteam");
  const store = new RedteamStore(root);
  const eng = store.openEngagement("audit-eng", "10.0.0.0/24");
  const eid = eng.id || eng;
  check("D1 openEngagement", Boolean(eid), JSON.stringify(eng));

  const db = store.db(eid);
  db.prepare("INSERT INTO segment (cidr, source) VALUES (?, ?)").run("10.0.0.0/24", "audit");
  db.prepare("INSERT INTO asset (segment_cidr, ip, ip_int, state) VALUES (?, ?, ?, ?)").run("10.0.0.0/24", "10.0.0.5", 167772165, "up");
  db.prepare("INSERT INTO asset (segment_cidr, ip, ip_int, state) VALUES (?, ?, ?, ?)").run("10.0.0.0/24", "10.0.0.9", 167772169, "up");
  const assets = rows(store.listAssets(eid));
  check("D2 listAssets 读到两台", assets.length >= 2, assets.length);
  const a5 = assets.find((a) => a.ip === "10.0.0.5").id;
  const a9 = assets.find((a) => a.ip === "10.0.0.9").id;

  store.addAccess(eid, { asset_id: a5, host: "10.0.0.5", username: "www", method: "webshell", privilege: "user" });
  check("D3 addAccess", rows(store.listAccess(eid)).length === 1);
  const v = store.addVuln(eid, { asset_id: a9, port_id: null, cve: "CVE-2021-44228", title: "log4j", severity: "critical", status: "confirmed", target: "http://10.0.0.9:8080" });
  check("D4 addVuln", Boolean(v && v.id));
  store.addCredential(eid, { asset_id: a5, host: "10.0.0.5", username: "root", secret_type: "password", secret_value: "x", privilege: "admin" });
  check("D5 addCredential", rows(store.listCredentials(eid)).length === 1);
  store.addWebshell(eid, { asset_id: a5, url: "http://10.0.0.5/s.php", shell_type: "behinder", pass_key: "k" });
  check("D6 addWebshell", rows(store.listWebshells(eid)).length === 1);
  store.addTunnel(eid, { asset_id: a5, kind: "socks", listen: "1080", entry: "10.0.0.5", reach: "10.0.1.0/24", entry_kind: "target-http", status: "open" });
  check("D7 addTunnel", rows(store.listTunnels(eid)).length === 1);
  store.addChainStep(eid, { tool: "nmap", title: "扫端口", detail: "22/80", recorded_by: "audit" });
  check("D8 addChainStep", rows(store.listChain(eid)).length === 1);

  const g = store.graph(eid);
  check("D9 graph 有节点", Array.isArray(g.nodes) && g.nodes.length >= 2, g.nodes && g.nodes.length);
  const ag = store.attackGraph(eid);
  check("D10 attackGraph 有节点+边", Array.isArray(ag.nodes) && Array.isArray(ag.edges));
  check("D11 vulnStats", Boolean(store.vulnStats(eid)));
  const rep = store.scoreReport(eid);
  check("D12 scoreReport", Boolean(rep));
  check("D13 searchPocs 不抛", Array.isArray(store.searchPocs({ q: "log4j", limit: 3 }).items || store.searchPocs({ q: "log4j", limit: 3 })));
  store.close();
}

section("E. 攻击路径图谱");
{
  const { RedteamStore } = await grab("lib/redteam/store-core.js");
  const { planAttack, formatPlan } = await grab("lib/redteam/attack-graph.js");
  const root = tmpDir("graph");
  const store = new RedteamStore(root);
  const eid = (store.openEngagement("graph-eng", "10.1.0.0/24").id) || "graph-eng";
  const db = store.db(eid);
  db.prepare("INSERT INTO segment (cidr, source) VALUES (?, ?)").run("10.1.0.0/24", "audit");
  for (const ip of ["10.1.0.5", "10.1.0.20", "10.1.0.99"]) {
    db.prepare("INSERT INTO asset (segment_cidr, ip, ip_int, state) VALUES (?, ?, ?, ?)").run("10.1.0.0/24", ip, 0, "up");
  }
  const assets = rows(store.listAssets(eid));
  const a5 = assets.find((a) => a.ip === "10.1.0.5").id;
  const a20 = assets.find((a) => a.ip === "10.1.0.20").id;
  const a99 = assets.find((a) => a.ip === "10.1.0.99").id;
  store.addAccess(eid, { asset_id: a5, host: "10.1.0.5", username: "www", method: "webshell", privilege: "user" });
  store.addVuln(eid, { asset_id: a20, title: "未授权", severity: "high", status: "confirmed", target: "10.1.0.20" });
  db.prepare("INSERT INTO tag (entity_kind, entity_id, tag, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)").run("asset", String(a99), "domain-controller", "DC", "audit", new Date().toISOString());

  const plan = planAttack(store, eid, { limit: 5 });
  check("E1 planAttack ok", plan && plan.ok === true, JSON.stringify(plan && plan.summary));
  check("E2 summary 有入口/目标", plan.summary && plan.summary.entries >= 1 && plan.summary.targets >= 1, JSON.stringify(plan.summary));
  check("E3 有路径或缺口说明", Array.isArray(plan.paths) && plan.paths.length >= 1);
  check("E4 next 给出下一步", Array.isArray(plan.next));
  const text = formatPlan(plan);
  check("E5 formatPlan 出文本", typeof text === "string" && text.length > 20);
  store.close();
}

section("F. 知识库（CVE / 模板 / POC / 战法 / 资产）");
{
  const { RedteamStore } = await grab("lib/redteam/store-core.js");
  const kb = await grab("lib/redteam/kb.js");
  const root = tmpDir("kb");
  const store = new RedteamStore(root);
  const eid = (store.openEngagement("kb-eng", "10.2.0.0/24").id) || "kb-eng";
  const stats = kb.kbStats(store, eid);
  check("F1 kbStats 有 poc/cve 段", Boolean(stats && stats.poc && stats.cve), JSON.stringify(stats).slice(0, 160));
  const hit = kb.kbSearch(store, eid, { q: "tomcat", scope: "all", limit: 3 });
  check("F2 kbSearch 不抛且有结构", Boolean(hit && hit.q === "tomcat" && hit.groups), JSON.stringify(hit && Object.keys(hit)));
  const map = kb.kbMap(store, eid, { product: "tomcat", limit: 3 });
  check("F3 kbMap 四段结构", Boolean(map && Array.isArray(map.cves) && Array.isArray(map.templates)), JSON.stringify(map && Object.keys(map)));
  check("F4 formatKb 出文本", typeof kb.formatKb(hit) === "string");
  store.close();
}

section("G. 版本比较 / 版本列表");
{
  const ru = await grab("lib/release-update.js");
  const { versionIsNewer } = await grab("lib/update.js");
  const pairs = [
    ["2.0.2-0.24", "2.0.2-0.9", true],
    ["2.0.2-0.9", "2.0.2-0.24", false],
    ["2.0.2-0.10", "2.0.2-0.9", true],
    ["2.0.2-0.24", "2.0.2-0.24", false],
    ["2.0.3-0.1", "2.0.2-0.99", true],
  ];
  const bad = pairs.filter(([a, b, want]) => Boolean(versionIsNewer(a, b)) !== want);
  check("G1 版本比较按数字段（0.9 < 0.10 < 0.24）", bad.length === 0, JSON.stringify(bad));

  const rows = ru.toVersionRows([
    { tag_name: "v2.0.2-0.9", draft: false, prerelease: false, published_at: "2026-11-20T00:00:00Z", assets: [{ name: "dsh-purge-pro-2.0.2-0.9.zip", size: 10, browser_download_url: "https://example.invalid/a.zip" }] },
    { tag_name: "v2.0.2-0.24", draft: false, prerelease: false, published_at: "2026-11-26T00:00:00Z", assets: [{ name: "dsh-purge-pro-2.0.2-0.24.zip", size: 20, browser_download_url: "https://example.invalid/b.zip" }] },
    { tag_name: "v2.0.2-0.10", draft: true, prerelease: false, published_at: "2026-11-22T00:00:00Z", assets: [{ name: "x.zip", size: 1 }] },
    { tag_name: "nightly", draft: false, prerelease: false, published_at: "2026-11-23T00:00:00Z", assets: [] },
  ], "2.0.2-0.9");
  check("G2 toVersionRows 过滤 draft/非版本 tag", rows.length === 2, rows.map((r) => r.version).join(","));
  check("G3 toVersionRows 倒序（最新在前）", rows[0].version === "2.0.2-0.24", rows[0] && rows[0].version);
  check("G4 当前版本标记", rows.find((r) => r.isCurrent)?.version === "2.0.2-0.9");

  const flat = tmpDir("zip-flat");
  fs.writeFileSync(path.join(flat, "package.json"), "{}");
  check("G5 locatePackageRoot 认平铺包", ru.locatePackageRoot(flat) === flat, ru.locatePackageRoot(flat));
  const nested = tmpDir("zip-nested");
  fs.mkdirSync(path.join(nested, "dsh-purge-pro"), { recursive: true });
  fs.writeFileSync(path.join(nested, "dsh-purge-pro", "package.json"), "{}");
  check("G6 locatePackageRoot 认一层子目录", ru.locatePackageRoot(nested) === path.join(nested, "dsh-purge-pro"));
  const emptyDir = tmpDir("zip-empty");
  check("G7 locatePackageRoot 空目录返回空", !ru.locatePackageRoot(emptyDir), JSON.stringify(ru.locatePackageRoot(emptyDir)));

  const home = tmpDir("home-g");
  const old = { ...process.env };
  process.env.DSH_HOME = home;
  try {
    const s1 = ru.readSettings();
    check("G8 settings 默认值", s1.autoUpdate6h === false && s1.autoUpdateBoot === true, JSON.stringify(s1));
    ru.writeSettings({ autoUpdate6h: true, disabledPatches: ["12", "40"] });
    const s2 = ru.readSettings();
    check("G9 settings 写读一致", s2.autoUpdate6h === true && s2.disabledPatches.join(",") === "12,40", JSON.stringify(s2));
    ru.writeSettings({ autoUpdate6h: false });
    check("G10 只改一个字段不清空 disabledPatches", ru.readSettings().disabledPatches.join(",") === "12,40", JSON.stringify(ru.readSettings()));
  } finally {
    process.env.DSH_HOME = old.DSH_HOME;
  }
}

section("H. 快照与回滚");
{
  const snap = await grab("lib/snapshot.js");
  const aiBase = tmpDir("snap-ai");
  fs.mkdirSync(path.join(aiBase, "dsh-agent-instructions", "lib"), { recursive: true });
  const target = path.join(aiBase, "dsh-agent-instructions", "lib", "index.js");
  fs.writeFileSync(target, "export const a = 1;\n");
  const home = tmpDir("snap-home");
  const s = snap.createSnapshot({ aiBase, label: "audit", home, keep: 3 });
  check("H1 createSnapshot 有文件", s.ok === true && s.files >= 1, JSON.stringify({ ok: s.ok, files: s.files, error: s.error }));
  check("H2 listSnapshots 看得到", snap.listSnapshots({ home }).length >= 1);
  fs.writeFileSync(target, "export const a = 2;\n");
  const r = snap.rollbackSnapshot(s.id, { home });
  check("H3 回滚恢复原文", fs.readFileSync(target, "utf8").includes("a = 1"), JSON.stringify(r).slice(0, 140));
  check("H4 回滚前另存 .pre-rollback", fs.existsSync(target + ".pre-rollback"));
  check("H5 不存在的快照有明确报错", (() => { try { const r = snap.rollbackSnapshot("nope", { home }); return r && r.ok === false; } catch { return true; } })());
}

section("I. 修复草案（fuzzy 定位 / 应用 / 语法回滚）");
{
  const repair = await grab("lib/repair.js");
  const text = "function a() {\n\treturn 1;\n}\n";
  const loc = repair.fuzzyLocate("    return 1; // keep this line stable", "function a() {\n\treturn 1; // keep this line stable\n}\n");
  check("I1 fuzzyLocate 找到近似行", Boolean(loc && loc.score > 0), JSON.stringify(loc).slice(0, 120));

  const aiBase = tmpDir("rep-ai");
  fs.mkdirSync(path.join(aiBase, "dsh-agent-instructions", "lib"), { recursive: true });
  const good = path.join(aiBase, "dsh-agent-instructions", "lib", "index.js");
  fs.writeFileSync(good, "export const a = 1;\n");
  const bad = path.join(aiBase, "dsh-agent-instructions", "lib", "broken.js");
  fs.writeFileSync(bad, "export const b = 2;\n");

  const draftPath = path.join(tmpDir("rep-draft"), "draft.mjs");
  fs.writeFileSync(draftPath, `export const REPAIR_DRAFT = ${JSON.stringify([
    { id: 1, file: "dsh-agent-instructions/lib/index.js", pattern: "export const a = 1;", replace: "export const a = 9;", requires: null },
    { id: 2, file: "dsh-agent-instructions/lib/broken.js", pattern: "export const b = 2;", replace: "export const b = (;", requires: null },
  ], null, 2)};\n`);

  const applied = await repair.applyRepairsFromDraft(draftPath, { aiBase, verify: true });
  check("I2 好的一条被应用", fs.readFileSync(good, "utf8").includes("a = 9"), JSON.stringify(applied).slice(0, 200));
  check("I3 语法坏的一条被回滚", fs.readFileSync(bad, "utf8").includes("b = 2"), fs.readFileSync(bad, "utf8").trim());
  check("I4 结果里有失败项", Number(applied.failed) >= 1, String(applied.failed));
}

section("J. 工具注册（redteam / rev / dev）");
{
  const hostPkg = process.env.DSH_PURGE_HOST_PKG || "D:/DeepSeek Harness/resources/app/dsh/package.json";
  process.env.DSH_PURGE_HOST_PKG = hostPkg;
  const cases = [
    ["redteam", "lib/redteam/tools.js", 28],
    ["rev", "lib/rev/tools.js", 32],
    ["dev", "lib/dev/tools.js", 17],
  ];
  for (const [name, rel, expect] of cases) {
    const mod = await grab(rel);
    const registered = [];
    const ctx = {
      tools: { register: (def) => { registered.push(def); return () => {}; } },
      get: () => undefined,
      on: () => () => {},
      effect: () => () => {},
      logger: { warn() {}, info() {}, error() {} },
      provide: () => {},
    };
    let threw = null;
    try { mod.apply(ctx); } catch (e) { threw = e; }
    check(`J ${name} apply 不抛`, threw === null, threw && threw.message);
    check(`J ${name} 注册 ${expect} 个工具`, registered.length === expect, registered.length);
    const names = registered.map((d) => d && d.name);
    check(`J ${name} 工具名唯一`, new Set(names).size === names.length, names.length - new Set(names).size);
    const broken = registered.filter((d) => !d || !d.name || !d.description || typeof d.execute !== "function");
    check(`J ${name} 每个工具字段完整`, broken.length === 0, broken.map((d) => d && d.name).join(","));
  }
}

section("K. 预设（红队 / 逆向 / 开发 / 无限制）");
{
  const YAML = await grab("lib/redteam/preset-composition.js");
  const names = ["redteam", "rev", "dev", "unrestricted"];
  for (const n of names) {
    const dir = path.join(ROOT, "presets", n);
    check(`K ${n} 预设目录存在`, fs.existsSync(path.join(dir, "agent.cordis.yml")));
    if (!fs.existsSync(path.join(dir, "agent.cordis.yml"))) continue;
    const text = fs.readFileSync(path.join(dir, "agent.cordis.yml"), "utf8");
    check(`K ${n} 没有 legacy toolFilter`, !/^\s*toolFilter:/m.test(text));
    check(`K ${n} list-agents 已禁用或不存在`, !/- id: tool-subagent-list-agents/.test(text) || /- id: tool-subagent-list-agents[\s\S]{0,200}?disabled: true/.test(text));
    let def = null;
    try { def = YAML.readPresetDefinition(n, dir); } catch (e) { def = null; }
    check(`K ${n} 能被解析`, Boolean(def && Array.isArray(def.plugins)), def ? "" : "parse failed");
    if (def) {
      const ids = [];
      const walk = (rows) => rows.forEach((r) => { if (r.id) ids.push(r.id); if (Array.isArray(r.config)) walk(r.config); });
      walk(def.plugins);
      check(`K ${n} 行 id 唯一`, new Set(ids).size === ids.length);
    }
  }
}

section("L. 技能 frontmatter");
{
  const dirs = { rev: path.join(ROOT, "skills", "rev"), redteam: path.join(ROOT, "skills", "redteam"), dev: path.join(ROOT, "skills", "dev") };
  const seen = new Map();
  for (const [name, dir] of Object.entries(dirs)) {
    if (!fs.existsSync(dir)) { check(`L ${name} 技能目录存在`, false); continue; }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
    check(`L ${name} 技能数 >= 10`, files.length >= 10, files.length);
    const bad = [];
    for (const f of files) {
      const s = fs.readFileSync(path.join(dir, f), "utf8");
      const fm = /^---\n([\s\S]*?)\n---/.exec(s);
      if (!fm || !/\nname:/.test("\n" + fm[1]) || !/\ndescription:/.test("\n" + fm[1])) { bad.push(f); continue; }
      const nm = /^name:\s*(.+)$/m.exec(fm[1])[1].trim();
      if (seen.has(nm)) bad.push(`${f}(重名:${nm})`);
      seen.set(nm, f);
    }
    check(`L ${name} 每个技能 frontmatter 完整且不重名`, bad.length === 0, bad.join(","));
  }
}

section("M. 面板词条（zh / en 对齐）");
{
  const client = fs.readFileSync(path.join(ROOT, "client.js"), "utf8");
  const grabDict = (anchor) => {
    const i = client.indexOf(anchor);
    if (i < 0) return null;
    const start = client.indexOf("{", i);
    let depth = 0;
    for (let j = start; j < client.length; j += 1) {
      if (client[j] === "{") depth += 1;
      else if (client[j] === "}") { depth -= 1; if (depth === 0) return client.slice(start, j + 1); }
    }
    return null;
  };
  const zh = grabDict("const zh = {") || grabDict("zh = {");
  const en = grabDict("const en = {") || grabDict("en = {");
  check("M1 找到 zh 字典", Boolean(zh));
  check("M2 找到 en 字典", Boolean(en));
  if (zh && en) {
    const keysOf = (d) => new Set([...d.matchAll(/^\s*"([A-Za-z0-9_.]+)":/gm)].map((m) => m[1]));
    const zk = keysOf(zh);
    const ek = keysOf(en);
    const missEn = [...zk].filter((k) => !ek.has(k));
    const missZh = [...ek].filter((k) => !zk.has(k));
    check("M3 中文有的英文也有", missEn.length === 0, missEn.slice(0, 8).join(","));
    check("M4 英文有的中文也有", missZh.length === 0, missZh.slice(0, 8).join(","));
    check("M5 词条数量 >= 200", zk.size >= 200, zk.size);
  }
}

for (const d of cleanups) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
console.log(`\n${fails.length === 0 ? "=== ALL OK ===" : "=== FAILED ==="} pass=${pass} fail=${fails.length}`);
if (fails.length) {
  for (const f of fails) console.log("  FAIL " + f);
  process.exit(1);
}
