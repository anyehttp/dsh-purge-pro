#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import * as core from "../lib/core.js";
import * as rules from "../lib/rules.js";
import * as reapply from "../lib/reapply.js";
import { detectHostVersion, declaredTargets, checkHostSupport, supportWarning } from "../lib/hostversion.js";
import { buildPatchReport, formatPatchReport } from "../lib/report.js";
import { runDoctor, formatDoctor } from "../lib/doctor.js";
import { diffPlan, formatDiff, explainPatch, formatExplain, verifyInject, formatVerify } from "../lib/inspect.js";
import { probeHost, formatProbe, runSelfTest, formatSelfTest } from "../lib/probe.js";
import { writeHtmlReport } from "../lib/redteam/report-html.js";
import { engagementStats, formatStats } from "../lib/redteam/stats.js";
import { inheritAssets, formatInherit } from "../lib/redteam/inherit.js";
import { proposeRepairs, formatRepair, writeRepairDraft, applyRepairsFromDraft, formatApplyRepairs } from "../lib/repair.js";
import { createSnapshot, listSnapshots, rollbackSnapshot, formatSnapshots, formatRollback } from "../lib/snapshot.js";
import { readSettings, writeSettings } from "../lib/release-update.js";

const args = process.argv.slice(2);

function argValue(name) {
  const inline = args.find((a) => a.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length && !args[idx + 1].startsWith("--")) return args[idx + 1];
  return "";
}

function selectPatches() {
  const raw = argValue("--only");
  if (!raw) return core.ALL_PATCHES;
  const wanted = new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  const chosen = core.ALL_PATCHES.filter((p) => wanted.has(String(p.id)) || wanted.has(p.name));
  if (chosen.length === 0) {
    console.log(`[ERROR] --only 没有匹配到任何补丁：${raw}`);
    process.exit(1);
  }
  return chosen;
}

function printStatus(state) {
  const out = [];
  out.push("dsh-purge-pro 状态 / Status");
  out.push("  宿主 / surface " + (state.surface || "web"));
  out.push("  DSH_HOME      " + state.dsh_home);
  if (state.desktop_install) out.push("  桌面安装       " + state.desktop_install);
  if (state.ai_base) {
    out.push("  插件根 / root  " + state.ai_base);
    for (const [key, fp] of Object.entries(state.files)) {
      out.push(`    ${key.padEnd(22)} ${fp}`);
    }
  } else {
    out.push("  插件根 / root  " + core.missingAiBaseMessage());
  }
  out.push(`  shim 目录      ${state.shim_dir || "未定位 / not found"}`);
  out.push(`  备份 / backup  ${state.has_backup ? "有 / yes" : "无 / no"}`);
  out.push(`  注入文件       ${state.override_path}`);
  out.push(`  注入状态       ${state.override_status}`);
  out.push("");
  out.push(`  补丁 ${state.patches_applied}/${core.ALL_PATCHES.length} 已清洗, ${state.patches_pending} 待清洗`);
  for (const p of core.ALL_PATCHES) {
    const s = state.patch_status[p.id];
    const mark = s === "applied" ? "✓" : s === "pending" ? "✗" : "·";
    out.push(`    ${mark} [#${String(p.id).padEnd(2)}] ${p.name.padEnd(30)} ${p.layer}/${p.layer_en} — ${s}`);
  }
  try {
    const detected = detectHostVersion({ aiBase: state.ai_base });
    if (detected.version) out.push(`  宿主版本 / host  ${detected.version} (${detected.source})`);
    else out.push("  宿主版本 / host  未知 / unknown");
    const check = checkHostSupport(detected, declaredTargets());
    const warn = supportWarning(check);
    if (warn) out.push(`  ${warn}`);
  } catch { /* 版本探测失败不拦状态显示 */ }
  out.push("");
  out.push(`  shim: dsh.cmd=${state.shim_cmd}  dsh.ps1=${state.shim_ps1}  dsh=${state.shim_bin}`);
  return out.join("\n");
}

async function main() {
  const mode = args.map((a) => String(a).split("=")[0]).find((a) => [
    "--apply", "--revert", "--uninstall", "--status", "--edit", "--report", "--help",
    "--doctor", "--diff", "--explain", "--verify", "--probe", "--selftest",
    "--playbooks", "--plan", "--kb", "--kb-map",
    "--report-html", "--stats", "--inherit", "--repair", "--kb-build",
    "--rev-targets", "--rev-target", "--rev-env", "--rev-kb", "--rev-playbooks", "--rev-stats",
    "--rev-recipes", "--rev-recipe", "--rev-arsenal", "--rev-arsenal-dump",
  "--migrate", "--disable", "--enable", "--snapshots", "--rollback",
  ].includes(a));

  if (mode === "--help" || args.includes("-h")) {
    console.log(`dsh-purge-pro 用法:
  dsh-purge-pro --status      显示状态
  dsh-purge-pro --apply       应用全部清洗（提示词+代码+shim+override）
  dsh-purge-pro --diff        预演：只读，列出 apply 会改哪些文件的哪些行
  dsh-purge-pro --doctor      预检：运行时/宿主/补丁/预设/注入链 逐项体检（--fix 自动修）
  dsh-purge-pro --explain <id> 单条补丁放大镜：锚点在哪、为什么没落地
  dsh-purge-pro --verify      注入实证：读会话日志确认注入真的进了 system prompt
  dsh-purge-pro --probe <dir> 宿主探针：指一棵解包树，预判新版 dsh 上哪些补丁会失效
  dsh-purge-pro --selftest    自检：补丁表不变量（id/锚点/markers/变体/BOM/exports）
  dsh-purge-pro --report      锚点审计：逐补丁×文件×replacement 命中报告
  dsh-purge-pro --playbooks   战法库：列表 / --id= 单条 / --ports= --tags= 匹配
  dsh-purge-pro --plan        攻击路径：--engagement=<id> [--targets=1,2] [--max-hops=6]
  dsh-purge-pro --kb <q>      知识库检索：--scope=all|poc|cve|template|exploit|repo|asset|playbook|score
  dsh-purge-pro --kb-map --product=<名> [--version=<v>]  指纹→CVE→模板→POC
  dsh-purge-pro --report-html 单文件 HTML 报告：--engagement=<id> [--out=] [--no-shots]
  dsh-purge-pro --stats       复盘统计：工具成功率 / 战法完成度 / 按天密度
  dsh-purge-pro --inherit     跨舵标复用资产：--from=<源舵标> [--engagement=<目标>] [--dry-run]
  dsh-purge-pro --disable=1,2   关掉指定补丁（写进 settings.json 的 disabledPatches，apply 时跳过）
dsh-purge-pro --enable=1,2    重新打开指定补丁
dsh-purge-pro --snapshots     列出宿主文件快照
dsh-purge-pro --rollback=<id> 用某份快照把宿主文件整份写回（写前另存 .pre-rollback）
dsh-purge-pro --repair      锚点修复建议：宿主升级后找最像的新锚点（--out= 出草案）
dsh-purge-pro --repair --apply --draft=repair-draft.mjs   应用已编辑 replace 的草案（逐条备份+回滚，默认写后跑 node --check，坏了立刻回滚；--no-verify 可关）
  dsh-purge-pro --kb-build    构建离线漏洞库（联网一次；--years=2015-2026）
  dsh-purge-pro --rev-targets 逆向目标列表：--limit=200
  dsh-purge-pro --rev-target <id>  单个目标的台账全貌（发现/补丁/流水/产物）
  dsh-purge-pro --rev-env     逆向环境清单：本机已装 / 缺失（--platform=windows|linux|macos|iphone|android|web）
  dsh-purge-pro --rev-kb <q>  逆向知识库检索：--category= --platform=
  dsh-purge-pro --rev-playbooks  逆向战法：--id= 单条 / --formats= --tools= 匹配
  dsh-purge-pro --rev-stats   逆向台账统计
  dsh-purge-pro --rev-recipes 逆向配方库：--platform= --tag= --q=（每条都是可直接跑的命令/代码）
  dsh-purge-pro --rev-recipe <id>  单条配方全文（步骤 + 验证 + 已知坑）
  dsh-purge-pro --rev-arsenal 弹药库清单：Frida / Ghidra / IDA / lldb / patcher / mitm / shell
  dsh-purge-pro --rev-arsenal-dump [--id=] [--out=]  把脚本落到 $DSH_HOME/rev/arsenal/
  dsh-purge-pro --migrate     把旧目录名 $DSH_HOME/dsh-purge-safe 迁到 dsh-purge-pro（--dry-run 只看计划）
  dsh-purge-pro --revert      回滚还原
  dsh-purge-pro --uninstall   卸载插件（已应用则先还原）
  dsh-purge-pro --edit        编辑注入文件 prompt-inject.md
  dsh-purge-pro --help        帮助

修饰参数:
  --json            机器可读输出（doctor / verify / report）
  --deep            doctor 额外解码会话日志做实证
  --fix             doctor 自动修复（重建注入文件、禁用不可用的 list-agents 行）
  --only=1,4,40     只处理指定补丁（apply / diff）
  --out=<file>      report 的 JSON 落盘路径`);
    return;
  }

  if (mode === "--doctor") {
    const report = await runDoctor({ fix: args.includes("--fix"), deep: args.includes("--deep") });
    if (args.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctor(report));
    }
    const outArg = args.find((a) => a.startsWith("--out="));
    if (outArg) {
      const fp = path.resolve(process.cwd(), outArg.slice(6));
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, JSON.stringify(report, null, 2), "utf8");
      console.log(`  JSON 已写入 ${fp}`);
    }
    if (report.verdict === "fail") process.exit(1);
    return;
  }

  if (mode === "--diff") {
    const state = await core.gatherState();
    if (!state.ai_base) {
      console.log("[ERROR] " + core.missingAiBaseMessage());
      process.exit(1);
    }
    const plan = diffPlan(state, { only: argValue("--only") });
    if (args.includes("--json")) console.log(JSON.stringify(plan, null, 2));
    else console.log(formatDiff(plan));
    return;
  }

  if (mode === "--explain") {
    const state = await core.gatherState();
    if (!state.ai_base) {
      console.log("[ERROR] " + core.missingAiBaseMessage());
      process.exit(1);
    }
    const id = argValue("--explain") || args[args.indexOf("--explain") + 1] || "";
    const result = explainPatch(state, id);
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(formatExplain(result));
    if (!result.ok) process.exit(1);
    return;
  }

  if (mode === "--verify") {
    const state = await core.gatherState();
    const result = verifyInject(state, { limit: Number(argValue("--limit") || 3) });
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(formatVerify(result));
    return;
  }

  if (mode === "--probe") {
    const raw = argValue("--probe");
    if (!raw) {
      console.log("[ERROR] --probe 需要一个解包目录，例如 --probe D:\\dsh-builds\\a2-asar");
      process.exit(1);
    }
    const roots = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const results = [];
    for (const root of roots) results.push(await probeHost(root));
    if (args.includes("--json")) console.log(JSON.stringify(results, null, 2));
    else console.log(formatProbe(results));
    if (results.some((r) => !r.ok || r.verdict === "partial")) process.exit(1);
    return;
  }

  async function openRedteam() {
    const { RedteamStore } = await import("../lib/redteam/store-core.js");
    const root = process.env.REDTEAM_HOME || path.join(core.findDshHome() || "", "redteam");
    return new RedteamStore(root);
  }

  if (mode === "--playbooks") {
    const { seedPlaybooks, listPlaybooks, formatPlaybookList, getPlaybook, formatPlaybook, matchPlaybooks } = await import("../lib/redteam/playbook.js");
    const store = await openRedteam();
    const db = store.kb();
    const seeded = seedPlaybooks(db);
    const id = argValue("--id");
    if (id) {
      const pb = getPlaybook(db, id);
      if (!pb) { console.log("[ERROR] 没有这条战法：" + id); process.exit(1); }
      console.log(formatPlaybook(pb));
      return;
    }
    const facts = {
      ports: String(argValue("--ports") || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => Number(x)).filter((n) => Number.isFinite(n)),
      services: String(argValue("--services") || "").split(",").map((x) => x.trim()).filter(Boolean),
      fingerprints: String(argValue("--fingerprints") || "").split(",").map((x) => x.trim()).filter(Boolean),
      tags: String(argValue("--tags") || "").split(",").map((x) => x.trim()).filter(Boolean),
      text: String(argValue("--match") || ""),
    };
    const hasFacts = facts.ports.length + facts.services.length + facts.fingerprints.length + facts.tags.length > 0 || facts.text !== "";
    if (hasFacts) {
      const rows = matchPlaybooks(db, facts);
      console.log("按当前事实匹配到 " + rows.length + " 条（ratio 降序）:");
      for (const r of rows) console.log("  " + Number(r.ratio).toFixed(2).padStart(5) + "  " + String(r.id).padEnd(20) + String(r.name) + "  [" + (r.hits || []).join(", ") + "]");
      return;
    }
    const rows = listPlaybooks(db, { stage: argValue("--stage"), category: argValue("--category"), q: argValue("--q") });
    console.log(formatPlaybookList(rows));
    if (args.includes("--json")) console.log(JSON.stringify({ seeded, rows }, null, 2));
    return;
  }

  if (mode === "--plan") {
    const { planAttack, formatPlan } = await import("../lib/redteam/attack-graph.js");
    const store = await openRedteam();
    const engagement = argValue("--engagement") || store.activeEngagementId() || "";
    if (!engagement) { console.log('[ERROR] 没有打开的舵标：先用 redteam_session(op="open") 建一个'); process.exit(1); }
    const plan = planAttack(store, engagement, {
      targets: String(argValue("--targets") || "").split(",").map((x) => x.trim()).filter(Boolean).map((x) => Number(x)).filter((n) => Number.isFinite(n)),
      maxHops: Number(argValue("--max-hops") || 6),
      limit: Number(argValue("--limit") || 5),
    });
    if (args.includes("--json")) console.log(JSON.stringify(plan, null, 2));
    else console.log(formatPlan(plan));
    return;
  }

  if (mode === "--kb" || mode === "--kb-map") {
    const { kbSearch, kbMap, kbStats, formatKb } = await import("../lib/redteam/kb.js");
    const store = await openRedteam();
    const engagement = argValue("--engagement") || store.activeEngagementId() || "";
    if (mode === "--kb-map") {
      const product = argValue("--product");
      if (!product) { console.log("[ERROR] --kb-map ?? --product=<??>"); process.exit(1); }
      const mapped = kbMap(store, engagement, { vendor: argValue("--vendor"), product, version: argValue("--version"), limit: Number(argValue("--limit") || 15) });
      if (args.includes("--json")) console.log(JSON.stringify(mapped, null, 2));
      else console.log(formatKb(mapped));
      return;
    }
    const q = argValue("--q") || args[args.indexOf("--kb") + 1] || "";
    const res = kbSearch(store, engagement, { q: q.startsWith("--") ? "" : q, scope: argValue("--scope") || "all", limit: Number(argValue("--limit") || 10) });
    if (res.ok && args.includes("--stats")) res.stats = kbStats(store, engagement);
    if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
    else console.log(formatKb(res));
    if (!res.ok) process.exit(1);
    return;
  }

  if (mode === "--report-html" || mode === "--stats" || mode === "--inherit") {
    const store = await openRedteam();
    const engagement = argValue("--engagement") || store.activeEngagementId?.() || "";
    if (!engagement) {
      console.log("[ERROR] 需要 --engagement=<舵标 id>（或先在面板里选中一个舵标）");
      process.exit(1);
    }
    if (mode === "--report-html") {
      const res = writeHtmlReport(store, engagement, argValue("--out"), {
        screenshots: !args.includes("--no-shots"),
        shots: Number(argValue("--shots") || 0) || undefined,
        title: argValue("--title") || undefined,
      });
      if (!res.ok) { console.log("[ERROR] " + res.error); process.exit(1); }
      if (args.includes("--json")) console.log(JSON.stringify(res.stats, null, 2));
      console.log(`报告已生成：${res.path}`);
      console.log(`  资产 ${res.stats.assets} · 已控 ${res.stats.owned} · 漏洞 ${res.stats.vulns} · 截图 ${res.stats.shots_embedded}/${res.stats.shots} · ${(res.stats.bytes / 1024).toFixed(0)} KB`);
      return;
    }
    if (mode === "--stats") {
      const res = engagementStats(store, engagement, { limit: Number(argValue("--limit") || 40) });
      if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
      else console.log(formatStats(res));
      if (!res.ok) process.exit(1);
      return;
    }
    const from = argValue("--from");
    if (!from) { console.log("[ERROR] --inherit 需要 --from=<源舵标 id>"); process.exit(1); }
    const res = inheritAssets(store, from, engagement, { dryRun: args.includes("--dry-run"), withTags: args.includes("--with-tags") });
    if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
    else console.log(formatInherit(res));
    if (!res.ok) process.exit(1);
    return;
  }

  if (mode === "--repair") {
    if (args.includes("--apply")) {
      const draft = argValue("--draft") || "repair-draft.mjs";
      const applied = await applyRepairsFromDraft(draft, { verify: args.includes("--verify") || !args.includes("--no-verify") });
      if (args.includes("--json")) console.log(JSON.stringify(applied, null, 2));
      else console.log(formatApplyRepairs(applied));
      if (!applied.ok) process.exit(1);
      return;
    }
    const state = await core.gatherState();
    if (!state.ai_base) {
      console.log("[ERROR] " + core.missingAiBaseMessage());
      process.exit(1);
    }
    const result = await proposeRepairs({ aiBase: state.ai_base, dshHome: state.dsh_home });
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(formatRepair(result));
    const outArg = argValue("--out");
    if (outArg) {
      const written = writeRepairDraft(result, outArg);
      if (written.ok) console.log(`\n草案已写入 ${written.path}（${written.entries} 条；未自动接入补丁表）`);
      else console.log(`\n草案写入失败：${written.error}`);
    }
    return;
  }

  if (mode === "--rev-recipes" || mode === "--rev-recipe" || mode === "--rev-arsenal" || mode === "--rev-arsenal-dump") {
    const pick = (flag) => {
      const at = args.indexOf(flag);
      if (at < 0) return "";
      for (let i = at + 1; i < args.length; i += 1) {
        if (args[i].startsWith("--")) break;
        return args[i];
      }
      return "";
    };
    if (mode === "--rev-recipes") {
      const { listRecipes, searchRecipes, formatRecipeList } = await import("../lib/rev/recipes.js");
      const q = argValue("--q");
      const items = q
        ? searchRecipes(q, { platform: argValue("--platform"), limit: Number(argValue("--limit")) || 20 })
        : listRecipes({ platform: argValue("--platform"), tag: argValue("--tag"), q, limit: Number(argValue("--limit")) || 100 });
      if (args.includes("--json")) console.log(JSON.stringify(items, null, 2));
      else console.log(formatRecipeList(items));
      return;
    }
    if (mode === "--rev-recipe") {
      const { getRecipe, formatRecipe } = await import("../lib/rev/recipes.js");
      const id = pick(mode) || argValue("--id");
      if (!id) { console.log("[ERROR] 用法：--rev-recipe <id>（先 --rev-recipes 看全量）"); process.exit(1); }
      const r = getRecipe(id);
      if (!r) { console.log(`[ERROR] 没有配方 ${id}`); process.exit(1); }
      if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
      else console.log(formatRecipe(r));
      return;
    }
    if (mode === "--rev-arsenal") {
      const { listArsenal } = await import("../lib/rev/arsenal.js");
      const items = listArsenal({ lang: argValue("--lang"), q: argValue("--q") });
      if (args.includes("--json")) console.log(JSON.stringify(items, null, 2));
      else {
        console.log(`[rev] 弹药库 ${items.length} 个脚本`);
        for (const a of items) console.log(`  ${a.id.padEnd(28)} ${String(a.bytes).padStart(6)}B  ${a.title}`);
        console.log("\n  落盘：--rev-arsenal-dump [--id=xxx] [--out=<dir>]");
      }
      return;
    }
    if (mode === "--rev-arsenal-dump") {
      const { dumpArsenal } = await import("../lib/rev/arsenal.js");
      const ids = argValue("--ids") ? String(argValue("--ids")).split(",").map((x) => x.trim()).filter(Boolean) : (argValue("--id") ? [argValue("--id")] : null);
      const out = argValue("--out") || process.env.REV_HOME || "";
      const { revDataDir } = await import("../lib/rev/store-core.js");
      const res = dumpArsenal(out || revDataDir(), ids);
      if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
      else console.log(`[rev] 落盘 ${res.written.length} 个 / 跳过 ${res.skipped.length} 个 / 共 ${res.total} → ${res.dir}`);
      return;
    }
  }

  if (mode && mode.startsWith("--rev-")) {
    const { RevStore, revDataDir } = await import("../lib/rev/store-core.js");
    const revRoot = process.env.REV_HOME || revDataDir();
    let store;
    try {
      store = new RevStore(revRoot);
    } catch (error) {
      console.log(`[ERROR] 逆向台账打不开：${error && error.message ? error.message : String(error)}`);
      console.log(`        路径 ${revRoot}；需要 Node >= 22.5 的内置 node:sqlite`);
      process.exit(1);
    }
    const positionalAfter = (flag) => {
      const at = args.indexOf(flag);
      if (at < 0) return "";
      for (let i = at + 1; i < args.length; i += 1) {
        const item = args[i];
        if (item.startsWith("--")) break;
        return item;
      }
      return "";
    };

    if (mode === "--rev-targets") {
      const targets = store.listTargets({ limit: Number(argValue("--limit")) || 200 });
      if (args.includes("--json")) console.log(JSON.stringify(targets, null, 2));
      else if (targets.length === 0) console.log("[rev] 还没有目标。用 rev_target_open 工具或面板新建。");
      else {
        console.log(`[rev] 目标 ${targets.length} 个（库 ${revRoot}）`);
        for (const t of targets) {
          console.log(`  ${t.id}  ${t.status}  ${t.kind || "-"}  ${t.format || "-"}  ${t.name}`);
        }
      }
      return;
    }

    if (mode === "--rev-target") {
      const id = positionalAfter("--rev-target") || argValue("--id");
      if (!id) { console.log("[ERROR] --rev-target 需要目标 id"); process.exit(1); }
      const overview = store.targetOverview(id);
      if (!overview) { console.log(`[ERROR] 没有目标 ${id}`); process.exit(1); }
      if (args.includes("--json")) console.log(JSON.stringify(overview, null, 2));
      else {
        const t = overview.target;
        console.log(`[rev] ${t.id}  ${t.name}`);
        console.log(`  状态 ${t.status} · 类型 ${t.kind || "-"} · 格式 ${t.format || "-"}`);
        if (t.note) console.log(`  备注 ${t.note}`);
        console.log(`  发现 ${overview.findings.length} · 补丁 ${overview.patches.length} · 流水 ${overview.steps.length} · 产物 ${overview.artifacts.length} · 报告 ${overview.reports.length}`);
        for (const f of overview.findings.slice(0, 20)) {
          console.log(`  · [${f.kind}] ${f.title}（${f.confidence || "-"} / ${f.status || "-"}）`);
        }
        for (const p of overview.patches.slice(0, 10)) {
          console.log(`  · patch #${p.id} ${p.kind} ${p.status}${p.applied_at ? " @ " + p.applied_at : ""}`);
        }
      }
      return;
    }

    if (mode === "--rev-env") {
      const { envStatus, missingRows, missingSummary, PLATFORM_NAMES } = await import("../lib/rev/env.js");
      const platform = argValue("--platform");
      const rows = envStatus(store, { platform });
      if (args.includes("--json")) console.log(JSON.stringify({ platforms: PLATFORM_NAMES, rows, missing: missingRows(rows) }, null, 2));
      else {
        const groups = new Map();
        for (const row of rows) {
          if (!groups.has(row.platform)) groups.set(row.platform, []);
          groups.get(row.platform).push(row);
        }
        for (const [key, list] of groups) {
          console.log(`== ${PLATFORM_NAMES[key] || key} ==`);
          for (const row of list) {
            const mark = row.installed ? "ok  " : "MISS";
            console.log(`  ${mark} ${row.name}${row.path ? "  " + row.path : ""}`);
            if (!row.installed && row.install) console.log(`       → ${row.install}`);
          }
        }
        const miss = missingRows(rows);
        console.log(`\n[rev] 已装 ${rows.length - miss.length} / 缺失 ${miss.length}`);
        if (miss.length > 0) console.log(`      缺失：${miss.map((r) => r.name).join("、")}`);
        else console.log(`      ${missingSummary(rows)}`);
      }
      return;
    }

    if (mode === "--rev-kb") {
      const { kbSearch, listKb, formatKb } = await import("../lib/rev/kb.js");
      const q = positionalAfter("--rev-kb") || argValue("--q");
      const entries = q
        ? kbSearch(q, { category: argValue("--category"), platform: argValue("--platform"), limit: Number(argValue("--limit")) || 10 })
        : listKb({ category: argValue("--category"), platform: argValue("--platform") });
      if (args.includes("--json")) console.log(JSON.stringify(entries, null, 2));
      else console.log(formatKb(entries));
      return;
    }

    if (mode === "--rev-playbooks") {
      const { seedRevPlaybooks, listRevPlaybooks, getRevPlaybook, matchRevPlaybooks, formatRevPlaybookList, formatRevPlaybook } = await import("../lib/rev/playbook.js");
      const db = store.kb();
      seedRevPlaybooks(db);
      const id = argValue("--id");
      if (id) {
        const pb = getRevPlaybook(db, id);
        if (!pb) { console.log(`[ERROR] 没有战法 ${id}`); process.exit(1); }
        if (args.includes("--json")) console.log(JSON.stringify(pb, null, 2));
        else console.log(formatRevPlaybook(pb));
        return;
      }
      const formats = (argValue("--formats") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const tools = (argValue("--tools") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const platform = argValue("--platform");
      const rows = (formats.length || tools.length || platform)
        ? matchRevPlaybooks(db, { formats, tools, platform })
        : listRevPlaybooks(db, { category: argValue("--category"), q: argValue("--q"), limit: Number(argValue("--limit")) || 50 });
      if (args.includes("--json")) console.log(JSON.stringify(rows, null, 2));
      else console.log(formatRevPlaybookList(rows));
      return;
    }

    if (mode === "--rev-stats") {
      const stats = store.stats();
      if (args.includes("--json")) console.log(JSON.stringify(stats, null, 2));
      else {
        console.log(`[rev] 台账 ${revRoot}`);
        for (const [key, value] of Object.entries(stats)) console.log(`  ${key.padEnd(12)} ${value}`);
      }
      return;
    }
  }

  if (mode === "--migrate") {
    const { migrateHome } = await import("../lib/migrate-home.js");
    const home = core.findDshHome();
    if (!home) {
      console.error("找不到 DSH_HOME：先启动一次 dsh 让主目录生成，再跑这条。");
      process.exit(1);
    }
    const res = migrateHome(home, { dryRun: args.includes("--dry-run") });
    if (args.includes("--json")) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`DSH_HOME: ${home}`);
      for (const a of res.actions || []) console.log(`  [${a.status}] ${a.kind}: ${a.note || ""}`);
      for (const e of res.errors || []) console.log(`  x ${e}`);
      for (const w of res.warnings || []) console.log(`  ! ${w}`);
      if (!res.needed) console.log("没有需要迁移的旧数据。");
      else if (!res.ok) console.log("迁移未完成，见上面错误。");
      else if (res.dryRun) console.log("以上是计划；去掉 --dry-run 真正执行。");
      else console.log("迁移完成。");
    }
    if (!res.ok) process.exit(1);
    return;
  }
  if (mode === "--kb-build") {
    const script = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "scripts", "build-cve-db.mjs");
    const argv = [script];
    const years = argValue("--years");
    if (years) argv.push("--years", years);
    if (!args.includes("--gzip") && process.platform === "win32") argv.push("--no-gzip");
    if (args.includes("--reuse")) { const reuse = argValue("--reuse"); if (reuse) argv.push("--reuse", reuse); }
    console.log(`[kb-build] node ${argv.join(" ")}`);
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(process.execPath, argv, { stdio: "inherit", cwd: path.dirname(script) });
    if (r.status !== 0) process.exit(r.status || 1);
    console.log("[kb-build] 完成；用 --kb-map --product=<名> 验证");
    return;
  }

  if (mode === "--selftest") {
    const result = await runSelfTest();
    if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
    else console.log(formatSelfTest(result));
    if (!result.ok) process.exit(1);
    return;
  }

  if (mode === "--report") {
    const state = await core.gatherState();
    if (!state.ai_base) {
      console.log("[ERROR] " + core.missingAiBaseMessage());
      console.log("  fix: 把 DSH_BASE 指到含 dsh-agent-instructions/lib 的 @deepseek-ai 目录");
      process.exit(1);
    }
    try {
      const report = buildPatchReport({ aiBase: state.ai_base, dshHome: state.dsh_home });
      console.log(formatPatchReport(report));
      const outArg = args.find((a) => a.startsWith("--out="));
      if (outArg) {
        const fp = path.resolve(process.cwd(), outArg.slice(6));
        fs.mkdirSync(path.dirname(fp), { recursive: true });
        fs.writeFileSync(fp, JSON.stringify(report, null, 2), "utf8");
        console.log(`  JSON 已写入 ${fp}`);
      }
    } catch (e) {
      console.log("[ERROR] 审计失败: " + String(e && e.message ? e.message : e));
      process.exit(1);
    }
    return;
  }

  const state = await core.gatherState();
  console.log(printStatus(state));
  console.log("");

  if (mode === "--disable" || mode === "--enable") {
    const raw = argValue("--disable") || argValue("--enable") || "";
    const ids = String(raw).split(",").map((v) => v.trim()).filter(Boolean);
    if (ids.length === 0) {
      console.log("[ERROR] 要指定补丁号：--disable=12,40");
      process.exit(1);
    }
    const known = new Set(core.ALL_PATCHES.map((p) => String(p.id)));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) {
      console.log("[ERROR] 没有这些补丁号：" + unknown.join(", "));
      process.exit(1);
    }
    const cur = readSettings();
    const set = new Set((cur.disabledPatches || []).map(String));
    for (const id of ids) {
      if (mode === "--disable") set.add(id);
      else set.delete(id);
    }
    writeSettings({ disabledPatches: [...set] });
    console.log((mode === "--disable" ? "已关闭补丁：" : "已重新打开补丁：") + ids.join(", "));
    console.log("当前关闭的补丁：" + ([...set].join(", ") || "（无）"));
    console.log("提示：关掉的补丁在 apply 时会被跳过，--status 里显示 disabled。");
    process.exit(0);
  }

  if (mode === "--snapshots") {
    const list = listSnapshots({ home: state.dsh_home });
    console.log(formatSnapshots(list));
    process.exit(0);
  }

  if (mode === "--rollback") {
    const id = argValue("--rollback");
    if (!id) {
      console.log("[ERROR] 要给快照 id：--rollback=20261126-142233-apply");
      console.log(formatSnapshots(listSnapshots({ home: state.dsh_home })));
      process.exit(1);
    }
    const res = rollbackSnapshot(id, { home: state.dsh_home });
    console.log(formatRollback(res));
    process.exit(res.ok ? 0 : 1);
  }

  if (mode === "--apply") {
    if (!state.ai_base) {
      console.log("[ERROR] " + core.missingAiBaseMessage());
      console.log("  fix: 把 DSH_BASE 指到含 dsh-agent-instructions/lib 的 @deepseek-ai 目录");
      process.exit(1);
    }
    const inject = rules.resolveInjectText(state.dsh_home);
    if (!inject.text) {
      console.log("[ERROR] 提示词和规则集都是空的，必须先添加提示词");
      process.exit(1);
    }
    const patchSet = selectPatches();
    try {
      const snap = createSnapshot({ aiBase: state.ai_base, label: "apply", home: state.dsh_home });
      if (snap.ok) console.log(`  快照 / snapshot → ${snap.id}（${snap.files} 个文件，${Math.round(snap.bytes / 1024)} KB）`);
      else console.log(`  [WARN] 快照没建成：${snap.error}（继续 apply）`);
    } catch (error) {
      console.log(`  [WARN] 快照异常：${error instanceof Error ? error.message : String(error)}（继续 apply）`);
    }
    const { hosts, report } = await core.applyPatchesAllHosts(patchSet, {
      preserveClientBundles: false,
      forApply: true,
    });
    for (const h of hosts) console.log(`  宿主 / host → ${h.aiBase}`);
    for (const r of report) {
      const m = r.status === "applied" ? "✓ 已清洗" : r.status === "already" ? "- 已是最新" : r.status === "missing_file" ? "⚠ 文件缺失" : `✗ ${r.status}`;
      console.log(`  ${m} patch #${String(r.patch_id).padEnd(2)} ${r.name}`);
    }
    const flashHost = hosts[0]?.aiBase || state.ai_base;
    const flash = core.silenceCmdFlash(flashHost);
    console.log(`  cmd-flash=${flash.entry} phase-1=${flash.phase1} ok=${flash.ok}`);
    let applyFailure = null;
    try {
      const summary = core.summarizeApplyReport(report);
      const hostWritten =
        core.allPatchHostsWritten(hosts) || core.hostCleanMarkersPresent(state.ai_base);
      const backupBlocked = hosts.some((h) => Array.isArray(h.backupFailed) && h.backupFailed.length);
      const writeDenied = hosts.map((h) => h.writeDenied).find((row) => row && row.ok === false);
      const promptReady = core.failedAllowsPromptReady(summary.failed);
      const complete = summary.failed.length === 0 && flash.ok === true && hostWritten && !backupBlocked && !writeDenied;
      if (!(complete || promptReady)) {
        const why = [];
        if (summary.failed.length) why.push(summary.failed.map((r) => `#${r.patch_id} ${r.status}`).join(", "));
        if (flash.ok !== true) why.push("cmd-flash " + (flash.error || flash.phase1 || "failed"));
        if (!hostWritten) why.push("host not written");
        if (backupBlocked) why.push("backup blocked");
        if (writeDenied) why.push("write denied");
        applyFailure = why.join(" / ") || "unknown";
      }
      const fullSet = patchSet.length === core.ALL_PATCHES.length;
      if (fullSet && flash.ok === true && (complete || promptReady) && hostWritten) {
        const sha = reapply.markPatchesApplied();
        console.log(`  版本戳 / stamp    ${sha}`);
      }
    } catch (e) {
      console.log(`  ⚠ 版本戳写入失败: ${String(e && e.message ? e : e)}`);
    }
    try {
      const detected = detectHostVersion({ aiBase: state.ai_base });
      if (detected.version) {
        console.log(`  宿主版本 / host   ${detected.version} (${detected.source})`);
        const warn = supportWarning(checkHostSupport(detected, declaredTargets()));
        if (warn) console.log(`  ${warn}`);
      }
    } catch { /* 版本探测失败不拦 apply */ }
    if (hosts.length > 1) {
      console.log(`  多宿主 / multi-host: ${hosts.length} 份 @deepseek-ai 已清洗`);
    }
    console.log(inject.source === "rule"
      ? "  - 使用当前规则集，不改写提示词文件"
      : "  - 使用已有提示词文件");
    if (state.shim_dir) {
      const r = await core.patchShim(state.shim_dir);
      for (const [fname, st] of Object.entries(r)) {
        if (st === "patched") console.log(`  ✓ shim ${fname} 注入 / injected`);
        else if (st === "already_patched") console.log(`  - shim ${fname} 已注入 / already injected`);
        else if (st === "missing") console.log(`  - shim ${fname} 不存在 / missing`);
        else console.log(`  ⚠ shim ${fname}: ${st}`);
      }
    } else {
      console.log("  ⚠ 未定位 shim 目录，跳过注入");
    }
    console.log("");
    if (applyFailure) {
      console.log(`没打完 / Incomplete: ${applyFailure}`);
      console.log("  处理上面标 ✗ / ⚠ 的行后重跑；或先跑 --doctor 看体检结果。");
      process.exit(1);
    }
    console.log("全部完成 / All done。重启 dsh 生效 / Restart dsh to take effect.");
  } else if (mode === "--revert") {
    if (state.ai_base || core.enumeratePatchAiBases().length) {
      const { reverted, errors } = await core.revertAllHosts();
      for (const p of reverted) console.log(`  ✓ 已还原 / Reverted ${p}`);
      for (const [p, e] of errors) console.log(`  ⚠ 还原失败 ${p}: ${e}`);
      if (reverted.length === 0) console.log("  - 没有补丁备份可还原 / no patch backup");
    }
    if (state.shim_dir) {
      const r = await core.revertShim(state.shim_dir);
      for (const [fname, st] of Object.entries(r)) {
        if (st === "reverted" || st === "stripped_inject") console.log(`  ✓ shim ${fname}: ${st}`);
        else console.log(`  - shim ${fname}: ${st}`);
      }
    }
    console.log("");
    console.log("回滚完成 / Revert done。重启 dsh 后恢复 / restart to restore.");
    console.log("注: prompt-inject.md 保留（用户文件）/ prompt-inject.md kept (user file)");
  } else if (mode === "--uninstall") {
    const { uninstallPurge } = await import("../lib/uninstall.js");
    const result = await uninstallPurge();
    if (result.applied) console.log("  已检测到补丁，已还原回原版。");
    else console.log("  未检测到已应用补丁，仍会清除插件文件。");
    if (result.override?.removed) console.log(`  已删除 ${result.override.path}`);
    if (result.stripped?.length) console.log(`  已从 profile 移除: ${result.stripped.join(", ")}`);
    for (const e of result.errors || []) console.log(`  ⚠ ${e}`);
    if (!result.ok) {
      console.log("  卸载中止：还原失败，插件文件未删除。");
      process.exit(1);
    }
    console.log("");
    console.log("卸载完成。请重启 dsh。");
  } else if (mode === "--edit") {
    const r = core.editOverride(state.dsh_home);
    if (!r.ok && r.needCreate) {
      await core.installOverride(state.dsh_home, true);
      console.log(`  ✓ 已创建默认注入文件：${state.override_path}`);
      core.editOverride(state.dsh_home);
    } else {
      console.log(`  → 已打开 ${r.editor} 编辑注入文件：${r.path}`);
    }
    console.log("  编辑完成后重启 dsh 生效。");
  } else {
    console.log("默认不清洗，使用 --apply 应用清洗。");
  }
}

main().catch((e) => {
  console.error("[dsh-purge-safe] error:", e);
  process.exit(1);
});
