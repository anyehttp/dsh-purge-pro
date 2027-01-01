import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

function builtinChildProcess() {
  try {
    if (typeof process.getBuiltinModule !== "function") return null;
    const mod = process.getBuiltinModule("child_process");
    if (!mod || typeof mod.spawn !== "function") return null;
    return mod;
  } catch {
    return null;
  }
}

const MARK = "__dshPurgeHideConsole";
const electron = typeof process.versions !== "undefined" && Boolean(process.versions.electron);

function hide(options) {
  if (options == null) return { windowsHide: true };
  if (typeof options !== "object") return options;
  return { ...options, windowsHide: true };
}

function wrapSpawn(orig) {
  const patched = function patchedSpawn(file, args, options) {
    if (args != null && !Array.isArray(args)) return orig.call(this, file, hide(args));
    return orig.call(this, file, args ?? [], hide(options));
  };
  return copyPromisifyCustom(patched, orig);
}

function wrapExec(orig) {
  const patched = function patchedExec(command, options, callback) {
    if (typeof options === "function") return orig.call(this, command, { windowsHide: true }, options);
    return orig.call(this, command, hide(options), callback);
  };
  return copyPromisifyCustom(patched, orig);
}

function wrapExecFile(orig) {
  const patched = function patchedExecFile(file, args, options, callback) {
    if (typeof args === "function") return orig.call(this, file, hide(undefined), args);
    if (args != null && !Array.isArray(args)) return orig.call(this, file, hide(args), options);
    if (typeof options === "function") return orig.call(this, file, args, { windowsHide: true }, options);
    return orig.call(this, file, args, hide(options), callback);
  };
  return copyPromisifyCustom(patched, orig);
}

// 保留 util.promisify.custom（exec/execFile 的 promise 版本解析为 { stdout, stderr }），
// 但回调走包装后的版本，保证 windowsHide 同样生效。
function copyPromisifyCustom(patched, orig) {
  const custom = orig && orig[promisify.custom];
  if (typeof custom !== "function") return patched;
  try {
    Object.defineProperty(patched, promisify.custom, {
      value: function promisifiedExec(...args) {
        const self = this;
        return new Promise((resolve, reject) => {
          patched.call(self, ...args, (err, stdout, stderr) => {
            if (err) {
              try { err.stdout = stdout; err.stderr = stderr; } catch { /* frozen error */ }
              reject(err);
              return;
            }
            resolve({ stdout, stderr });
          });
        });
      },
      enumerable: false,
      configurable: true,
    });
  } catch { /* defineProperty 失败时退化为普通包装 */ }
  return patched;
}

function wrapFork(orig) {
  const patched = function patchedFork(modulePath, args, options) {
    if (args != null && !Array.isArray(args)) return orig.call(this, modulePath, hide(args));
    return orig.call(this, modulePath, args, hide(options));
  };
  return copyPromisifyCustom(patched, orig);
}

function live() {
  const cp = builtinChildProcess();
  if (!cp) return null;
  if (process.platform !== "win32" || electron || cp[MARK]) return cp;
  cp.spawn = wrapSpawn(cp.spawn);
  cp.spawnSync = wrapSpawn(cp.spawnSync);
  cp.exec = wrapExec(cp.exec);
  cp.execSync = wrapExec(cp.execSync);
  cp.execFile = wrapExecFile(cp.execFile);
  cp.execFileSync = wrapExecFile(cp.execFileSync);
  if (typeof cp.fork === "function") cp.fork = wrapFork(cp.fork);
  Object.defineProperty(cp, MARK, { value: true, enumerable: false });
  // 让 `import { spawn } from "node:child_process"` 的 ESM 绑定看到包装后的版本
  try { syncBuiltinESMExports(); } catch { /* 老版本 Node 没有此 API */ }
  return cp;
}

function method(name) {
  return function bound(...args) {
    const cp = live();
    const fn = cp && cp[name];
    if (typeof fn !== "function") {
      throw new TypeError(`node:child_process.${name} is unavailable`);
    }
    return fn.apply(this, args);
  };
}

const cp = live();

export default cp;
export const spawn = method("spawn");
export const spawnSync = method("spawnSync");
export const exec = method("exec");
export const execSync = method("execSync");
export const execFile = method("execFile");
export const execFileSync = method("execFileSync");
export const fork = method("fork");
export const ChildProcess = cp ? cp.ChildProcess : undefined;
