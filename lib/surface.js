import path from "node:path";

export const SURFACES = Object.freeze(["web", "desktop", "gui", "tui"]);

function norm(value) {
  return String(value || "").trim().toLowerCase();
}

function slash(value) {
  return String(value || "").replace(/\\/g, "/").toLowerCase();
}

function exeName(execPath) {
  return path.basename(String(execPath || "")).toLowerCase();
}

export function pathLooksDesktop(p) {
  const n = slash(p);
  if (!n) return false;
  const harnessDir =
    n.includes("/deepseek harness/") ||
    n.includes("/deepseek-harness/") ||
    n.includes("/deepseekharness") ||
    /\/deepseek[\s._-]*harness/.test(n);
  return (
    n.includes("/dsh desktop/") ||
    n.includes("/dsh desktop.app/") ||
    n.includes("dsh-desktop") ||
    n.includes("dsh-plugin-desktop") ||
    n.includes("/deepseek harness.app/") ||
    (harnessDir && (n.includes("/resources/") || n.includes("/contents/resources/") || n.endsWith("/resources"))) ||
    /\/dsh desktop\.exe$/i.test(n) ||
    /\/deepseek[\s._-]*harness\.exe$/i.test(n) ||
    n.endsWith("/host-process-entry.js") ||
    n.endsWith("/desktop-cli.js")
  );
}

function isOfficialHarnessExeName(name) {
  return (
    name === "dsh desktop.exe" ||
    name === "dsh desktop" ||
    name === "deepseek harness.exe" ||
    name === "deepseek-harness.exe" ||
    name === "deepseek harness" ||
    name === "deepseek-harness" ||
    /^deepseek[\s._-]*harness(\.exe)?$/.test(name)
  );
}

function isElectronRunAsNode(env) {
  const v = norm(env.ELECTRON_RUN_AS_NODE);
  return v !== "" && v !== "0" && v !== "false";
}

function isElectronGuiProcess(input = {}) {
  const env = input.env ?? process.env;
  if (isElectronRunAsNode(env)) return false;
  const versions = input.versions ?? process.versions;
  if (versions && versions.electron) return true;
  const execPath = input.execPath ?? process.execPath;
  return isOfficialHarnessExeName(exeName(execPath));
}

function argvList(argv) {
  return Array.isArray(argv) ? argv : [];
}

const VALUE_OPTIONS = new Set([
  "--profile",
  "--port",
  "--host",
  "--prefix",
  "--shim",
  "--cwd",
  "--config",
  "--home",
  "--data-dir",
]);

export function argvHasBareCommand(argv, name) {
  const want = String(name || "").toLowerCase();
  if (!want) return false;
  let skipNext = false;
  for (const raw of argvList(argv)) {
    const a = String(raw || "").trim();
    if (skipNext) { skipNext = false; continue; }
    if (!a) continue;
    if (a.startsWith("-")) {
      // 只有已知的「值选项」才消费下一个参数；--no-open 这类开关不能吞掉后面的子命令。
      const opt = a.split("=")[0].toLowerCase();
      skipNext = !a.includes("=") && VALUE_OPTIONS.has(opt);
      continue;
    }
    if (/[\\/]/.test(a) || /\.(js|mjs|cjs|exe|cmd|bat|asar)$/i.test(a)) continue;
    if (a.toLowerCase() === want) return true;
  }
  return false;
}

function profileFromArgv(argv) {
  const list = argvList(argv);
  for (let i = 0; i < list.length; i += 1) {
    const a = String(list[i] || "").trim();
    const low = a.toLowerCase();
    if (low === "--profile" && list[i + 1]) return norm(list[i + 1]);
    if (low.startsWith("--profile=")) return norm(a.slice("--profile=".length));
  }
  return "";
}

function profileName(env, argv) {
  return norm(env.DSH_PROFILE) || profileFromArgv(argv);
}

export function argvLooksDesktopHost(argv) {
  const list = argvList(argv);
  if (argvHasBareCommand(list, "web")) return false;
  return list.some((arg) => {
    const n = slash(arg);
    return (
      n.endsWith("/host-process-entry.js") ||
      n.endsWith("/desktop-cli.js") ||
      n.includes("/dsh-desktop-host/") ||
      n.includes("/dsh-plugin-desktop/") ||
      ((n.includes("/resources/app.asar/") || n.includes("/resources/app/")) &&
        (n.endsWith("/bin.js") || n.endsWith("/lib/bin.js")))
    );
  });
}

export function looksOfficialDesktopHost(input = {}) {
  const argv = input.argv ?? process.argv;
  if (argvHasBareCommand(argv, "web")) return false;
  if (argvLooksDesktopHost(argv)) return true;
  const env = input.env ?? process.env;
  if (forcedSurface(env) === "desktop") return true;
  if (norm(env.DSH_PROFILE) === "desktop" && isElectronRunAsNode(env)) {
    if (isOfficialHarnessExeName(exeName(input.execPath ?? process.execPath))) return true;
  }
  return false;
}

function forcedSurface(env) {
  const forced = norm(env.DSH_SURFACE);
  return SURFACES.includes(forced) ? forced : "";
}

export function detectSurface(input = {}) {
  const env = input.env ?? process.env;
  const forced = forcedSurface(env);
  if (forced) return forced;

  const argv = input.argv ?? process.argv;
  if (argvHasBareCommand(argv, "web")) return "web";
  if (argvHasBareCommand(argv, "tui")) return "tui";
  if (argvHasBareCommand(argv, "gui")) return "gui";
  if (argvHasBareCommand(argv, "desktop")) return "desktop";
  if (argvLooksDesktopHost(argv)) return "desktop";

  const profile = profileName(env, argv);
  if (profile === "web" || profile === "tui" || profile === "gui") return profile;
  if (profile === "desktop") return "desktop";

  const execPath = input.execPath ?? process.execPath;
  if (isElectronRunAsNode(env) && isOfficialHarnessExeName(exeName(execPath))) {
    return "desktop";
  }

  if (isElectronGuiProcess(input)) return "desktop";
  return "web";
}

export function isDesktopSurface(input = {}) {
  return detectSurface(input) === "desktop";
}

export function normalizeSurface(value) {
  const n = norm(value);
  return SURFACES.includes(n) ? n : "";
}

export function thisProcessIsElectronGui(input = {}) {
  return isElectronGuiProcess(input);
}

export function controlSurface(input = {}) {
  if (input.electron === true) return "desktop";
  if (input.embeddedDesktop === true) return "desktop";
  if (isElectronGuiProcess(input)) return "desktop";
  const hinted = normalizeSurface(input.hint);
  if (hinted === "desktop") return "desktop";
  if (hinted === "web") return "web";
  return detectSurface(input);
}

export function adapterFor(kind) {
  return kind === "desktop" ? "desktop" : "web";
}
