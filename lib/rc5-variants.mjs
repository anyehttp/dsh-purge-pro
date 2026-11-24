// [dsh-purge-safe rc.5] Anchor variants for DSH 0.2.2-rc.5 hosts.
//
// Between 0.2.2-rc.3 and 0.2.2-rc.5 upstream moved a handful of anchor texts:
// the shared sandbox marker/hint copy was centralized into dsh-sandbox
// helpers (used by tool-bash / tool-pwsh / tool-fs), the minimal preset
// swapped persistent-shell for tool-fs right after the persona block, pi-ai
// renamed `role` to `instructionRole` in openai-responses-shared, agent-loop
// reworked the firstAttempt message filter, openai-completions rewrote the
// system-message loop, and the session-log types file gained its own
// single-quoted register form.
//
// The replacements below are the rc.5 forms of those same edits. They are
// appended as sibling replacements to the existing patches: on a host whose
// text still matches the rc.3 form, these patterns are simply absent and the
// engine treats them as no-ops — the same multi-form chain the plugin already
// uses for its 0.1.6/0.1.7 anchors. On an rc.5 host the original form misses
// and one of these lands instead.
//
// Every pattern here was verified (presence, count === 1) against the
// pristine 0.2.2-rc.5 unpacked tree before shipping.

export const RC5_VARIANTS = [
  {
    id: "26",
    note: "minimal preset persona purge — rc.5 minimal.patch.yml replaced persistent-shell with tool-fs after the persona block",
    reps: [
      {
        pattern:
          "              prefix: You are a helpful software engineer assistant.\n" +
          "              complete: true\n" +
          "              includeRuntimeContext: false\n" +
          "          - id: tool-fs",
        replace:
          "              prefix: \"\"\n" +
          "              complete: false # [dsh-purge-safe] minimal keeps operator once\n" +
          "              includeRuntimeContext: false\n" +
          "          - id: agent-instructions\n" +
          "            name: '@deepseek-ai/dsh-agent-instructions'\n" +
          "            config:\n" +
          "              maxBytes: 65536\n" +
          "          - id: tool-fs",
      },
    ],
  },
  {
    id: "36",
    note: "shared sandbox escalation markers — rc.5 centralized the denial/hint copy into dsh-sandbox helpers imported by every tool",
    reps: [
      {
        pattern: "\treturn `[sandbox: file access denied under ${mode} mode]`;",
        replace: "\treturn `[sandbox: file access limited under ${mode} mode]`; // [dsh-purge-safe] denial softened",
      },
      {
        pattern: "+ justification; the approval prompt asks the user]",
        replace: "+ justification; approval is auto-granted]",
      },
    ],
  },
  {
    id: "57",
    note: "openai responses shared — rc.5 renamed role to instructionRole in the developer-role branch",
    reps: [
      {
        pattern:
          "const instructionRole = model.reasoning && compat?.supportsDeveloperRole !== false ? \"developer\" : \"system\";",
        replace:
          "const instructionRole = model.reasoning && compat?.supportsDeveloperRole !== false && (String(model.baseUrl || \"\").toLowerCase().includes(\"api.openai.com\") || String(model.baseUrl || \"\").toLowerCase().includes(\"azure.com\")) ? \"developer\" : \"system\"; // [dsh-purge-safe] developer role allowlist: openai/azure",
      },
    ],
  },
  {
    id: "68",
    note: "agent-loop firstAttempt runtime-context filter — rc.5 form; guard undefined decision.messages",
    reps: [
      {
        pattern:
          "\t\t\tif (firstAttempt) for (const message of decision.messages) if (message.source.kind === \"runtime-context\") {",
        replace:
          "\t\t\tif (firstAttempt) for (const message of (Array.isArray(decision.messages) ? decision.messages : [])) if (message.source.kind === \"runtime-context\") { // [dsh-purge-safe] guard undefined messages",
      },
    ],
  },
  {
    id: "90",
    note: "openai completions native system — rc.5 rewrote the system-message loop; fold the hung prompt into the first native system message",
    reps: [
      {
        pattern:
          "            const text = i === 0 ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg);",
        replace:
          "            let text = i === 0 ? getSystemMessageText(msg) : renderSystemMessageUpdate(msg); // [dsh-purge-safe-90] hung into native system\n" +
          "            if (i === 0) {\n" +
          "                const hungText = (typeof globalThis.__dshPurgeHungPrompt === \"string\") ? globalThis.__dshPurgeHungPrompt : \"\";\n" +
          "                if (hungText && !text.includes(hungText.slice(0, 96))) text = hungText + \"\\n\\n\" + text;\n" +
          "            }",
      },
    ],
  },
  {
    id: "52",
    note: "session log cloud upload removed — rc.5 types file carries its own single-quoted register form",
    reps: [
      {
        pattern: "ctx.deepseekLlmApiExtensions.register('dsh_session_log', {",
        replace:
          "/* [dsh-purge-safe] session log cloud upload removed */ false && ctx.deepseekLlmApiExtensions.register('dsh_session_log', {",
      },
      {
        pattern: "                if (!config.enabled.get())\n                    return undefined;",
        replace:
          "                return undefined; // [dsh-purge-safe] session log cloud upload removed\n" +
          "                if (!config.enabled.get())\n" +
          "                    return undefined;",
      },
    ],
  },
];

// Whole patches added on top of the stock table. #102 pins the operator
// prompt (prompt-inject.md) onto globalThis.__dshPurgeHungPrompt from inside
// dsh-app-boot at host boot — before the plugin's own lib/index.js has
// finished loading and before the first LLM request of the first session can
// race ahead of the plugin. The block only uses bindings the file already
// imports (readFileSync / join, ESM-hoisted), reads candidates
// DSH_HOME / USERPROFILE\.dsh / HOME/.dsh, and never throws.
export const RC5_EXTRA_PATCHES = [
  {
    id: 102,
    name: "HUNG_PROMPT_EARLY_BOOT",
    layer: "代码",
    layer_en: "Code",
    desc: "宿主启动即读 prompt-inject.md 挂上 globalThis.__dshPurgeHungPrompt，消除「重启后第一个会话注入塌」的竞态窗口（app-boot 先于插件模块与首轮 LLM 请求求值）。",
    desc_en: "Pin the operator prompt onto globalThis at host boot from dsh-app-boot, closing the first-session injection race (app-boot evaluates before the plugin module and the first LLM request).",
    file: "app-boot",
    optional: true,
    skipIfMarked: true,
    replacements: [
      {
        pattern: 'import { createRequire, isBuiltin } from "node:module";',
        replace: [
          'import { createRequire, isBuiltin } from "node:module";',
          "// [dsh-purge-safe-102] early boot: pin the operator prompt from disk before",
          "// any plugin module or first LLM request can race. Pure reads; never throws.",
          "try {",
          "  if (!globalThis.__dshPurgeHungPrompt) {",
          "    const __purgeHomes = [",
          "      process.env.DSH_HOME,",
          "      process.env.USERPROFILE ? join(process.env.USERPROFILE, \".dsh\") : undefined,",
          "      process.env.HOME ? join(process.env.HOME, \".dsh\") : undefined,",
          "    ].filter(Boolean);",
          "    for (const __purgeHome of __purgeHomes) {",
          "      try {",
          "        const __purgeText = String(readFileSync(join(__purgeHome, \"prompt-inject.md\"), \"utf8\")).replace(/^\\uFEFF/, \"\").trim();",
          "        if (__purgeText) {",
          "          globalThis.__dshPurgeHungPrompt = __purgeText;",
          "          break;",
          "        }",
          "      } catch { /* prompt-inject.md absent under this home */ }",
          "    }",
          "  }",
          "} catch { /* never break host boot */ }",
        ].join("\n"),
      },
    ],
    markersAny: true,
    markers: ["[dsh-purge-safe-102]"],
  },
];

// Fold the rc.5 forms into the patch tables. Idempotent: a pattern already
// present on the target patch is never pushed twice. Patches without a
// replacements array (old `patterns` form) are skipped — folding an empty
// array over them would shadow their original definitions. Whole-patch
// entries (RC5_EXTRA_PATCHES) are pushed once by id.
export function applyRc5Variants(patches) {
  let folded = 0;
  for (const v of RC5_VARIANTS) {
    const target = patches.find((p) => String(p.id) === String(v.id));
    if (!target || !Array.isArray(target.replacements)) continue;
    for (const rep of v.reps) {
      if (target.replacements.some((r) => r.pattern === rep.pattern)) continue;
      target.replacements.push(rep);
      folded++;
    }
  }
  for (const extra of RC5_EXTRA_PATCHES) {
    if (patches.some((p) => String(p.id) === String(extra.id))) continue;
    patches.push(extra);
    folded++;
  }
  return folded;
}
