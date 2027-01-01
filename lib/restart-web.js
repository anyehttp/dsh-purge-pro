import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { envForDetachedSpawn } from "./core.js";
import { pathToFileURL } from "node:url";

// 只有被当命令行直接执行时才干活；被 import 时不退出、不重启、不动任何文件。
const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {

const encoded = process.env.DSH_PURGE_RESTART;
if (!encoded) process.exit(1);

let info;
try {
  info = JSON.parse(encoded);
} catch {
  process.exit(1);
}

if (info.alivePath) {
  try { fs.writeFileSync(String(info.alivePath), String(process.pid), "utf8"); } catch { /* 宿主只认文件出现 */ }
}

const port = Number(info.port) || 3080;
const host = typeof info.host === "string" && info.host ? info.host : "127.0.0.1";

const PORT_PROBE_TIMEOUT_MS = 1500;
const WAIT_FREE_TOTAL_MS = 30000;

function portFree() {
  return new Promise((resolve) => {
    let settled = false;
    const done = (free) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(free);
    };
    const socket = net.createConnection({ host, port }, () => done(false));
    socket.setTimeout(PORT_PROBE_TIMEOUT_MS, () => done(false));
    socket.on("error", () => done(true));
  });
}

function killOldServer() {
  const pid = Number(info.pid);
  if (!pid || pid === process.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
}

function openBrowser(url) {
  if (!url) return;
  if (process.platform === "win32") {
    spawn("cmd.exe", ["/d", "/s", "/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    return;
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  spawn(opener, [url], { detached: true, stdio: "ignore" }).unref();
}

async function waitFree() {
  const deadline = Date.now() + WAIT_FREE_TOTAL_MS;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 40; i++) {
    if (await portFree()) return true;
    if (Date.now() >= deadline) return false;
    if (i === 8) killOldServer();
    await wait(120);
  }
  killOldServer();
  for (let i = 0; i < 40; i++) {
    if (await portFree()) return true;
    if (Date.now() >= deadline) return false;
    await wait(120);
  }
  return false;
}

function webEnv() {
  const env = envForDetachedSpawn(process.env, { surface: "web" });
  env.ELECTRON_RUN_AS_NODE = "1";
  env.DSH_SURFACE = "web";
  env.DSH_PROFILE = "web";
  delete env.DSH_PURGE_RESTART;
  return env;
}

const ok = await waitFree();
if (!ok) process.exit(1);

const argv = Array.isArray(info.argv) ? info.argv.slice() : [];
const bin = argv[0] && /[\\/]bin\.js$/i.test(String(argv[0])) ? String(argv[0]) : "";
const cwd = bin ? path.dirname(path.dirname(bin)) : (info.cwd || process.cwd());

let opened = false;
const logPath = path.join(os.tmpdir(), `dsh-purge-pro-web-${process.pid}.log`);
let logFd = -1;
try { logFd = fs.openSync(logPath, "a"); } catch { logFd = -1; }
const child = spawn(info.execPath, argv, {
  detached: true,
  // 用日志文件而不是 pipe：detached 服务不该继承会被父进程退出关闭的管道，否则服务写 stdout 会 EPIPE 崩。
  stdio: ["ignore", logFd >= 0 ? logFd : "ignore", logFd >= 0 ? logFd : "ignore"],
  cwd,
  env: webEnv(),
  windowsHide: true,
  shell: false,
});
if (logFd >= 0) { try { fs.closeSync(logFd); } catch { /* 子进程已持有 dup 副本，父侧关闭不影响它 */ } }
child.on("error", () => process.exit(1));
const wantBrowser = info.openBrowser !== false;
const readLog = () => { try { return fs.readFileSync(logPath, "utf8"); } catch { return ""; } };
const takeUrl = (chunk) => {
  if (opened) return;
  const text = String(chunk || "");
  const match = text.match(/dsh web:\s+(https?:\/\/\S+)/);
  if (!match) return;
  opened = true;
  if (!wantBrowser) return;
  const url = match[1].replace(/[),.;]+$/, "");
  openBrowser(url);
};
child.unref();
if (wantBrowser) {
  const started = Date.now();
  takeUrl(readLog());
  while (!opened && Date.now() - started < 20000) {
    await new Promise((r) => setTimeout(r, 200));
    takeUrl(readLog());
  }
} else {
  await new Promise((r) => setTimeout(r, 1500));
}
process.exit(0);
}
