/**
 * 逆向模式 · 弹药库（arsenal）
 *
 * `kb.js` / `recipes.js` 是「怎么想、跑什么命令」，这里放「直接能落盘的脚本」。
 * 每条都带完整正文，`rev_arsenal_dump` 会写到 `$DSH_HOME/rev/arsenal/<path>`，
 * 拿 Frida / gdb / IDA 直接加载即可，不用再手抄。
 *
 * 注意：脚本里的类名/偏移/包名是占位符（`com.example.app`、`0x401234`），
 * 用前必须按目标替换——这不是"通用一键破解"，是省掉抄写与拼装的时间。
 */
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const A = (id, path, lang, title, note, content) => ({ id, path, lang, title, note, content })

export const ARSENAL = [
  // ---------------------------------------------------------------- Frida
  A('frida.ssl-unpin', 'frida/ssl-unpin.js', 'javascript', '通用 SSL Pinning 绕过（Android）',
    '覆盖 OkHttp CertificatePinner / Conscrypt TrustManagerImpl / 自定义 X509TrustManager / HostnameVerifier 四层；先 spawn 再加载。',
    `/* 用法：frida -U -f com.example.app -l ssl-unpin.js --no-pause
 * 说明：Android 7+ 用户证书默认不被信任，需要把 mitm CA 装进系统区（Magisk 模块）后再跑本脚本。 */
Java.perform(function () {
  var log = function (m) { console.log("[ssl] " + m); };

  // 1) OkHttp3 CertificatePinner
  try {
    var Pinner = Java.use("okhttp3.CertificatePinner");
    Pinner.check.overload("java.lang.String", "java.util.List").implementation = function (host, pins) {
      log("CertificatePinner.check bypass: " + host);
    };
    log("okhttp3.CertificatePinner hooked");
  } catch (e) { log("okhttp3.CertificatePinner not found"); }

  // 2) Conscrypt TrustManagerImpl
  try {
    var TM = Java.use("com.android.org.conscrypt.TrustManagerImpl");
    TM.verifyChain.implementation = function (untrusted, anchors, host, clientAuth, ocsp, sct) {
      log("TrustManagerImpl.verifyChain bypass: " + host);
      return untrusted;
    };
    log("conscrypt hooked");
  } catch (e) { log("conscrypt not found"); }

  // 3) 自定义 X509TrustManager（很多 App 自己实现）
  try {
    var X509 = Java.use("javax.net.ssl.X509TrustManager");
    var loaded = Java.enumerateLoadedClassesSync().filter(function (n) {
      return /TrustManager|TrustAll/i.test(n);
    });
    loaded.forEach(function (name) {
      try {
        var C = Java.use(name);
        if (C.checkServerTrusted) {
          C.checkServerTrusted.implementation = function () { log("custom TM bypass: " + name); };
          log("hooked " + name);
        }
      } catch (e) { /* 忽略无法 hook 的类 */ }
    });
  } catch (e) { log("X509 scan failed: " + e); }

  // 4) HostnameVerifier
  try {
    var HV = Java.use("javax.net.ssl.HostnameVerifier");
    var impls = Java.enumerateLoadedClassesSync().filter(function (n) { return /HostnameVerifier/i.test(n); });
    impls.forEach(function (name) {
      try {
        var C = Java.use(name);
        if (C.verify) { C.verify.implementation = function () { log("HV bypass: " + name); return true; }; }
      } catch (e) {}
    });
  } catch (e) {}

  // 5) 原生层：BoringSSL 的 SSL_VERIFY 结果（可选）
  try {
    var SSL_CTX_set_verify = Module.findExportByName(null, "SSL_CTX_set_verify");
    if (SSL_CTX_set_verify) {
      Interceptor.attach(SSL_CTX_set_verify, {
        onEnter: function (args) {
          args[1] = ptr(0); // SSL_VERIFY_NONE
          log("SSL_CTX_set_verify -> NONE");
        }
      });
    }
  } catch (e) {}
});
`),

  A('frida.root-bypass', 'frida/root-bypass.js', 'javascript', 'Root / Magisk 检测绕过（Java 层）',
    '覆盖 File.exists、Runtime.exec("su")、Build.TAGS、常见检测类名；配合 Magisk DenyList 使用。',
    `/* frida -U -f com.example.app -l root-bypass.js --no-pause */
Java.perform(function () {
  var log = function (m) { console.log("[root] " + m); };
  var SUSPECT = /(^|\\/)(su|magisk|magiskhide|busybox|supersu|daemonsu|xposed|edxposed|riru)(\\/|$)/i;

  try {
    var File = Java.use("java.io.File");
    File.exists.implementation = function () {
      var p = this.getAbsolutePath();
      if (SUSPECT.test(p)) { log("hide exists: " + p); return false; }
      return this.exists();
    };
    File.canRead.implementation = function () {
      var p = this.getAbsolutePath();
      if (SUSPECT.test(p)) return false;
      return this.canRead();
    };
    log("java.io.File hooked");
  } catch (e) { log("File hook failed: " + e); }

  try {
    var Runtime = Java.use("java.lang.Runtime");
    Runtime.exec.overload("java.lang.String").implementation = function (cmd) {
      if (/\\bsu\\b|magisk/i.test(cmd)) { log("block exec: " + cmd); throw Java.use("java.io.IOException").$new("not found"); }
      return this.exec(cmd);
    };
    log("Runtime.exec hooked");
  } catch (e) {}

  try {
    var Build = Java.use("android.os.Build");
    Build.TAGS.value = "release-keys";
    Build.TYPE.value = "user";
    log("Build.TAGS -> release-keys");
  } catch (e) {}

  // 常见检测类：遍历含有 root/jailbreak 判定的类并让布尔方法返回 false
  Java.enumerateLoadedClasses({
    onMatch: function (name) {
      if (!/root|jailbreak|security|detect/i.test(name)) return;
      try {
        var C = Java.use(name);
        Object.keys(C).forEach(function (k) {
          if (!/is|check|detect|has/i.test(k)) return;
          var m = C[k];
          if (!m || !m.overloads) return;
          m.overloads.forEach(function (ov) {
            if (ov.returnType && ov.returnType.className === "boolean") {
              try { ov.implementation = function () { log("force false: " + name + "." + k); return false; }; } catch (e) {}
            }
          });
        });
      } catch (e) {}
    },
    onComplete: function () { log("class scan done"); }
  });
});
`),

  A('frida.anti-debug', 'frida/anti-debug.js', 'javascript', '反调试绕过（ptrace / TracerPid / 常见检测调用）',
    'hook libc 的 ptrace、读 /proc/self/status 时把 TracerPid 归零、短接 IsDebuggerPresent 等价物。',
    `/* 适用于 Android / Linux；Windows 目标用 x64dbg + ScyllaHide 更省事。 */
(function () {
  var log = function (m) { console.log("[adb] " + m); };

  var ptrace = Module.findExportByName(null, "ptrace");
  if (ptrace) {
    Interceptor.replace(ptrace, new NativeCallback(function (request, pid, addr, data) {
      // PTRACE_TRACEME = 0 会让父进程无法再附加，直接骗过去
      if (request === 0) { log("ptrace TRACEME -> 0"); return 0; }
      if (request === 0xffffffff /* PTRACE_DETACH */) { return 0; }
      return 0;
    }, "long", ["int", "int", "pointer", "pointer"]));
    log("ptrace replaced");
  }

  // /proc/self/status 里的 TracerPid
  var open = Module.findExportByName(null, "open");
  var read = Module.findExportByName(null, "read");
  if (open && read) {
    var fds = {};
    Interceptor.attach(open, {
      onEnter: function (args) { this.path = args[0].readUtf8String(); },
      onLeave: function (ret) { if (this.path && this.path.indexOf("status") >= 0) fds[ret.toInt32()] = true; }
    });
    Interceptor.attach(read, {
      onEnter: function (args) { this.isStatus = !!fds[args[0].toInt32()]; this.buf = args[1]; },
      onLeave: function (ret) {
        if (!this.isStatus || ret.toInt32() <= 0) return;
        var s = this.buf.readUtf8String(ret.toInt32());
        if (s && s.indexOf("TracerPid") >= 0) {
          var patched = s.replace(/TracerPid:\\s*\\d+/, "TracerPid:\\t0");
          this.buf.writeUtf8String(patched);
          ret.replace(ptr(patched.length));
          log("TracerPid -> 0");
        }
      }
    });
    log("status reader hooked");
  }

  // Frida 自身痕迹（免得被自家工具暴露）
  ["frida", "gum-js-loop", "gmain", "linjector"].forEach(function (needle) {
    var strstr = Module.findExportByName(null, "strstr");
    if (!strstr) return;
    Interceptor.attach(strstr, {
      onEnter: function (args) {
        try {
          var h = args[0].readUtf8String();
          var n = args[1].readUtf8String();
          if (h && n && n.indexOf(needle) >= 0 && h.indexOf(needle) >= 0) args[0] = ptr(0);
        } catch (e) {}
      }
    });
  });
})();
`),

  A('frida.android-vip', 'frida/android-vip.js', 'javascript', 'Android VIP 判定模板（改类名即用）',
    '把 isVip / isPro / getVipLevel 这类方法统一改成放行；支持无参布尔与整型返回值。',
    `/* frida -U -f com.example.app -l android-vip.js --no-pause
 * 改这三处：TARGET_CLASS、BOOL_METHODS、INT_METHODS */
var TARGET_CLASS = "com.example.app.model.User";
var BOOL_METHODS = ["isVip", "isVIP", "isPro", "isPremium", "isPaid", "hasPaid", "isMember"];
var INT_METHODS = ["getVipLevel", "getLevel", "getMemberLevel", "getUserType"];

Java.perform(function () {
  var C;
  try { C = Java.use(TARGET_CLASS); } catch (e) { console.log("[vip] class not found: " + TARGET_CLASS); return; }

  BOOL_METHODS.forEach(function (name) {
    try {
      var m = C[name];
      if (!m || !m.overloads) return;
      m.overloads.forEach(function (ov) {
        if (ov.returnType.className !== "boolean") return;
        ov.implementation = function () {
          console.log("[vip] " + TARGET_CLASS + "." + name + " -> true");
          return true;
        };
      });
    } catch (e) {}
  });

  INT_METHODS.forEach(function (name) {
    try {
      var m = C[name];
      if (!m || !m.overloads) return;
      m.overloads.forEach(function (ov) {
        if (ov.returnType.className !== "int") return;
        ov.implementation = function () {
          console.log("[vip] " + TARGET_CLASS + "." + name + " -> 999");
          return 999;
        };
      });
    } catch (e) {}
  });

  // 兜底：所有类里名字带 vip/pro/premium 的布尔方法
  Java.enumerateLoadedClasses({
    onMatch: function (cls) {
      if (!/vip|premium|purchase|member/i.test(cls)) return;
      try {
        var K = Java.use(cls);
        Object.keys(K).forEach(function (k) {
          if (!/is|has|check/i.test(k)) return;
          var f = K[k];
          if (!f || !f.overloads) return;
          f.overloads.forEach(function (ov) {
            if (ov.returnType.className !== "boolean") return;
            try { ov.implementation = function () { return true; }; } catch (e) {}
          });
        });
      } catch (e) {}
    },
    onComplete: function () { console.log("[vip] scan done"); }
  });
});
`),

  A('frida.ios-jailbreak-bypass', 'frida/ios-jailbreak-bypass.js', 'javascript', 'iOS 越狱检测绕过',
    'hook 常见 cydia path 检查、URL scheme 探测、Frida 端口探测与布尔判定方法。',
    `/* frida -U -f com.example.app -l ios-jailbreak-bypass.js --no-pause */
(function () {
  var log = function (m) { console.log("[jb] " + m); };
  var PATHS = /(\\/Applications\\/Cydia.app|\\/Library\\/MobileSubstrate|\\/usr\\/sbin\\/sshd|\\/bin\\/bash|\\/usr\\/bin\\/ssh|\\/etc\\/apt|\\/var\\/lib\\/dpkg|\\/private\\/var\\/lib\\/dpkg)/;

  var NSFileManager = ObjC.classes.NSFileManager;
  if (NSFileManager) {
    var fileExists = NSFileManager["- fileExistsAtPath:"];
    Interceptor.attach(fileExists.implementation, {
      onEnter: function (args) {
        try { this.path = new ObjC.Object(args[2]).toString(); } catch (e) { this.path = ""; }
      },
      onLeave: function (ret) {
        if (PATHS.test(this.path)) { log("hide " + this.path); ret.replace(ptr(0)); }
      }
    });
    log("NSFileManager hooked");
  }

  // canOpenURL: 探测 cydia:// 等
  var UIApplication = ObjC.classes.UIApplication;
  if (UIApplication && UIApplication["- canOpenURL:"]) {
    var canOpen = UIApplication["- canOpenURL:"];
    Interceptor.attach(canOpen.implementation, {
      onEnter: function (args) { try { this.u = new ObjC.Object(args[2]).toString(); } catch (e) { this.u = ""; } },
      onLeave: function (ret) {
        if (/cydia|sileo|undecimus|filza/i.test(this.u)) { log("hide url " + this.u); ret.replace(ptr(0)); }
      }
    });
    log("UIApplication hooked");
  }

  // 布尔型检测方法统一置 false
  ObjC.enumerateLoadedClasses({}, function () {});
  Object.keys(ObjC.classes).forEach(function (name) {
    if (!/jail|break|security|detect|integrity/i.test(name)) return;
    var C = ObjC.classes[name];
    var methods = C.$ownMethods || [];
    methods.forEach(function (sig) {
      if (sig.indexOf(":") >= 0) return;
      var m = C[sig];
      if (!m) return;
      try {
        Interceptor.attach(m.implementation, {
          onLeave: function (ret) { log("force false " + name + " " + sig); ret.replace(ptr(0)); }
        });
      } catch (e) {}
    });
  });
})();
`),

  // ---------------------------------------------------------------- Ghidra
  A('ghidra.find-license', 'ghidra/find-license-checks.py', 'python', 'Ghidra：按字符串引用定位授权判定',
    '搜 license/serial/trial 字符串，找引用它的函数并按调用图排序；输出候选清单，不自动改名。',
    `# Ghidra Script (Python 2.7 / Jython). Run from Script Manager.
# 输出：控制台清单 + 可选把函数名改成 REV_candidate_<addr>
from ghidra.app.script import GhidraScript
from ghidra.program.model.symbol import RefType
from ghidra.program.model.address import Address

KEYWORDS = ["license", "serial", "trial", "expire", "activate", "activation",
            "key", "hwid", "machine", "guid", "register", "invalid", "valid",
            "unauthorized", "forbidden", "expired"]

listing = currentProgram.getListing()
refman = currentProgram.getReferenceManager()
fm = currentProgram.getFunctionManager()
out = []

# 1) 找到所有含关键词的字符串
strings = []
for data in listing.getDefinedData(True):
    try:
        v = data.getValue()
    except:
        continue
    if v is None:
        continue
    s = str(v)
    low = s.lower()
    if any(k in low for k in KEYWORDS):
        strings.append((data.getAddress(), s))

print("[rev] keyword strings: %d" % len(strings))

# 2) 统计每个函数被引用次数
hits = {}
for addr, s in strings:
    for ref in refman.getReferencesTo(addr):
        f = fm.getFunctionContaining(ref.getFromAddress())
        if f is None:
            continue
        key = f.getEntryPoint()
        rec = hits.setdefault(key, {"name": f.getName(), "strings": [], "count": 0})
        rec["count"] += 1
        if len(rec["strings"]) < 4:
            rec["strings"].append(s[:48])

# 3) 按命中数排序输出
ranked = sorted(hits.items(), key=lambda kv: kv[1]["count"], reverse=True)
for addr, rec in ranked[:40]:
    print("[rev] %s  %s  hits=%d  %s" % (addr, rec["name"], rec["count"], " | ".join(rec["strings"])))

print("[rev] candidates: %d (top 40 shown)" % len(ranked))
# 4) 可选：加标签便于过滤
# for addr, rec in ranked[:40]:
#     createLabel(addr, "REV_candidate_%s" % addr, True)
`),

  A('ghidra.dump-functions', 'ghidra/dump-functions.py', 'python', 'Ghidra：导出函数清单与调用关系（CSV）',
    '把函数名、入口、大小、被调用次数导出成 CSV，先看结构再决定读哪个函数。',
    `# Ghidra Script. 输出到 /tmp/rev-functions.csv（Windows 下自行改路径）
import os
fm = currentProgram.getFunctionManager()
refman = currentProgram.getReferenceManager()
rows = []
for f in fm.getFunctions(True):
    entry = f.getEntryPoint()
    callers = 0
    for ref in refman.getReferencesTo(entry):
        if ref.getReferenceType().isCall():
            callers += 1
    body = f.getBody()
    size = body.getNumAddresses() if body else 0
    rows.append((f.getName(), str(entry), int(size), callers, f.getParameterCount()))

rows.sort(key=lambda r: (-r[3], -r[2]))
path = "/tmp/rev-functions.csv"
with open(path, "w") as fh:
    fh.write("name,entry,size,callers,params\\n")
    for r in rows:
        fh.write("%s,%s,%d,%d,%d\\n" % r)
print("[rev] wrote %s (%d functions)" % (path, len(rows)))
`),

  // ---------------------------------------------------------------- IDA
  A('ida.patch-jcc', 'ida/patch-jcc.idc', 'idc', 'IDA：在当前地址反转条件跳转',
    '把光标处的 jz/jnz 反转或替换成 jmp + nop，同时写回输入文件。',
    `// IDA IDC script. 光标放在目标条件跳转上，Alt+F7 运行。
#include <idc.idc>

static main() {
    auto ea, mnem, len, newbytes;
    ea = ScreenEA();
    mnem = GetMnem(ea);
    len = GetItemSize(ea);

    if (mnem == "jz" || mnem == "je") { PatchByte(ea, 0xEB); Message("jz -> jmp\\n"); }
    else if (mnem == "jnz" || mnem == "jne") { PatchByte(ea, 0xEB); Message("jnz -> jmp\\n"); }
    else if (mnem == "jle" || mnem == "jge" || mnem == "jl" || mnem == "jg") {
        // 0F 8x 双字节，改成 90 E9 需要重排，简单起见提示手工处理
        Message("two-byte jcc at %x: patch manually (0F 8x -> E9 + nop)\\n", ea);
    } else {
        Message("not a conditional jump: %s\\n", mnem);
        return;
    }

    // 让 IDA 重新分析该处
    del_items(ea, DELIT_EXPAND);
    create_insn(ea);
    Message("patched at %x, remember: Edit -> Patch program -> Apply patches to input file\\n", ea);
}
`),

  // ---------------------------------------------------------------- lldb
  A('lldb.dump-macho', 'lldb/dump-macho.py', 'python', 'lldb：dump Mach-O 段表与加密状态',
    '一次看清 __TEXT/__DATA 地址范围、cryptid、以及目标模块基址，便于换算偏移。',
    `# lldb -o "command script import ./dump-macho.py" -o "macho info" ./target
import lldb

def macho_info(debugger, command, result, internal_dict):
    target = debugger.GetSelectedTarget()
    if not target:
        result.AppendMessage("no target")
        return
    for m in target.module_iter():
        header = m.GetObjectFileHeaderAddress()
        result.AppendMessage("module: %s  base=%s" % (m.GetFileSpec().GetFilename(), header))
    for i in range(target.GetNumModules()):
        mod = target.GetModuleAtIndex(i)
        sect = mod.FindSection("__TEXT")
        if sect.IsValid():
            result.AppendMessage("__TEXT  %s  size=%d" % (sect.GetLoadAddress(target), sect.GetByteSize()))

def __lldb_init_module(debugger, internal_dict):
    debugger.HandleCommand('command script add -f dump-macho.macho_info macho info')
    debugger.HandleCommand('command script add -f dump-macho.section_list macho sections')

def section_list(debugger, command, result, internal_dict):
    target = debugger.GetSelectedTarget()
    for i in range(target.GetNumModules()):
        mod = target.GetModuleAtIndex(i)
        for s in mod.sections:
            result.AppendMessage("%s %s addr=%s size=%d" % (mod.GetFileSpec().GetFilename(), s.GetName(), s.GetLoadAddress(target), s.GetByteSize()))
`),

  // ---------------------------------------------------------------- patchers
  A('python.patch-elf', 'python/patch-elf.py', 'python', '按虚拟地址改 ELF 字节（自动换算文件偏移）',
    '解析 ELF64 program header，把 vaddr 映射到文件 offset，只改指定长度字节，默认先备份。',
    `#!/usr/bin/env python3
"""用法：
  python3 patch-elf.py target --va 0x401250 --bytes 75:eb
  python3 patch-elf.py target --va 0x401250 --hex 90909090
未加 --write 时只做 dry-run 并打印将要改的偏移。"""
import argparse, shutil, struct, sys

def elf64_segments(buf):
    if buf[:4] != b"\\x7fELF":
        raise SystemExit("not an ELF")
    is64 = buf[4] == 2
    if not is64:
        raise SystemExit("only ELF64 supported here")
    e_phoff = struct.unpack_from("<Q", buf, 0x20)[0]
    e_phentsize = struct.unpack_from("<H", buf, 0x36)[0]
    e_phnum = struct.unpack_from("<H", buf, 0x38)[0]
    segs = []
    for i in range(e_phnum):
        off = e_phoff + i * e_phentsize
        p_type, p_flags = struct.unpack_from("<II", buf, off)
        p_offset, p_vaddr, p_paddr, p_filesz = struct.unpack_from("<QQQQ", buf, off + 8)
        if p_type == 1:  # PT_LOAD
            segs.append((p_vaddr, p_offset, p_filesz, p_flags))
    return segs

def va_to_off(segs, va):
    for vaddr, offset, filesz, _ in segs:
        if vaddr <= va < vaddr + filesz:
            return offset + (va - vaddr)
    return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--va", type=lambda s: int(s, 0), required=True)
    ap.add_argument("--bytes", help="old:new，例如 75:eb")
    ap.add_argument("--hex", help="直接给新字节，例如 9090")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()

    buf = bytearray(open(a.path, "rb").read())
    off = va_to_off(elf64_segments(buf), a.va)
    if off is None:
        raise SystemExit("va not in any PT_LOAD segment")
    if a.hex:
        new = bytes.fromhex(a.hex)
        old = None
    else:
        old_s, new_s = a.bytes.split(":")
        old, new = bytes.fromhex(old_s), bytes.fromhex(new_s)
        if buf[off:off + len(old)] != old:
            raise SystemExit("byte mismatch at 0x%x: got %s want %s" % (off, buf[off:off+len(old)].hex(), old.hex()))
    print("file offset 0x%x  old=%s  new=%s" % (off, buf[off:off+len(new)].hex(), new.hex()))
    if not a.write:
        print("dry-run（加 --write 落盘）")
        return
    shutil.copy2(a.path, a.path + ".orig")
    buf[off:off + len(new)] = new
    open(a.path, "wb").write(buf)
    print("written; backup at %s.orig" % a.path)

if __name__ == "__main__":
    main()
`),

  A('python.patch-pe', 'python/patch-pe.py', 'python', '按 RVA 改 PE 字节（自动换算节偏移）',
    '解析 PE section table，把 RVA 映射成文件 offset；支持 old:new 校验，避免改错位置。',
    `#!/usr/bin/env python3
"""用法：python3 patch-pe.py target.exe --rva 0x1250 --bytes 75:eb [--write]"""
import argparse, shutil, struct

def pe_sections(buf):
    if buf[:2] != b"MZ":
        raise SystemExit("not a PE")
    e_lfanew = struct.unpack_from("<I", buf, 0x3C)[0]
    if buf[e_lfanew:e_lfanew+4] != b"PE\\x00\\x00":
        raise SystemExit("no PE header")
    coff = e_lfanew + 4
    nsec = struct.unpack_from("<H", buf, coff + 2)[0]
    opt_size = struct.unpack_from("<H", buf, coff + 16)[0]
    sec_off = coff + 20 + opt_size
    secs = []
    for i in range(nsec):
        o = sec_off + i * 40
        name = buf[o:o+8].rstrip(b"\\x00").decode("ascii", "replace")
        vsize, vaddr, rawsize, rawptr = struct.unpack_from("<IIII", buf, o + 8)
        secs.append((name, vaddr, vsize, rawptr, rawsize))
    return secs

def rva_to_off(secs, rva):
    for name, vaddr, vsize, rawptr, rawsize in secs:
        if vaddr <= rva < vaddr + max(vsize, rawsize):
            return rawptr + (rva - vaddr), name
    return None, None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("path")
    ap.add_argument("--rva", type=lambda s: int(s, 0), required=True)
    ap.add_argument("--bytes", required=True, help="old:new，例如 75:eb")
    ap.add_argument("--write", action="store_true")
    a = ap.parse_args()
    buf = bytearray(open(a.path, "rb").read())
    off, sec = rva_to_off(pe_sections(buf), a.rva)
    if off is None:
        raise SystemExit("rva not inside any section")
    old_s, new_s = a.bytes.split(":")
    old, new = bytes.fromhex(old_s), bytes.fromhex(new_s)
    if buf[off:off+len(old)] != old:
        raise SystemExit("mismatch in %s at 0x%x: got %s" % (sec, off, buf[off:off+len(old)].hex()))
    print("section %s  offset 0x%x  %s -> %s" % (sec, off, old.hex(), new.hex()))
    if not a.write:
        print("dry-run")
        return
    shutil.copy2(a.path, a.path + ".orig")
    buf[off:off+len(new)] = new
    open(a.path, "wb").write(buf)
    print("written; backup %s.orig" % a.path)

if __name__ == "__main__":
    main()
`),

  A('python.keygen-rsa', 'python/keygen-rsa.py', 'python', 'RSA 授权码校验还原（从公钥到本地生成）',
    '把二进制里的 modulus/exponent 抽出来，复刻签名验证，用于生成合法测试授权码。',
    `#!/usr/bin/env python3
"""适用：授权码 = RSA 签名（PKCS#1 v1.5）或简单模幂校验。

流程：
  1) 从目标里找 256/512 字节的 modulus（常见于 .rdata，前后有 0x10001）
  2) 用下方 verify() 复刻校验，确认能对官方样例返回 True
  3) keygen() 用私钥签名，或（仅当校验只做模幂比较时）直接构造

注意：没有私钥时无法伪造标准 RSA 签名；能生成的是「校验实现有缺陷」的场景
（比如只比前 N 字节、或把 e=1 当真）。
"""
import hashlib, re

def egcd(a, b):
    if b == 0: return (a, 1, 0)
    g, x, y = egcd(b, a % b)
    return (g, y, x - (a // b) * y)

def modinv(a, m):
    g, x, _ = egcd(a % m, m)
    if g != 1: raise ValueError("no inverse")
    return x % m

def pkcs1_unpad(m_bytes):
    if not m_bytes.startswith(b"\\x00\\x01"):
        return None
    i = m_bytes.find(b"\\x00", 2)
    return m_bytes[i+1:] if i > 0 else None

def verify(sig_int, n, e, expected: bytes):
    m = pow(sig_int, e, n)
    raw = m.to_bytes((n.bit_length() + 7) // 8, "big")
    return pkcs1_unpad(raw) == expected

def keygen(n, d, message: bytes):
    """有私钥 d 时生成签名（PKCS#1 v1.5, SHA-256 摘要）。"""
    k = (n.bit_length() + 7) // 8
    digest = hashlib.sha256(message).digest()
    di = bytes.fromhex("3031300d060960864801650304020105000420") + digest
    ps = b"\\xff" * (k - len(di) - 3)
    em = b"\\x00\\x01" + ps + b"\\x00" + di
    m = int.from_bytes(em, "big")
    s = pow(m, d, n)
    return s.to_bytes(k, "big").hex()

# 从二进制里粗搜 modulus 候选：紧跟 65537 的 256 字节大数
def scan_modulus(blob: bytes):
    out = []
    for m in re.finditer(b"\\x01\\x00\\x01", blob):
        start = m.start() - 256
        if start >= 0:
            cand = int.from_bytes(blob[start:m.start()], "big")
            if cand.bit_length() >= 2040:
                out.append(cand)
    return out

if __name__ == "__main__":
    print("用法：import 本文件，或用 python3 keygen-rsa.py target.bin 先扫 modulus 候选")
    import sys
    if len(sys.argv) > 1:
        blob = open(sys.argv[1], "rb").read()
        for n in scan_modulus(blob)[:5]:
            print("modulus candidate bits=%d  head=%x" % (n.bit_length(), n >> (n.bit_length() - 32)))
`),

  // ---------------------------------------------------------------- network
  A('mitm.capture-addon', 'mitm/addon-capture.py', 'python', 'mitmproxy：请求/响应落盘 jsonl',
    '按 host 过滤，把 method/url/headers/body 写成一行一条，便于与本地复算对比。',
    `# mitmdump -s addon-capture.py -p 8080 --set out=cap.jsonl
import json, os, time
from mitmproxy import http

OUT = os.environ.get("CAP_OUT", "cap.jsonl")
FILTER = os.environ.get("CAP_HOST", "")  # 子串过滤，空=全收

def _body(msg):
    try:
        text = msg.get_text(strict=False)
        return text if text is not None else "<binary %d bytes>" % len(msg.content or b"")
    except Exception:
        return "<undecodable>"

def response(flow: http.HTTPFlow) -> None:
    if FILTER and FILTER not in flow.request.pretty_host:
        return
    rec = {
        "ts": time.time(),
        "method": flow.request.method,
        "url": flow.request.pretty_url,
        "req_headers": dict(flow.request.headers),
        "req_body": _body(flow.request),
        "status": flow.response.status_code,
        "resp_headers": dict(flow.response.headers),
        "resp_body": _body(flow.response),
    }
    with open(OUT, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(rec, ensure_ascii=False) + "\\n")
`),

  // ---------------------------------------------------------------- shell
  A('bash.android-repack', 'bash/android-repack.sh', 'bash', 'Android 重打包一条链（解码→改→构建→对齐→签名）',
    '封装 apktool/zipalign/apksigner，改完 smali 直接出可安装包。',
    `#!/usr/bin/env bash
# 用法：./android-repack.sh target.apk keystore.jks pass
set -euo pipefail
APK="\${1:?apk}"; KS="\${2:?keystore}"; PASS="\${3:?pass}"
WORK="\$(mktemp -d)"
trap 'echo "workdir: \$WORK"' EXIT

apktool d -f -o "\$WORK/out" "\$APK"
echo ">>> 现在改 \$WORK/out/smali*/ 下的 .smali，改完回车继续"
read -r _

apktool b "\$WORK/out" -o "\$WORK/patched.apk"
zipalign -f -p 4 "\$WORK/patched.apk" "\$WORK/aligned.apk"
apksigner sign --ks "\$KS" --ks-pass "pass:\$PASS" --out "\$WORK/signed.apk" "\$WORK/aligned.apk"
apksigner verify --print-certs "\$WORK/signed.apk"
echo ">>> 产物：\$WORK/signed.apk"
`),

  A('bash.upx-scan', 'bash/upx-scan.sh', 'bash', '批量识别并脱 UPX（目录级）',
    '对目录里每个可执行文件跑 upx -l，命中就 -d 到 out/，并复核一次。',
    `#!/usr/bin/env bash
# 用法：./upx-scan.sh ./samples ./unpacked
set -uo pipefail
SRC="\${1:-.}"; OUT="\${2:-./unpacked}"
mkdir -p "\$OUT"
command -v upx >/dev/null || { echo "upx not found"; exit 1; }

find "\$SRC" -type f -size +1k | while read -r f; do
  if upx -l "\$f" >/dev/null 2>&1; then
    base="\$(basename "\$f")"
    if upx -d "\$f" -o "\$OUT/\$base" >/dev/null 2>&1; then
      echo "OK   \$f -> \$OUT/\$base"
    else
      echo "FAIL \$f (改过 PE 头/加花)"
    fi
  fi
done
`),
]

/** 列表用（不带正文，避免日志刷屏）。 */
export function listArsenal({ lang, q, limit = 100 } = {}) {
  const key = String(q || '').toLowerCase().trim()
  return ARSENAL
    .filter((a) => (!lang || a.lang === lang))
    .filter((a) => (!key || [a.id, a.title, a.note, a.path].join(' ').toLowerCase().includes(key)))
    .slice(0, limit)
    .map(({ content, ...rest }) => ({ ...rest, bytes: Buffer.byteLength(content) }))
}

export function getArsenal(id) {
  return ARSENAL.find((a) => a.id === String(id || '').trim()) || null
}

/**
 * 把脚本落到 `<root>/arsenal/<path>`。已存在且内容相同则跳过；
 * 返回 { written: [...], skipped: [...], dir }。
 */
export function dumpArsenal(root, ids = null) {
  const base = join(root, 'arsenal')
  const wanted = Array.isArray(ids) && ids.length ? ARSENAL.filter((a) => ids.includes(a.id)) : ARSENAL
  const written = []
  const skipped = []
  for (const a of wanted) {
    const dest = join(base, a.path)
    try {
      if (existsSync(dest) && readFileSafe(dest) === a.content) { skipped.push(a.id); continue }
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, a.content, 'utf8')
      written.push(a.id)
    } catch (error) {
      skipped.push(`${a.id} (${error.message})`)
    }
  }
  return { dir: base, written, skipped, total: wanted.length }
}

function readFileSafe(path) {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

/** 给战法/知识库引用：按 id 取正文。 */
export function arsenalOf(ids) {
  const list = Array.isArray(ids) ? ids : []
  return list.map((id) => getArsenal(id)).filter(Boolean)
}

import { ANTI_ARSENAL } from './anti.js'
ARSENAL.push(...ANTI_ARSENAL)
import { REA_ARSENAL } from './rea.js'
ARSENAL.push(...REA_ARSENAL)
