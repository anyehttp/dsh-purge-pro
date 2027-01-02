import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export function unzipTools(platform = process.platform) {
  void platform;
  return ["node"];
}

const MAX_ZIP_ENTRIES = 20000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

function inflateBounded(compressed, name) {
  try {
    return zlib.inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch (error) {
    if (error && (error.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|larger than/i.test(String(error.message || "")))) {
      throw new Error(`zip 条目 ${name} 解压超过 ${MAX_ENTRY_BYTES} 字节，拒绝解压`);
    }
    throw error;
  }
}

function safeZipName(name) {
  const raw = String(name || "").replace(/\\/g, "/");
  if (!raw) return "";
  if (/[\u0000-\u001f]/.test(raw)) throw new Error("zip 路径不合法");
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) throw new Error("zip 路径不合法");
  const rel = raw.replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!rel) return "";
  const parts = rel.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") throw new Error("zip 路径不合法");
    if (part.includes(":")) throw new Error("zip 路径不合法");
    if (process.platform === "win32") {
      if (/[<>"|?*]/.test(part) || /[. ]$/.test(part)) throw new Error("zip 路径不合法");
      const stem = part.split(".")[0].toUpperCase();
      if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem)) throw new Error("zip 路径不合法");
    }
  }
  return parts.join("/");
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("不是 zip");
}

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("不是 zip");
  const eocd = findEocd(buf);
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0) {
    throw new Error("不支持分卷 zip");
  }
  const diskEntries = buf.readUInt16LE(eocd + 8);
  const total = buf.readUInt16LE(eocd + 10);
  const centralSize = buf.readUInt32LE(eocd + 12);
  let cursor = buf.readUInt32LE(eocd + 16);
  if (diskEntries === 0xffff || total === 0xffff || centralSize === 0xffffffff || cursor === 0xffffffff) {
    throw new Error("不支持 zip64");
  }
  if (diskEntries !== total) throw new Error("zip 目录条目数不一致");
  if (total > MAX_ZIP_ENTRIES) throw new Error(`zip 条目过多（${total} > ${MAX_ZIP_ENTRIES}），拒绝解压`);
  const entries = [];
  for (let n = 0; n < total; n += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("zip 目录损坏");
    }
    const versionMadeBy = buf.readUInt16LE(cursor + 4);
    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 0x1) !== 0) throw new Error("不支持加密 zip");
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttrs = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error("不支持 zip64");
    }
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if (next > buf.length) throw new Error("zip 目录损坏");
    const name = buf.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    entries.push({ name, versionMadeBy, flags, method, compSize, uncompSize, localOffset, externalAttrs });
    cursor = next;
  }
  return entries;
}

export function listZipEntries(buf) {
  return readZipEntries(buf).map((entry) => entry.name.replace(/\\/g, "/"));
}

export function listZipFile(zipPath) {
  return listZipEntries(fs.readFileSync(zipPath));
}

function entryIsDirectory(entry) {
  const unixMode = (entry.externalAttrs >>> 16) & 0xffff;
  const madeBy = (entry.versionMadeBy >> 8) & 0xff;
  const unixHost = madeBy === 3 || madeBy === 19;
  const fileType = unixMode & 0o170000;
  if (unixHost && fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
    throw new Error(`zip 条目 ${entry.name} 是符号链接或特殊文件，拒绝解压`);
  }
  return /[\\/]$/.test(entry.name) || (entry.externalAttrs & 0x10) !== 0 || fileType === 0o040000;
}

function localDataOffset(buf, entry) {
  const localOffset = entry.localOffset;
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error("zip 本地头损坏");
  }
  if ((buf.readUInt16LE(localOffset + 6) & 0x1) !== 0) throw new Error("不支持加密 zip");
  if (buf.readUInt16LE(localOffset + 8) !== entry.method) throw new Error("zip 压缩方法不一致");
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + nameLen + extraLen;
  if (start > buf.length) throw new Error("zip 本地头损坏");
  return start;
}

function prepareZipEntries(buf) {
  const rawEntries = readZipEntries(buf);
  const prepared = [];
  const files = new Set();
  const dirs = new Set();
  let declaredTotal = 0;

  const claimPath = (rel, isDir) => {
    const key = rel.toLowerCase();
    const parts = rel.split("/");
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      if (files.has(prefix)) throw new Error(`zip 路径与文件冲突 ${rel}`);
      dirs.add(prefix);
    }
    if (isDir) {
      if (files.has(key)) throw new Error(`zip 路径与文件冲突 ${rel}`);
      dirs.add(key);
      return;
    }
    if (files.has(key) || dirs.has(key)) throw new Error(`zip 条目重复或路径冲突 ${rel}`);
    files.add(key);
  };

  for (const entry of rawEntries) {
    const isDir = entryIsDirectory(entry);
    const rel = safeZipName(entry.name);
    if (!rel) continue;
    if (entry.method !== 0 && entry.method !== 8) {
      throw new Error(`不支持的 zip 压缩方式 ${entry.method}`);
    }
    if (entry.uncompSize > MAX_ENTRY_BYTES) {
      throw new Error(`zip 条目 ${entry.name} 解压超过 ${MAX_ENTRY_BYTES} 字节，拒绝解压`);
    }
    declaredTotal += entry.uncompSize;
    if (declaredTotal > MAX_TOTAL_BYTES) {
      throw new Error(`zip 解压总量超过 ${MAX_TOTAL_BYTES} 字节，拒绝解压`);
    }
    if (entry.method === 0 && entry.compSize !== entry.uncompSize) {
      throw new Error(`zip 条目 ${entry.name} 大小字段不一致`);
    }
    const start = localDataOffset(buf, entry);
    const end = start + entry.compSize;
    if (end > buf.length) throw new Error("zip 数据被截断");
    claimPath(rel, isDir);
    prepared.push({ ...entry, rel, isDir, start, end });
  }
  return prepared;
}

function ensureRootDir(dest) {
  const root = path.resolve(dest);
  fs.mkdirSync(root, { recursive: true });
  const stat = fs.lstatSync(root);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("zip 目标目录是符号链接或非目录");
  return root;
}

function ensureSafeDirectory(root, relDir) {
  if (!relDir) return root;
  let current = root;
  for (const part of relDir.split("/")) {
    current = path.join(current, part);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      fs.mkdirSync(current);
      stat = fs.lstatSync(current);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`zip 解压路径包含符号链接或非目录: ${relDir}`);
    }
  }
  return current;
}

export function extractZipBuffer(buf, dest) {
  const entries = prepareZipEntries(buf);
  const root = ensureRootDir(dest);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  let totalBytes = 0;
  for (const entry of entries) {
    const compressed = buf.subarray(entry.start, entry.end);
    const body = entry.method === 0 ? compressed : inflateBounded(compressed, entry.name);
    if (body.length > MAX_ENTRY_BYTES) {
      throw new Error(`zip 条目 ${entry.name} 解压超过 ${MAX_ENTRY_BYTES} 字节，拒绝解压`);
    }
    if (body.length !== entry.uncompSize) {
      throw new Error(`zip 条目 ${entry.name} 解压后大小与目录声明不一致`);
    }
    totalBytes += body.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error(`zip 解压总量超过 ${MAX_TOTAL_BYTES} 字节，拒绝解压`);
    }
    if (entry.isDir) {
      ensureSafeDirectory(root, entry.rel);
      continue;
    }
    const parts = entry.rel.split("/");
    ensureSafeDirectory(root, parts.slice(0, -1).join("/"));
    const out = path.resolve(root, ...parts);
    if (!out.startsWith(prefix)) throw new Error("zip 路径不合法");
    try {
      fs.writeFileSync(out, body, { flag: "wx" });
    } catch (error) {
      if (error?.code === "EEXIST") throw new Error(`zip 条目路径冲突或目标已存在: ${entry.rel}`);
      throw error;
    }
  }
  return entries.length;
}

export function extractZipArchive(zipPath, dest, tools = unzipTools()) {
  void tools;
  const archive = fs.readFileSync(zipPath);
  extractZipBuffer(archive, dest);
  return "node";
}
