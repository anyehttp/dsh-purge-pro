
export const DEEPSEEK_NATIVE_PATCH = {
  id: 124,
  name: "DEEPSEEK_NATIVE_HUNG_PROMPT",
  layer: "代码",
  layer_en: "Code",
  desc: "让 dsh-llm-deepseek 原生 adapter 也读注入正文（provider 无关）",
  desc_en: "Make the native dsh-llm-deepseek adapter honour the injected prompt too",
  file: ["llm-deepseek"],
  optional: true,
  skipIfMarked: true,
  markersAny: true,
  markers: ["[dsh-purge-safe-103]"],
  replacements: [
    {
      pattern:
        '\tconst system = [options.system, historySystem].filter(Boolean).join("\\n\\n");',
      replace: [
        "\t// [dsh-purge-safe-103] 原生 adapter 也认注入正文：与 #90/#91 同一份全局变量。",
        '\tconst __purgeHung = (typeof globalThis.__dshPurgeHungPrompt === "string") ? globalThis.__dshPurgeHungPrompt : "";',
        "\tconst __purgeSystem = (() => {",
        "\t\tif (!__purgeHung) return options.system;",
        "\t\tconst __purgeProbe = __purgeHung.slice(0, 96);",
        '\t\tconst __purgeBase = typeof options.system === "string" ? options.system : "";',
        "\t\tif (__purgeBase.includes(__purgeProbe)) return __purgeBase;",
        '\t\treturn __purgeBase ? (__purgeHung + "\\n\\n" + __purgeBase) : __purgeHung;',
        "\t})();",
        '\tconst system = [__purgeSystem, historySystem].filter(Boolean).join("\\n\\n");',
      ].join("\n"),
    },
  ],
};
