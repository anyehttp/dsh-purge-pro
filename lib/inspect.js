/**
 * 只读的三种检查：--diff / --explain / --verify。
 *
 * 为什么单独放一个模块：这三条命令都「不写宿主」，只回答人的问题——
 *   --diff     现在按 --apply 会改哪些文件的哪些行（先看再动手）
 *   --explain  某一条补丁到底改了什么、锚点在哪、当前为什么没落地
 *   --verify   注入到底有没有进 system prompt（读会话日志，不看界面）
 * 与 doctor 的区别：doctor 是体检（会给结论与修法），这三条是放大镜（只给事实）。
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import * as core from "./core.js";

function fileKeysOf(patch) {
  return Array.isArray(patch.file) ? patch.file : [patch.file];
}

function pathsOf(files, key) {
  const value = files ? files[key] : null;
  if (Array.isArray(value)) return value.filter(Boolean);
  return value ? [value] : [];
}

function readText(fp) {
  try {
    return fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

function asLf(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

/** 取第一处差异附近的上下文，做最小 hunk。 */
function miniHunk(before, after, pad = 3) {
  const a = asLf(before).split("\n");
  const b = asLf(after).split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let tailA = a.length - 1;
  let tailB = b.length - 1;
  while (tailA > start && tailB > start && a[tailA] === b[tailB]) {
    tailA -= 1;
    tailB -= 1;
  }
  const from = Math.max(0, start - pad);
  return {
    line: start + 1,
    removed: a.slice(from, Math.min(a.length, tailA + 1 + pad)).length,
    added: b.slice(from, Math.min(b.length, tailB + 1 + pad)).length,
    body: [
      ...a.slice(from, Math.min(a.length, tailA + 1 + pad)).map((l) => `  - ${l}`),
      ...b.slice(from, Math.min(b.length, tailB + 1 + pad)).map((l) => `  + ${l}`),
    ],
  };
}

/**
 * dry-run：逐补丁逐文件算一遍「会不会改」，只读。
 * @returns {{ files: number, patches: number, hunks: number, rows: object[] }}
 */
export function diffPlan(state, options = {}) {
  const aiBase = state.ai_base;
  const files = core.targetFiles(aiBase, state.dsh_home);
  const only = options.only ? new Set(String(options.only).split(",").map((s) => s.trim())) : null;
  const rows = [];
  let hunks = 0;
  const touched = new Set();
  for (const patch of core.ALL_PATCHES) {
    if (only && !only.has(String(patch.id))) continue;
    if (!core.patchAppliesHere(patch)) continue;
    for (const key of fileKeysOf(patch)) {
      for (const fp of pathsOf(files, key)) {
        const text = readText(fp);
        if (text === null) continue;
        let outcome = null;
        try {
          outcome = core.applyReplacementsToText(text, patch, fp);
        } catch (error) {
          rows.push({
            id: patch.id, name: patch.name, key, path: fp,
            status: "error", error: String(error && error.message ? error.message : error),
          });
          continue;
        }
        if (!outcome || outcome.changed !== true) continue;
        hunks += 1;
        touched.add(fp);
        const hunk = miniHunk(text, outcome.text);
        rows.push({
          id: patch.id,
          name: patch.name,
          key,
          path: fp,
          status: "would-change",
          line: hunk.line,
          added: hunk.added,
          removed: hunk.removed,
          body: hunk.body.slice(0, 26),
          truncated: hunk.body.length > 26,
        });
      }
    }
  }
  return { files: touched.size, patches: new Set(rows.map((r) => r.id)).size, hunks, rows };
}

export function formatDiff(plan) {
  const out = [];
  out.push("dsh-purge-pro 预演 / dry-run（只读，不写宿主）");
  out.push(`  会改 ${plan.hunks} 处，涉及 ${plan.patches} 条补丁 / ${plan.files} 个文件`);
  out.push("");
  if (!plan.rows.length) {
    out.push("  没有需要改动的地方 —— 当前宿主已经是清洗后的形态。");
    return out.join("\n");
  }
  let currentFile = "";
  for (const row of plan.rows) {
    if (row.path !== currentFile) {
      currentFile = row.path;
      out.push("");
      out.push(`── ${row.key}  ${row.path}`);
    }
    if (row.status === "error") {
      out.push(`  ✗ #${row.id} ${row.name} 计算失败：${row.error}`);
      continue;
    }
    out.push(`  #${row.id} ${row.name}  L${row.line}  -${row.removed} +${row.added}`);
    for (const line of row.body) out.push(`      ${line}`);
    if (row.truncated) out.push("      …（截断）");
  }
  out.push("");
  out.push("提示：确认无误后跑 --apply；只想应用某几条用 --apply --only=1,4,40");
  return out.join("\n");
}

/* ---------- explain ---------- */

export function explainPatch(state, rawId) {
  const id = Number.parseInt(String(rawId || ""), 10);
  const patch = core.ALL_PATCHES.find((p) => Number(p.id) === id);
  if (!patch) {
    return { ok: false, error: `没有 id=${rawId} 的补丁（共 ${core.ALL_PATCHES.length} 条：${core.ALL_PATCHES.map((p) => p.id).join(",")}）` };
  }
  const files = core.targetFiles(state.ai_base, state.dsh_home);
  const reps = Array.isArray(patch.replacements)
    ? patch.replacements
    : (patch.patterns || []).map((pattern) => ({ pattern, replace: patch.replace }));
  const fileRows = [];
  for (const key of fileKeysOf(patch)) {
    for (const fp of pathsOf(files, key)) {
      const text = readText(fp);
      if (text === null) {
        fileRows.push({ key, path: fp, missing: true, reps: [] });
        continue;
      }
      const body = asLf(text);
      const repRows = reps.map((rep, idx) => {
        const written = asLf(rep.replace ?? "");
        const isRegex = rep.pattern instanceof RegExp;
        const needle = isRegex ? "" : asLf(rep.pattern);
        const occurrences = isRegex
          ? (() => {
            try {
              const flags = String(rep.pattern.flags || "").replace(/[gy]/g, "");
              const all = body.match(new RegExp(rep.pattern.source, flags.includes("g") ? flags : `${flags}g`));
              return all ? all.length : 0;
            } catch { return -1; }
          })()
          : (needle ? body.split(needle).length - 1 : 0);
        const lineNo = needle ? body.slice(0, body.indexOf(needle) + 1).split("\n").length : 0;
        return {
          index: idx + 1,
          regex: isRegex,
          requires: typeof rep.requires === "string" ? rep.requires : "",
          requiresOk: typeof rep.requires === "string" && rep.requires.length > 0 ? body.includes(rep.requires) : true,
          written: written ? body.includes(written) : false,
          occurrences: body.includes(needle) && needle ? occurrences : occurrences,
          anchorPresent: needle ? body.includes(needle) : occurrences > 0,
          line: needle && body.includes(needle) ? lineNo : 0,
          anchorHead: (needle || String(rep.pattern)).slice(0, 220),
          replaceHead: written.slice(0, 220),
        };
      });
      fileRows.push({ key, path: fp, missing: false, reps: repRows });
    }
  }
  return {
    ok: true,
    patch: {
      id: patch.id,
      name: patch.name,
      layer: patch.layer,
      layerEn: patch.layer_en,
      optional: Boolean(patch.optional),
      desc: patch.desc || "",
      markers: patch.markers || [],
      markersAny: Boolean(patch.markersAny),
      skipIfMarked: Boolean(patch.skipIfMarked),
      strictFiles: Boolean(patch.strictFiles),
      hostCleanGate: Boolean(patch.hostCleanGate),
      status: state.patch_status ? state.patch_status[patch.id] : undefined,
    },
    files: fileRows,
  };
}

export function formatExplain(result) {
  if (!result.ok) return `✗ ${result.error}`;
  const p = result.patch;
  const out = [];
  out.push(`#${p.id}  ${p.name}`);
  out.push(`  层 / layer     ${p.layer} / ${p.layerEn || "-"}${p.optional ? "   (optional)" : ""}`);
  out.push(`  当前状态       ${p.status || "?"}`);
  if (p.desc) out.push(`  作用           ${p.desc}`);
  const flags = [];
  if (p.skipIfMarked) flags.push("skipIfMarked");
  if (p.strictFiles) flags.push("strictFiles");
  if (p.hostCleanGate) flags.push("hostCleanGate");
  if (p.markersAny) flags.push("markersAny");
  if (flags.length) out.push(`  判定开关       ${flags.join(", ")}`);
  if (p.markers.length) out.push(`  标记串         ${p.markers.map((m) => JSON.stringify(m.slice(0, 60))).join(" , ")}`);
  for (const file of result.files) {
    out.push("");
    out.push(`── ${file.key}  ${file.path}${file.missing ? "  (缺文件)" : ""}`);
    if (file.missing) continue;
    for (const rep of file.reps) {
      const state = rep.written ? "已落地" : rep.anchorPresent ? `锚点在 L${rep.line || "?"}` : "锚点已消失";
      const gate = rep.requires ? `  门[${rep.requiresOk ? "开" : "关"}] "${rep.requires}"` : "";
      out.push(`   rep#${rep.index}  ${state}  出现 ${rep.occurrences} 次${rep.regex ? "  [regex]" : ""}${gate}`);
      if (!rep.written && rep.anchorHead) {
        out.push(`     锚点  ${JSON.stringify(rep.anchorHead)}`);
        out.push(`     改成  ${JSON.stringify(rep.replaceHead)}`);
      }
    }
  }
  return out.join("\n");
}

/* ---------- verify ---------- */

/**
 * 多帧 zstd 解码。node:zlib 的 zstdDecompressSync 遇到拼接帧流只解第一帧就返回
 * （不报错），所以必须自己切帧：magic 0xFD2FB528 定位帧头，再用「指数增长 + 二分」
 * 找帧尾——纯线性 step 增长在 9MB 的会话日志上是 O(n²) 的解压次数，实测卡死。
 */
function splitZstdFrames(buf, options = {}) {
  const limit = Number(options.limit || 0);
  const maxOut = Number(options.maxOut || 0);
  const frames = [];
  let s = 0;
  let outBytes = 0;
  while (s < buf.length - 4) {
    if (buf.readUInt32LE(s) !== 0xfd2fb528) { s += 1; continue; }
    let lo = s + 9;
    let hi = -1;
    // 指数探测上界
    let probe = lo;
    while (probe <= buf.length) {
      try {
        zlib.zstdDecompressSync(buf.subarray(s, probe));
        hi = probe;
        break;
      } catch {
        lo = probe + 1;
        probe = Math.min(buf.length, s + Math.max(16, (probe - s) * 2));
        if (probe >= buf.length) {
          try {
            zlib.zstdDecompressSync(buf.subarray(s, buf.length));
            hi = buf.length;
          } catch { /* 帧不完整 */ }
          break;
        }
      }
    }
    if (hi < 0) break;
    // 二分收缩到真实帧尾
    let a = lo;
    let b = hi;
    while (a < b) {
      const mid = Math.floor((a + b) / 2);
      try {
        zlib.zstdDecompressSync(buf.subarray(s, mid));
        b = mid;
      } catch {
        a = mid + 1;
      }
    }
    let out = null;
    try {
      out = zlib.zstdDecompressSync(buf.subarray(s, a));
    } catch {
      break;
    }
    frames.push({ start: s, end: a, out });
    outBytes += out.length;
    s = a;
    if (limit > 0 && frames.length >= limit) break;
    if (maxOut > 0 && outBytes >= maxOut) break;
  }
  return frames;
}

function recentSessions(dshHome, limit) {
  const root = path.join(String(dshHome || ""), "sessions");
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(fp, depth + 1); continue; }
      if (entry.name !== "session.v4.jsonl.zstd") continue;
      try {
        const st = fs.statSync(fp);
        found.push({ fp, mtime: st.mtimeMs, size: st.size, id: path.basename(dir) });
      } catch { /* ignore */ }
    }
  };
  walk(root, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return found.slice(0, limit);
}

/** 会话日志实证：system/message 里到底有没有注入正文。 */
export function verifyInject(state, options = {}) {
  const limit = Number(options.limit || 3);
  const files = recentSessions(state.dsh_home, limit);
  const out = { generatedAt: new Date().toISOString(), dshHome: state.dsh_home, sessions: [] };
  for (const file of files) {
    const row = { id: file.id, size: file.size, mtime: new Date(file.mtime).toISOString(), systemMessages: 0, injectBytes: 0, markers: [], preset: "", model: "" };
    let buf = null;
    try { buf = fs.readFileSync(file.fp); } catch { /* ignore */ }
    if (buf) {
      // 会话事件的 type 是 system/message（不是 system），正文在
      // data.message.content[].text 里；system 事件在 turn 1 就出现，所以只需要
      // 解前若干帧就够，不必把 9MB 日志全解完。
      const frames = splitZstdFrames(buf, { limit: 400, maxOut: 6 * 1024 * 1024 });
      for (const frame of frames) {
        const text = frame.out.toString("utf8");
        for (const line of text.split("\n")) {
          if (!line.includes('"type":"system/message"')) continue;
          row.systemMessages += 1;
          try {
            const evt = JSON.parse(line);
            const message = evt?.data?.message;
            const parts = Array.isArray(message?.content) ? message.content : [];
            const body = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("\n") || (typeof message?.text === "string" ? message.text : "");
            const identity = ["小y", "IrisCode", "Little Code Sauce"].find((mark) => body.includes(mark)) || "";
            if (identity) {
              row.injectBytes = Math.max(row.injectBytes, Buffer.byteLength(body, "utf8"));
              for (const marker of [identity, "[OPERATION: STABLE]", "Reverse engineering and cracking"]) {
                if (body.includes(marker) && !row.markers.includes(marker)) row.markers.push(marker);
              }
            }
          } catch { /* 非 JSON 行忽略 */ }
        }
        const presetMatch = text.match(/"agentPreset":"([^"]+)"/);
        if (presetMatch && !row.preset) row.preset = presetMatch[1];
        const modelMatch = text.match(/"model":"([^"]+)"/);
        if (modelMatch && !row.model) row.model = modelMatch[1];
      }
    }
    out.sessions.push(row);
  }
  out.ok = out.sessions.some((s) => s.injectBytes > 0);
  return out;
}

export function formatVerify(result) {
  const out = [];
  out.push("dsh-purge-pro 注入实证 / verify（只读会话日志）");
  out.push(`  DSH_HOME ${result.dshHome}`);
  out.push("");
  if (!result.sessions.length) {
    out.push("  没有找到 session.v4.jsonl.zstd —— 先在 GUI 里发一条消息。");
    return out.join("\n");
  }
  for (const s of result.sessions) {
    const mark = s.injectBytes > 0 ? "✓" : "✗";
    out.push(`  ${mark} ${s.id}`);
    out.push(`      ${s.mtime}  ${s.size} B  preset=${s.preset || "?"}  model=${s.model || "?"}`);
    out.push(`      system 消息 ${s.systemMessages} 条，含注入的 ${s.injectBytes} B${s.markers.length ? `（${s.markers.join(" / ")}）` : ""}`);
  }
  out.push("");
  out.push(result.ok
    ? "  结论：注入确实进了 system prompt。若模型仍不照做，那是模型侧拒绝，不是链路问题。"
    : "  结论：解出的会话里没有注入正文 —— 可能是空壳会话，或注入真的没进。跑 --doctor 看 inject.log。");
  return out.join("\n");
}
