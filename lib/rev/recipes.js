
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const R = (id, title, platform, goal, tools, tags, steps, verify, pitfalls, refs = []) => ({
  id, title, platform, goal, tools, tags, steps, verify, pitfalls, refs,
});

export const PLATFORM_LABEL = {
  windows: 'Windows',
  linux: 'Linux',
  macos: 'macOS',
  iphone: 'iPhone / iOS',
  android: 'Android',
  web: 'Web / 协议',
  memory: '内存 / 反作弊',
  patch: '补丁与验证',
};

export const RECIPES = [
  R('windows.triage-static', 'Windows PE 初判：架构 / 壳 / 导入表', 'windows',
    '拿到 exe/dll 先判断值不值得动调：架构、是否加壳、可疑导入、字符串线索',
    ['dumpbin', 'strings', 'PEStudio', 'Detect It Easy'],
    ['triage', 'pe'],
    [
      { cmd: 'dumpbin /headers target.exe | findstr /i "machine subsystem imagebase entrypoint"', note: 'machine=x64/x86；subsystem=GUI/Console；记下 entrypoint RVA' },
      { cmd: 'dumpbin /imports target.exe | findstr /i "VirtualProtect IsDebuggerPresent crypt LoadLibrary GetProcAddress"', note: '出现 VirtualProtect/IsDebuggerPresent 基本是壳或反调试' },
      { cmd: 'strings -n 8 target.exe | findstr /i "license serial trial expire activate key hwid machine-guid"', note: '授权相关字符串是最快的入口线索' },
      { cmd: 'diec target.exe', note: 'Detect It Easy：看壳名（UPX / VMProtect / Themida / Enigma）与编译器' },
      { cmd: 'pestudio target.exe', note: '看节区熵值；.text 熵 >7.2 通常已加密/压缩' },
    ],
    ['节区熵 < 6.5 且导入表完整 → 可直接静态分析', '熵 > 7 或节区名异常（.vmp0/.themida）→ 先脱壳再谈逻辑'],
    ['只跑 strings 不看编码：UTF-16 字符串要用 `strings -el`', '加壳样本里看到的字符串可能来自壳本身，不是业务逻辑'],
    ['https://github.com/horsicq/Detect-It-Easy']),

  R('windows.x64dbg-license-bp', 'x64dbg：用条件断点抓授权判定', 'windows',
    '不猜逻辑，直接让程序在"授权失败"分支前停下，看寄存器与跳转条件',
    ['x64dbg', 'ScyllaHide（反反调试）'],
    ['debug', 'license'],
    [
      { cmd: 'x64dbg.exe target.exe', note: '启动后先跑 ScyllaHide 默认 profile，避免一上来被反调试踢掉' },
      { code: 'bp MessageBoxW\nbp MessageBoxA\nrun', lang: 'x64dbg', note: '弹窗断点：授权失败一般会弹窗，断下来看调用栈上一层的判断' },
      { code: 'bp kernel32.CreateFileW "cmp dword ptr [rsp+8], 0"', lang: 'x64dbg', note: '条件断点示例：只在参数满足时停' },
      { code: '在反汇编窗口选中 `jne`/`je` → 右键 → Binary → Fill with NOPs（或 Invert condition）', lang: 'x64dbg' },
      { code: '右键 → Patches → 保存到文件（不要在内存里改完就走）', lang: 'x64dbg' },
    ],
    ['断点命中后栈回溯能在 3 层内看到 strcmp/memcmp/lstrcmpiW', '改完条件跳转后，同一个输入能通过；换一台机器同样通过（说明不是缓存）'],
    ['只改内存不落盘 → 重启就没了', '只改一处 jcc，别处还有第二处校验（常见：启动一次 + 功能调用一次）'],
    ['https://github.com/x64dbg/x64dbg/wiki']),

  R('windows.api-monitor-license', 'API 监视找授权入口（不逆算法也能定位）', 'windows',
    '用 API 监视器先看程序读了什么文件、查了什么注册表，再决定断在哪',
    ['API Monitor', 'Procmon', 'x64dbg'],
    ['debug', 'license'],
    [
      { cmd: 'procmon /AcceptEula /Quiet', note: '过滤 Process Name = target.exe，Path 含 license/serial/reg' },
      { cmd: 'apimonitor.exe', note: '勾 RegQueryValueExW / CreateFileW / CryptVerifySignature' },
      { code: 'filter: ProcessName is target.exe and (Path contains "lic" or Path contains "dat")', lang: 'procmon' },
    ],
    ['能看到程序读的具体文件路径与注册表键名', '在 x64dbg 对该 API 下断，命中后栈上能找到调用者模块+偏移'],
    ['Procmon 默认会刷出海量无关事件，先加 Process Name 过滤', 'API Monitor 与 x64dbg 同时挂可能互相干扰'],
    ['https://learn.microsoft.com/sysinternals/downloads/procmon']),

  R('windows.upx-unpack', 'UPX 脱壳（先确认是不是 UPX）', 'windows',
    'UPX 是最常见也最好脱的壳：先确认，再 `upx -d`，不行再手脱',
    ['upx', 'Detect It Easy', 'x64dbg', 'Scylla'],
    ['unpack'],
    [
      { cmd: 'upx -l target.exe', note: '能列出条目说明就是标准 UPX' },
      { cmd: 'copy target.exe target.packed.exe && upx -d target.packed.exe -o target.unpacked.exe' },
      { cmd: 'diec target.unpacked.exe', note: '确认壳标记消失、熵下降' },
      { code: '手脱流程：OEP 找法——在 .text 段下内存访问断点，或在 x64dbg 用 "Follow in Disassembler" 跟到 pushad/popad 之后的 jmp', lang: 'x64dbg' },
      { code: 'Scylla：选中 OEP → IAT Autosearch → Get Imports → Dump → Fix Dump', lang: 'Scylla' },
    ],
    ['`upx -l` 在脱壳后报 "not packed"', '脱壳后能正常运行且导入表完整（不是一堆无效指针）'],
    ['改过 PE 头（加节、改入口）的 UPX 会拒绝脱，需要先还原头', '`upx -d` 输出文件已存在时会静默失败，加 `-o` 明确输出'],
    ['https://upx.github.io/']),

  R('windows.dotnet-decompile', '.NET 程序：直接拿 IL，不必读汇编', 'windows',
    '.NET 的授权判断通常在 C# 层，反编译比调试快得多',
    ['dnSpy', 'ILSpy', 'de4dot'],
    ['dotnet', 'license'],
    [
      { cmd: 'de4dot.exe target.exe -o target.clean.exe', note: '先去混淆（ConfuserEx / .NET Reactor 常见）' },
      { cmd: 'ilspycmd target.clean.exe -o out/', note: '或直接 dnSpy 打开，Ctrl+Shift+K 搜 License' },
      { code: 'dnSpy：右键方法 → Edit Method (C#) → 把 `return false;` 改成 `return true;` → Compile → File → Save Module', lang: 'dnSpy' },
    ],
    ['保存后的 exe 在同目录生成备份（dnSpy 会提示）', '重开程序功能解锁，且断网仍解锁（排除在线校验）'],
    ['强名称签名会因改 IL 失效 → dnSpy 保存时选「取消强名称」或重签', '混淆器可能把逻辑搬进 native 导出，这时回到 IDA/Frida 路线']),

  R('windows.unity-il2cpp', 'Unity il2cpp 游戏：dump 出方法表再定位', 'windows',
    'il2cpp 把 C# 编译成 C++，需要先 dump 结构再按偏移改',
    ['Il2CppDumper', 'IDA/Ghidra', 'Frida'],
    ['unity', 'game'],
    [
      { cmd: 'Il2CppDumper.exe GameAssembly.dll global-metadata.dat out/', note: '产出 dump.cs / il2cpp.h / script.json' },
      { cmd: 'IDA 加载 GameAssembly.dll，File → Script file → il2cpp.py（Il2CppDumper 生成）', note: '符号与结构体自动恢复' },
      { code: 'Frida 侧按 RVA 挂钩：`const m = Module.load("GameAssembly.dll"); Interceptor.attach(m.base.add(0x1A2B3C), { onLeave() { this.context.rax = ptr(1) } })`', lang: 'frida' },
    ],
    ['dump.cs 里能搜到 PlayerPrefs / IsVip / Purchase 等方法名', '改返回值后游戏内状态立即变化（不是重启后才变）'],
    ['metadata 与 dll 版本必须匹配，混版本 dump 出来的偏移全错', '某些游戏用 IL2CPP 加密 metadata，需要先解 metadata']),

  R('windows.macho-inject', '给 macOS 二进制注入 dylib（跨平台通用思路）', 'macos',
    '演示 LC_LOAD_DYLIB 注入的等价做法，Windows 侧对应 DLL 注入',
    ['install_name_tool', 'optool', 'codesign'],
    ['patch', 'inject'],
    [
      { cmd: 'install_name_tool -add_rpath @loader_path target_bin', note: '先确认可写、先备份' },
      { cmd: 'optool install -c load -p @executable_path/hook.dylib -t target_bin' },
      { cmd: 'codesign --force --deep --sign - target_bin', note: 'ad-hoc 重签，否则 Gatekeeper/AMFI 直接杀' },
    ],
    ['`otool -L target_bin` 能看到注入项', '运行后 hook 生效（打印/日志/行为变化）'],
    ['只注入不重签 → `Killed: 9`', 'Hardened Runtime 下还需要 `--options runtime` 与 entitlements']),

  R('linux.triage-elf', 'Linux ELF 初判：段/符号/依赖', 'linux',
    '先看是不是静态、有没有符号、依赖什么库，再决定 gdb 还是 patch',
    ['file', 'readelf', 'objdump', 'ldd', 'nm'],
    ['triage', 'elf'],
    [
      { cmd: 'file target && readelf -h target | grep -E "Class|Machine|Entry"', note: '架构与入口' },
      { cmd: 'readelf -S target | grep -E "\\.text|\\.data|\\.rodata"', note: '记下 .text 的文件偏移与虚拟地址，patch 时要换算' },
      { cmd: 'nm -C target | grep -iE "licen|check|valid|serial" ', note: '未 strip 时直接有函数名' },
      { cmd: 'ldd target', note: '静态链接会显示 not a dynamic executable' },
    ],
    ['`nm` 有输出 = 未 strip，直接读函数', '`readelf -S` 能给出 offset↔vaddr 映射，后续 patch 必须用它换算'],
    ['`objdump -d` 输出很大，先 `--start-address` 限范围', 'strip 过的程序靠字符串交叉引用反推函数']),

  R('linux.gdb-license', 'gdb：断在判定函数看返回值', 'linux',
    '没有源码也能用 gdb 抓判定：断 strcmp/puts("invalid")，再回溯调用者',
    ['gdb', 'pwndbg'],
    ['debug', 'license'],
    [
      { cmd: 'gdb -q ./target', note: '先 `set pagination off`' },
      { code: 'set pagination off\nbreak strcmp\nrun\nbt 5\nfinish\nprint $rax', lang: 'gdb', note: '$rax=0 表示相等；从 bt 找业务函数' },
      { code: 'break *0x401234   # 判定所在的地址\ncommands\n  silent\n  printf "flag=%d\\n", *(int*)($rsp+8)\n  continue\nend', lang: 'gdb' },
      { code: 'set {unsigned char}0x401250 = 0x90   # 内存 NOP\nset write on\nset {unsigned char}0x401250 = 0x90', lang: 'gdb', note: '写文件用 `dump binary memory` 或外部 patch' },
    ],
    ['`finish` 后 `$rax` 明确是 0/1', '把判定改成恒真后，非法输入也能过'],
    ['PIE 程序基址随机 → 用 `starti` 后 `info proc mappings` 换算', '静态链接的 strcmp 可能被内联，断不到就直接断输出字符串']),

  R('linux.ld-preload-bypass', 'LD_PRELOAD 劫持授权检查', 'linux',
    '不改二进制，用预加载库替换 strcmp/系统调用，适合快速验证判定点',
    ['gcc', 'ltrace'],
    ['hook', 'license'],
    [
      { code: '#include <string.h>\n#include <stdio.h>\nint strcmp(const char *a, const char *b) {\n    static int (*real)(const char*, const char*);\n    if (!real) real = dlsym(RTLD_NEXT, "strcmp");\n    fprintf(stderr, "[hook] strcmp(%.32s, %.32s)\\n", a, b);\n    if (strstr(a, "TRIAL") || strstr(b, "TRIAL")) return 0;\n    return real(a, b);\n}', lang: 'c' },
      { cmd: 'gcc -shared -fPIC -o hook.so hook.c -ldl' },
      { cmd: 'LD_PRELOAD=./hook.so ./target --check' },
    ],
    ['stderr 打印出真实的比较参数（这就是正确序列号的形状）', '返回 0 后程序进入已授权分支'],
    ['静态链接或 `-Wl,-Bsymbolic` 会绕过预加载', 'strncmp/memcmp 是另一个符号，要分别写']),

  R('linux.patch-elf-bytes', '按文件偏移改 ELF 字节（含校验和）', 'linux',
    '把 jne 改 jmp / 把 call 改 nop，落盘后可复现',
    ['python3', 'xxd', 'readelf'],
    ['patch', 'elf'],
    [
      { code: 'import struct, shutil\nsrc, dst = "target", "target.patched"\nshutil.copy2(src, dst)\nb = bytearray(open(dst, "rb").read())\n# 由 readelf -S 得 .text 的 file offset = 0x1200, vaddr = 0x401200\nva, off, old, new = 0x401250, 0x1200 + (0x401250 - 0x401200), b"\\x75", b"\\xeb"\ni = b.find(old, off, off + 32)\nassert i >= 0, "pattern not found"\nb[i] = new[0]\nopen(dst, "wb").write(b)\nprint("patched at file offset", hex(i))', lang: 'python' },
      { cmd: 'chmod +x target.patched && ./target.patched --check' },
    ],
    ['`xxd -s <offset> -l 16 target.patched` 能看到改后的字节', '行为变化在重启后依然存在（说明落盘成功）'],
    ['只按虚拟地址写文件必错：必须减段基址得 offset', '有 CRC/签名自检时，改完要一起改校验值']),

  R('linux.kernel-module', '内核模块（.ko）入门：符号与 IOCTL', 'linux',
    '驱动类目标没有 main，入口在 init_module，交互在 unlocked_ioctl',
    ['readelf', 'objdump', 'gdb（qemu 内核调试）'],
    ['kernel'],
    [
      { cmd: 'modinfo target.ko && readelf -s target.ko | grep -E "init_module|ioctl"', note: '看依赖与导出符号' },
      { cmd: 'objdump -d target.ko --disassemble=target_ioctl | head -60' },
      { cmd: 'insmod target.ko && dmesg | tail -20', note: '需要 root；先看是否签名校验（CONFIG_MODULE_SIG_FORCE）' },
    ],
    ['`dmesg` 能看到模块打印', '用 `ioctl(fd, cmd, &buf)` 触发到断点/分支'],
    ['内核崩溃会直接掉机器，动态调试优先放虚拟机', '`copy_from_user` 参数校验是绕过重点']),

  R('macos.triage-macho', 'Mach-O 初判与重签', 'macos',
    '看架构、加密状态、entitlements、依赖库',
    ['otool', 'codesign', 'lipo'],
    ['triage', 'macho'],
    [
      { cmd: 'file target && lipo -info target', note: 'fat 二进制要指定架构再操作' },
      { cmd: 'otool -l target | grep -A4 LC_ENCRYPTION_INFO', note: 'cryptid=1 表示 App Store 加密二进制，需先解密' },
      { cmd: 'codesign -d --entitlements :- target', note: '看沙箱/调试权限' },
      { cmd: 'codesign --force --deep --sign - target', note: '改完必须重签' },
    ],
    ['`codesign -v target` 输出 valid', '运行不再被 AMFI 杀'],
    ['arm64e 有 PAC，直接改指令可能崩；优先 hook', 'Gatekeeper 对下载文件加 quarantine，`xattr -d com.apple.quarantine`']),

  R('macos.lldb-hook', 'lldb：断 objc_msgSend 抓方法调用', 'macos',
    'ObjC 程序不需要符号也能按 selector 断',
    ['lldb'],
    ['debug', 'objc'],
    [
      { code: 'lldb ./target\n(lldb) br set -n "-[LicenseManager isValid]"\n(lldb) run', lang: 'lldb' },
      { code: '(lldb) br set -s objc_msgSend -c \'(char*)sel_isEqual((SEL)$arg2, "isValid")\'', lang: 'lldb', note: '按 selector 过滤' },
      { code: '(lldb) thread backtrace -c 8\n(lldb) register read x0', lang: 'lldb', note: 'x0 常是 self/返回值' },
    ],
    ['断点命中并能 `po $x0` 打印对象', '把返回值改成 1 后功能解锁'],
    ['SIP 会阻止调试系统进程', 'release 版可能 strip 掉 selector 名，需要从字符串反查']),

  R('ios.decrypt-ipa', 'iOS 解密 IPA（有越狱设备时）', 'iphone',
    'App Store 的二进制是 FairPlay 加密的，必须先 dump 解密才能静态分析',
    ['frida-ios-dump', 'frida', 'class-dump', 'Hopper'],
    ['ios', 'unpack'],
    [
      { cmd: 'pip3 install frida-tools && git clone https://github.com/AloneMonkey/frida-ios-dump', note: '设备需越狱并装 frida-server' },
      { cmd: 'python3 dump.py -o out/ com.example.app', note: '产出解密后的 .ipa' },
      { cmd: 'unzip -o out/com.example.app.ipa -d payload && class-dump payload/Payload/*.app/* -H -o headers/' },
      { cmd: 'otool -l payload/Payload/*.app/* | grep -A4 LC_ENCRYPTION_INFO', note: '确认 cryptid=0' },
    ],
    ['cryptid=0 且 `class-dump` 出可读头文件', '重打包后能在非越狱机跑（签名另算）'],
    ['越狱设备 frida 版本必须与 dump.py 匹配', 'Swift 程序 class-dump 拿不到方法，用 `swift-demangle` 或 Frida']),

  R('ios.frida-objc-hook', 'Frida hook ObjC 方法（越狱检测同样思路）', 'iphone',
    '不改包，运行时替换方法实现',
    ['frida'],
    ['hook', 'ios'],
    [
      { code: 'const cls = ObjC.classes.LicenseManager;\nInterceptor.attach(cls["- isValid"].implementation, {\n  onLeave(retval) { retval.replace(ptr(1)); }\n});\n// 越狱检测：\nconst J = ObjC.classes.JailbreakDetector;\nif (J) Interceptor.attach(J["- isJailbroken"].implementation, { onLeave(r) { r.replace(ptr(0)); } });', lang: 'frida' },
      { cmd: 'frida -U -f com.example.app -l hook.js --no-pause' },
    ],
    ['控制台出现 hook 命中日志', '功能解锁且检测不再弹窗'],
    ['Swift 方法名要 demangle，`ObjC.classes` 里可能看不到', '有完整性校验时 hook 会被发现，需要同时 hook 校验函数']),

  R('android.apktool-jadx', 'APK 拆包与反编译', 'android',
    'apktool 拿资源与 smali，jadx 拿 Java 视图',
    ['apktool', 'jadx', 'unzip'],
    ['android', 'triage'],
    [
      { cmd: 'apktool d -f -o apk_out target.apk' },
      { cmd: 'jadx -d jadx_out --show-bad-code target.apk' },
      { cmd: 'grep -rn "isVip\\|isPro\\|vip" apk_out/smali* | head -40', note: '先搜业务关键词' },
      { cmd: 'grep -rn "Landroid/util/Log;" jadx_out | head', note: '日志字符串常直接暴露判定点' },
    ],
    ['apk_out 下有 smali/ 与 AndroidManifest.xml', 'jadx_out 里能定位到 VIP/授权类'],
    ['加固包 jadx 会显示乱码/native，需要脱壳', '多 dex 要分别搜（classes2.dex 对应 smali_classes2/）']),

  R('android.smali-vip-patch', 'smali 改 VIP 判定并重打包签名', 'android',
    '把 `isVip()` 改成恒真，重打包、对齐、签名',
    ['apktool', 'apksigner', 'zipalign', 'jadx'],
    ['android', 'patch'],
    [
      { cmd: 'jadx-gui target.apk  # 找到方法，例如 Lcom/app/User;->isVip()Z' },
      { code: 'apktool d -f -o apk_out target.apk\ngrep -rn "isVip" apk_out/smali* | head', lang: 'bash' },
      { code: '# 在对应 .smali 里把方法体改成返回 true\n.method public isVip()Z\n    .registers 2\n    const/4 v0, 0x1\n    return v0\n.end method', lang: 'smali' },
      { cmd: 'apktool b apk_out -o patched.apk' },
      { cmd: 'zipalign -f -p 4 patched.apk patched.aligned.apk' },
      { cmd: 'apksigner sign --ks my.jks --ks-pass pass:123456 --out patched.signed.apk patched.aligned.apk' },
      { cmd: 'apksigner verify --print-certs patched.signed.apk' },
    ],
    ['`apksigner verify` 输出 Verified', '安装后 VIP 功能可用，且重启 App 仍生效'],
    ['不 zipalign 直接签名 → Android 11+ 安装失败', '只改一个方法不够：服务端可能二次校验，需同时看请求参数'],
    ['https://ibotpeaches.github.io/Apktool/']),

  R('android.frida-java-hook', 'Frida hook Java 层（免改包）', 'android',
    '不改 APK，运行时替换返回值，适合快速验证与不可改包场景',
    ['frida', 'objection'],
    ['hook', 'android'],
    [
      { code: 'Java.perform(function () {\n  const User = Java.use("com.app.User");\n  User.isVip.implementation = function () {\n    console.log("[hook] isVip -> true");\n    return true;\n  };\n});', lang: 'frida' },
      { cmd: 'frida -U -f com.app -l vip.js --no-pause' },
      { cmd: 'objection -g com.app explore  # 然后 `android hooking watch class_method com.app.User.isVip`', note: 'objection 适合不写脚本时先侦察' },
    ],
    ['hook 日志在功能触发时打印', '功能解锁（同一进程内立即生效）'],
    ['加固/双进程会挡 frida，需要 spawn 模式 + 改名 frida-server', 'Java 方法被内联到 native 时 hook 不到，转 native hook']),

  R('android.ssl-unpin', 'Android SSL Pinning 绕过（Frida 通用脚本）', 'android',
    '抓包前先解决 pinning：OkHttp/TrustManager/Conscrypt 三处都要覆盖',
    ['frida', 'mitmproxy'],
    ['hook', 'network'],
    [
      { code: 'Java.perform(function () {\n  const TrustManagerImpl = Java.use("com.android.org.conscrypt.TrustManagerImpl");\n  TrustManagerImpl.verifyChain.implementation = function (untrustedChain, trustAnchorChain, host, clientAuth, ocspData, tlsSctData) {\n    console.log("[ssl] bypass", host);\n    return untrustedChain;\n  };\n  const OkHttp = Java.use("okhttp3.CertificatePinner");\n  OkHttp.check.overload("java.lang.String", "java.util.List").implementation = function () { return; };\n});', lang: 'frida' },
      { cmd: 'mitmdump -p 8080 --set confdir=~/.mitmproxy', note: '手机 WiFi 代理指向 PC，装 mitm CA 到用户证书' },
      { cmd: 'frida -U -f com.app -l ssl.js --no-pause' },
    ],
    ['App 的 HTTPS 请求出现在 mitmdump 里且能解密', '不再出现 CertificateException/SSLHandshake'],
    ['Android 7+ 用户证书默认不被信任 → 需要 Magisk 模块把 CA 装进系统区', '有的 App 用自签 + 双向认证，要额外 hook 客户端证书']),

  R('android.dex-dump', '从内存 dump dex（加固包）', 'android',
    '加固壳在运行时才解密真实 dex，用 Frida 在内存里找 dex magic 并落盘',
    ['frida', 'jadx'],
    ['android', 'unpack'],
    [
      { code: 'Java.perform(function () {\n  const ActivityThread = Java.use("android.app.ActivityThread");\n  const app = ActivityThread.currentApplication();\n  const path = app.getApplicationInfo().sourceDir;\n  console.log("apk:", path);\n});', lang: 'frida' },
      { code: '// 通用 dex dump：扫内存里的 64 65 78 0a\nconst ranges = Process.enumerateRanges("r--");\nfor (const r of ranges) {\n  const res = Memory.scanSync(r.base, r.size, "64 65 78 0a 30 33 35");\n  if (res.length) console.log("dex at", res[0].address, "in", r.base);\n}', lang: 'frida' },
      { cmd: 'adb pull /data/data/com.app/files/  # 有的壳会自己落盘' },
    ],
    ['dump 出的文件 `file` 显示 Dalvik dex', 'jadx 能打开并看到业务类'],
    ['scanSync 大内存会卡；按 range 分批', 'dump 出来的 dex 可能缺 header 字段，需要用 dexfixer 修']),

  R('android.root-bypass', 'Root/Magisk 检测绕过', 'android',
    '常见检测：su 路径、build tags、SafetyNet、Magisk 特征',
    ['Magisk', 'Zygisk', 'Frida'],
    ['hook', 'android'],
    [
      { code: 'Java.perform(function () {\n  const File = Java.use("java.io.File");\n  File.exists.implementation = function () {\n    const p = this.getAbsolutePath();\n    if (/\\/(su|magisk|busybox)$/.test(p)) { console.log("[root] hide", p); return false; }\n    return this.exists();\n  };\n  const Build = Java.use("android.os.Build");\n  Build.TAGS.value = "release-keys";\n});', lang: 'frida' },
      { cmd: 'magisk --denylist add com.app  # Magisk 24+ 用 denylist 而非 hide' },
    ],
    ['检测函数返回 false', 'App 不再提示"环境不安全"'],
    ['SafetyNet/Play Integrity 走服务端，纯本地 hook 不够', '有的检测在 native 层（stat/open），要 hook libc']),

  R('web.js-sign-reverse', '前端签名参数还原（HMAC/时间戳）', 'web',
    '抓包看到 sign=，先在 JS 里搜关键词，再在浏览器里直接调用现成函数',
    ['Chrome DevTools', 'mitmproxy', 'jadx? 否'],
    ['web', 'sign'],
    [
      { cmd: '在 DevTools → Sources → 全局搜索 `sign`/`_sign`/`encrypt`/`md5`/`HmacSHA256`', note: '优先看被打包成一行的 vendor.js 里的函数名' },
      { code: '// 控制台直接调用页面里的函数，避免重写算法\nconst s = window._sign({a:1,b:"x"});\nconsole.log(s);', lang: 'js' },
      { code: '// 找出参数拼接顺序：在加密函数入口下断点\n// Sources → 右键 Add breakpoint → 触发请求 → 看 Call Stack + 局部变量', lang: 'js' },
      { cmd: 'mitmdump -s addon-capture.py -p 8080', note: '把请求体/响应体落盘成 jsonl，便于对比' },
    ],
    ['用还原出的算法本地算出与抓包一致的 sign', '改一个字段后服务端仍接受（说明签名覆盖了该字段）'],
    ['时间戳参与签名 → 重放窗口要同步校时', '有的站点把 sign 放在 header 且大小写敏感']),

  R('web.tls-fingerprint', 'TLS 指纹（JA3）导致请求被拦', 'web',
    'Python requests 被识别为爬虫时，问题常在 TLS ClientHello 而非 UA',
    ['curl_cffi', 'mitmproxy'],
    ['web', 'network'],
    [
      { cmd: 'pip install curl_cffi', note: '提供浏览器指纹模拟' },
      { code: 'from curl_cffi import requests\nr = requests.get("https://target/api", impersonate="chrome120")\nprint(r.status_code, r.text[:120])', lang: 'python' },
      { cmd: 'mitmdump -p 8080 --mode upstream:https://target:443 --set ssl_insecure=true', note: '对照真实浏览器与脚本的握手差异' },
    ],
    ['换成 impersonate 后 403 变 200', '抓包看到 ClientHello 扩展顺序与目标浏览器一致'],
    ['只改 UA 无效：JA3 看的是密码套件与扩展顺序', 'HTTP/2 指纹（SETTINGS 帧）也可能被查']),

  R('memory.ce-pointer-scan', 'Cheat Engine 指针扫描找稳定地址', 'memory',
    '静态地址每次重启都变，要用「基址 + 多级偏移」的指针链',
    ['Cheat Engine', 'x64dbg'],
    ['memory', 'game'],
    [
      { cmd: 'CE 附加进程 → 首次扫描数值（例如金币 100）→ 花掉一些 → 再次扫描新值', note: '反复到只剩 1-2 个地址' },
      { cmd: '右键地址 → Find out what accesses this address → 记下 `mov [rax+0x1C], ecx` 这类指令与寄存器值' },
      { cmd: 'Pointer Scan for this address → 最大层级 5 → 重启进程验证哪条链仍有效' },
      { code: 'Frida 侧按链读：`const base = Module.getBaseAddress("game.exe"); const p = base.add(0x00A1B2C0).readPointer().add(0x1C); console.log(p.readInt())`', lang: 'frida' },
    ],
    ['重启进程后同一指针链仍指向正确数值', '改值后界面立即变化'],
    ['只找到动态地址 = 白干，必须验证跨重启', '多线程写同一数值会反复覆盖，改完要观察']),

  R('memory.anticheat-usermode', '用户态反作弊的常见钩子点（研究向）', 'memory',
    '了解检测面：模块枚举、线程枚举、句柄检查、内存扫描、心跳',
    ['x64dbg', 'Process Hacker', 'Frida'],
    ['anticheat', 'memory'],
    [
      { cmd: 'Process Hacker 看目标进程的线程与模块列表（是否有扫描线程）' },
      { code: 'Frida：枚举模块与线程，定位扫描器\nProcess.enumerateModules().filter(m => /anticheat|guard|protect/i.test(m.name)).forEach(m => console.log(m.name, m.base));\nProcess.enumerateThreads().forEach(t => console.log(t.id, t.context.pc));', lang: 'frida' },
      { code: '// 让自身模块对 EnumProcessModules 不可见：通常在 ntdll 层 hook，注意别破坏堆栈\nInterceptor.attach(Module.getExportByName("kernel32.dll", "EnumProcessModules"), {\n  onLeave(r) { /* 过滤返回列表 */ }\n});', lang: 'frida' },
    ],
    ['能列出可疑模块与其扫描入口', 'hook 后检测不再上报（服务端侧另有判据时除外）'],
    ['内核态反作弊（EAC/BE/Vanguard）不适用本节，用户态手段会被直接识别', '任何 hook 都可能被完整性校验发现，先做只读侦察']),

  R('patch.backup-verify', '补丁工程化：备份、落盘、验证、回滚', 'patch',
    '所有改动必须可复现、可回滚，否则第二次就查不清哪一步生效',
    ['git', 'sha256sum', 'python3'],
    ['patch', 'process'],
    [
      { cmd: 'cp -a target target.orig && sha256sum target target.orig' },
      { cmd: 'python3 patch.py --in target.orig --out target.patched --offset 0x1250 --bytes 75->eb' },
      { cmd: 'sha256sum target.patched && cmp -l target.orig target.patched | head', note: '确认只有预期字节变化' },
      { cmd: './target.patched --selftest', note: '有自检就走自检，没有就跑最小功能路径' },
      { cmd: 'mv target.patched target && cp -a target.orig target.rollback', note: '保留回滚副本' },
    ],
    ['`cmp -l` 输出行数等于预期改动字节数', '回滚副本能跑回原行为'],
    ['改完不记录 offset → 下次换个版本全废', '只测启动不测功能，容易漏掉第二处校验']),
];

const norm = (s) => String(s || '').toLowerCase();

export function listRecipes({ platform, tag, q, limit = 50 } = {}) {
  const key = norm(q).trim();
  const tagKey = norm(tag).trim();
  return RECIPES
    .filter((r) => (!platform || r.platform === platform))
    .filter((r) => (!tagKey || r.tags.some((t) => norm(t) === tagKey)))
    .filter((r) => {
      if (!key) return true;
      const hay = [r.id, r.title, r.goal, r.tags.join(' '), r.tools.join(' '),
        r.steps.map((s) => [s.cmd, s.code, s.note].filter(Boolean).join(' ')).join(' ')].join(' ').toLowerCase();
      return hay.includes(key);
    })
    .slice(0, limit);
}

export function getRecipe(id) {
  const key = String(id || '').trim();
  return RECIPES.find((r) => r.id === key) || null;
}

export function searchRecipes(q, { platform, limit = 8 } = {}) {
  const key = norm(q).trim();
  if (!key) return [];
  const words = key.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const r of RECIPES) {
    if (platform && r.platform !== platform) continue;
    const fields = [
      [r.id, 6], [r.title, 5], [r.goal, 2], [r.tags.join(' '), 3],
      [r.tools.join(' '), 3], [r.steps.map((s) => [s.cmd, s.code, s.note].join(' ')).join(' '), 1],
    ];
    let score = 0;
    for (const [text, weight] of fields) {
      const hay = norm(text);
      for (const w of words) if (hay.includes(w)) score += weight;
    }
    if (score > 0) scored.push({ ...r, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, limit);
}

export function formatRecipeList(items) {
  if (!items.length) return '没有匹配的配方。试试 `--rev-recipes --platform=android` 或换个关键词。';
  const lines = [`共 ${items.length} 条配方：`];
  for (const r of items) {
    lines.push(`- ${r.id}  [${PLATFORM_LABEL[r.platform] || r.platform}]  ${r.title}`);
    lines.push(`    ${r.goal}`);
    if (r.tools?.length) lines.push(`    工具：${r.tools.join(' / ')}`);
  }
  return lines.join('\n');
}

export function formatRecipe(r) {
  if (!r) return '配方不存在。用 `--rev-recipes` 看全部 id。';
  const out = [];
  out.push(`${r.id}  [${PLATFORM_LABEL[r.platform] || r.platform}]`);
  out.push(r.title);
  out.push(`目标：${r.goal}`);
  if (r.tools?.length) out.push(`工具：${r.tools.join(' / ')}`);
  if (r.tags?.length) out.push(`标签：${r.tags.join(' / ')}`);
  out.push('');
  out.push('步骤：');
  r.steps.forEach((s, i) => {
    out.push(`  ${i + 1}. ${s.note || ''}`);
    if (s.cmd) out.push(`     $ ${s.cmd}`);
    if (s.code) {
      out.push(`     \`\`\`${s.lang || ''}`);
      for (const line of String(s.code).split('\n')) out.push(`     ${line}`);
      out.push('     ```');
    }
  });
  out.push('');
  out.push('验证：');
  for (const v of r.verify || []) out.push(`  - ${v}`);
  if (r.pitfalls?.length) {
    out.push('');
    out.push('坑：');
    for (const p of r.pitfalls) out.push(`  - ${p}`);
  }
  if (r.refs?.length) {
    out.push('');
    out.push('参考：');
    for (const x of r.refs) out.push(`  - ${x}`);
  }
  out.push('');
  out.push('直接执行：`rev_recipe_run id=<id> target=<目标文件>`（AI 调这个工具跑，不用复制）。');
  return out.join('\n');
}

/* ── 执行器：AI 调 rev_recipe_run，配方里的命令直接跑 ───────────────────── */

/* ── 占位替换与 shell 转义 ─────────────────────────────────────────────
 * target / vars 来自调用方（样本文件名、用户输入路径），替换进 cmd 后会整串交给
 * cmd.exe /d /s /c 或 /bin/sh -c。所以替换必须按「占位符所在引用上下文」转义：
 *   未加引号 → 包成单参（POSIX 单引号 / cmd 双引号）
 *   双引号内 → POSIX 转义 \ " $ `；cmd 拒绝 " 与 %（引号内仍会展开 %VAR%）
 *   单引号内 → POSIX 用 '\'' 闭合再续（cmd 无单引号语义，按未加引号处理）
 * 控制字符（NUL/CR/LF）一律拒绝；拒绝方式是抛错，由调用方转成工具错误。
 * note 只做展示、非 shell 脚本的 code 步骤由解释器执行，二者只做纯文本替换、不转义。
 * 单次正则遍历原模板，替换进去的值不会被再次当作占位符处理。
 * ─────────────────────────────────────────────────────────────────── */

const PLACEHOLDER_RE = /\{(\w+)\}|\.\/target\b|(?<![\w-])target(?![\w.-])/g
const CTRL_BREAK = /[\0\r\n]/
const CMD_FORBIDDEN = /[\0\r\n"%]/
const SHELL_SCRIPT_LANGS = new Set(['bash', 'sh', 'shell', 'zsh'])

/** POSIX sh：按引用上下文转义一个值。 */
function posixEscapeInContext(value, ctx) {
  const v = String(value)
  if (CTRL_BREAK.test(v)) throw new Error('参数含控制字符（NUL/CR/LF），拒绝拼入 shell 命令')
  if (ctx === 'single') return v.replace(/'/g, `'\\''`)
  if (ctx === 'double') return v.replace(/[\\"$`]/g, '\\$&')
  return `'${v.replace(/'/g, `'\\''`)}'`
}

/** cmd.exe：引号内 & | < > ^ ( ) 均为字面量；" 无法在引号内安全转义，% 在引号内仍展开，二者直接拒绝。 */
function cmdEscapeInContext(value, ctx) {
  const v = String(value)
  if (CMD_FORBIDDEN.test(v)) throw new Error('参数含 cmd 不安全字符（" 或 % 或控制字符），拒绝拼入 shell 命令')
  return ctx === 'none' ? `"${v}"` : v
}

/** 模板里 end 位置之前所处的引用状态：none | single | double。
 *  POSIX 跟踪嵌套：$( ... ) 与 `...` 内是一层新的命令上下文（即使写在双引号里），
 *  其中最外层引用状态按 none 处理，避免 `"$(pidof target)"` 被误判成双引号内。 */
function shellContextAt(template, end, win) {
  if (win) {
    let quoted = false
    for (let i = 0; i < end; i++) if (template[i] === '"') quoted = !quoted
    return quoted ? 'double' : 'none'
  }
  const stack = [{ kind: 'none', depth: 0 }]
  const top = () => stack[stack.length - 1]
  for (let i = 0; i < end; i++) {
    const ch = template[i]
    const cur = top()
    if (cur.kind === 'single') {
      if (ch === "'") stack.pop()
      continue
    }
    if (cur.kind === 'double') {
      if (ch === '\\') { i++; continue }
      if (ch === '"') { stack.pop(); continue }
      if (ch === '$' && template[i + 1] === '(') { stack.push({ kind: 'paren', depth: 1 }); i++; continue }
      if (ch === '`') { stack.push({ kind: 'backtick' }); continue }
      continue
    }
    // none / paren / backtick：按未加引号解析
    if (ch === '\\') { i++; continue }
    if (ch === "'") { stack.push({ kind: 'single' }); continue }
    if (ch === '"') { stack.push({ kind: 'double' }); continue }
    if (ch === '`') {
      if (cur.kind === 'backtick') stack.pop()
      else stack.push({ kind: 'backtick' })
      continue
    }
    if (ch === '$' && template[i + 1] === '(') {
      if (cur.kind === 'paren') cur.depth++
      else stack.push({ kind: 'paren', depth: 1 })
      i++
      continue
    }
    if (ch === ')' && cur.kind === 'paren') {
      cur.depth--
      if (cur.depth <= 0) stack.pop()
    }
  }
  const kind = top().kind
  return kind === 'single' || kind === 'double' ? kind : 'none'
}

/** 把 {name} / ./target / 裸词 target 替换成实际值。mode='shell' 时按引用上下文转义，否则纯文本替换。 */
function substituteTokens(template, vars, { win, mode }) {
  const t = String(template ?? '')
  if (!vars) return t
  const targetStr = vars.target === undefined || vars.target === null ? '' : String(vars.target)
  const plain = mode !== 'shell'
  let out = ''
  let last = 0
  PLACEHOLDER_RE.lastIndex = 0
  let m
  while ((m = PLACEHOLDER_RE.exec(t))) {
    let value
    if (m[1] !== undefined) {
      if (vars[m[1]] === undefined) continue
      value = String(vars[m[1]])
    } else {
      if (!targetStr) continue
      value = targetStr
    }
    out += t.slice(last, m.index)
    if (plain) {
      out += value
    } else {
      const ctx = shellContextAt(t, m.index, win)
      out += win ? cmdEscapeInContext(value, ctx) : posixEscapeInContext(value, ctx)
    }
    last = m.index + m[0].length
  }
  return out + t.slice(last)
}

/** 把占位替换成实际值：cmd 与 shell 脚本按 shell 规则转义，note 与非 shell 脚本纯文本替换。 */
function renderStep(step, vars) {
  const win = process.platform === 'win32'
  const shellMode = { win, mode: 'shell' }
  const plainMode = { win, mode: 'plain' }
  const out = {}
  if (step.cmd) out.cmd = substituteTokens(step.cmd, vars, shellMode)
  if (step.code) {
    const isShellScript = SHELL_SCRIPT_LANGS.has(String(step.lang || '').toLowerCase())
    out.code = substituteTokens(step.code, vars, isShellScript ? shellMode : plainMode)
  }
  if (step.note) out.note = substituteTokens(step.note, vars, plainMode)
  out.lang = step.lang || ''
  return out
}

const CODE_RUNNERS = {
  bash: 'sh', sh: 'sh',
  python: 'python', py: 'python', python3: 'python3',
  js: 'node', javascript: 'node', node: 'node', mjs: 'node',
}

/** 跑一条 shell 命令，返回 {ok, exit, out, err}。timeoutMs 上限 600s。 */
function runCmd(cmd, { cwd, timeoutMs = 120000 }) {
  const win = process.platform === 'win32'
  const file = win ? 'cmd.exe' : '/bin/sh'
  const args = win ? ['/d', '/s', '/c', cmd] : ['-c', cmd]
  const t = Math.min(Math.max(Number(timeoutMs) || 120000, 1000), 600000)
  try {
    const r = spawnSync(file, args, { cwd: cwd || process.cwd(), timeout: t, encoding: 'utf8', windowsHide: true })
    const out = (r.stdout || '').slice(-2000)
    const err = (r.stderr || '').slice(-2000)
    const exit = r.status ?? r.signal ?? -1
    return { ok: r.status === 0, exit, out, err }
  } catch (e) {
    return { ok: false, exit: -1, out: '', err: String(e && e.message || e) }
  }
}

/** 跑一条 code 步骤（把脚本写到临时文件再执行）。交互式调试器脚本返回 manual。 */
function runCode(code, lang, { cwd, timeoutMs }) {
  const runner = CODE_RUNNERS[String(lang || '').toLowerCase()]
  if (!runner) {
    return { ok: false, exit: -1, out: '', err: '', manual: true, reason: `脚本语言 "${lang}" 是交互式/专用调试器脚本，AI 用宿主 run_code 按上下文执行，不自动 spawn` }
  }
  let f
  try {
    const ext = runner === 'node' ? '.mjs' : runner === 'python' || runner === 'python3' ? '.py' : '.sh'
    f = path.join(os.tmpdir(), `dshp-rev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`)
    fs.writeFileSync(f, code, 'utf8')
    const win = process.platform === 'win32'
    const q = win ? cmdEscapeInContext(f, 'none') : posixEscapeInContext(f, 'none')
    const r = runCmd(`${runner} ${q}`, { cwd, timeoutMs })
    return { ok: r.ok, exit: r.exit, out: r.out, err: r.err, tmp: f }
  } catch (e) {
    return { ok: false, exit: -1, out: '', err: String(e && e.message || e), tmp: f }
  } finally {
    try { if (f) fs.rmSync(f, { force: true }) } catch {}
  }
}

/** 执行整条配方：cmd 直接 spawn；code 按 lang 落地跑；交互式脚本标 manual 交回 AI。 */
export function executeRecipe(recipe, opts = {}) {
  if (!recipe) return { ok: false, error: '配方不存在，先 rev_recipe_list / rev_recipe_search' }
  const vars = { target: opts.target || '', ...(opts.vars || {}) }
  const cwd = opts.cwd || process.cwd()
  const timeoutMs = opts.timeoutMs
  const steps = []
  for (const s of recipe.steps) {
    const rs = renderStep(s, vars)
    if (opts.dryRun) {
      steps.push({ seq: steps.length + 1, dry: true, ok: true, note: rs.note || '', cmd: rs.cmd || '', code: rs.code || '', lang: rs.lang || '' })
      continue
    }
    if (rs.cmd) {
      const r = runCmd(rs.cmd, { cwd, timeoutMs })
      steps.push({ seq: steps.length + 1, note: rs.note || '', cmd: rs.cmd, ...r })
    } else if (rs.code) {
      const r = runCode(rs.code, rs.lang, { cwd, timeoutMs })
      steps.push({ seq: steps.length + 1, note: rs.note || '', lang: rs.lang || '', code: rs.code.slice(0, 400), ...r })
    } else {
      steps.push({ seq: steps.length + 1, note: rs.note || '', ok: true, exit: 0, out: '', err: '', skipped: true, reason: '纯说明步骤，无命令' })
    }
  }
  const failed = steps.filter((s) => !s.ok && !s.manual).length
  return {
    ok: failed === 0,
    recipe: recipe.id,
    title: recipe.title,
    dry_run: opts.dryRun === true,
    steps_run: steps.length,
    steps_failed: failed,
    steps,
    verify: recipe.verify || [],
  }
}

export function formatRunResult(res) {
  if (res.error) return `执行失败：${res.error}`
  const lines = [`配方 ${res.recipe} ${res.title}`, res.dry_run ? '（dry-run，未执行）' : `（${res.steps_run} 步，失败 ${res.steps_failed}）`, '']
  for (const s of res.steps) {
    const head = `[${s.seq}] ${s.note || (s.cmd || s.lang || '步骤')}`
    if (s.dry) { lines.push(`${head}\n    将执行：${s.cmd || (s.code ? `<${s.lang}>` : '')}`); continue }
    if (s.manual) { lines.push(`${head}\n    ⚠ 手动：${s.reason}`); continue }
    if (s.skipped) { lines.push(`${head}\n    （纯说明步骤，无命令）`); continue }
    const flag = s.ok ? '✓' : '✗'
    lines.push(`${head}\n    ${flag} exit=${s.exit}` + (s.out ? `\n    stdout: ${s.out.trim().split('\n').slice(-6).join('\n    ')}` : '') + (s.err ? `\n    stderr: ${s.err.trim().split('\n').slice(-6).join('\n    ')}` : ''))
  }
  if (res.verify?.length) lines.push('', '验证：', ...res.verify.map((v) => `  - ${v}`))
  return lines.join('\n')
}


/** 给战法用：按 id 批量取（过滤掉不存在的）。 */
export function recipesOf(ids) {
  const list = Array.isArray(ids) ? ids : [];
  return list.map((id) => getRecipe(id)).filter(Boolean);
}

// 对抗层（反调试 / 反虚拟机 / 反篡改 / 混淆）—— 独立模块，append 而不是嵌入大数组
import { ANTI_RECIPES } from './anti.js'
RECIPES.push(...ANTI_RECIPES)
import { REA_RECIPES, REA_PLATFORM_NAMES } from './rea.js'
RECIPES.push(...REA_RECIPES)
Object.assign(PLATFORM_LABEL, REA_PLATFORM_NAMES)
