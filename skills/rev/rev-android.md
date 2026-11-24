---
name: rev-android
description: 【Android】APK 逆向：apktool 反编译、jadx 读 Java、smali 改字节码重打包、Frida hook、去加固与脱壳、签名校验绕过
whenToUse: 目标是 Android APK/AAB/AAR/dex 时
role: exec
category: Android
tags: [android, apk, jadx, smali, frida]
enabled: true
---

# Android APK 逆向

## 1. 解包与初判

```bash
apktool d app.apk -o app_smali          # 资源 + smali
jadx -d app_jadx app.apk                # Java 反编译（可读性最好）
unzip -l app.apk | grep -E 'classes.*dex|lib/|assets/'
```

- **多 dex**：`classes.dex` / `classes2.dex` … 全部要查。
- **加固**：`lib/` 下出现 `libjiagu.so`（360）、`libshell*.so`（腾讯）、`libDexHelper.so`（梆梆）、`libmobisec.so`（阿里）→ 先脱壳，否则 `classes.dex` 是空壳。
- **Flutter**：`libapp.so`（Dart AOT），Java 层只有壳；用 `blutter` 或 Frida 跟 `libflutter.so`。
- **Unity**：`assets/bin/Data/Managed/*.dll` 是 IL，用 dnSpy 直接读。

## 2. 静态定位关键点

```bash
# 找校验/授权相关类
grep -ril -E 'isVip|isPremium|checkLicense|verifySign|getSignature' app_jadx/sources | head
# 找 native 方法
grep -rn 'native ' app_jadx/sources | head -40
```

- 签名校验最常见位置：`getPackageInfo(GET_SIGNATURES)` 后与硬编码 hash 比对。
- 反调试：`Debug.isDebuggerConnected()`、`android.os.Debug`、`ptrace` 检测（native）。
- Root 检测：`su` 路径、`test-keys`、`ro.build.tags`、Magisk 特征。

## 3. smali 改与重打包

```bash
# 定位方法后改 smali
# 例：const/4 v0, 0x0  →  const/4 v0, 0x1
apktool b app_smali -o app_patched.apk
# 签名（必须重签，否则装不上）
keytool -genkey -v -keystore my.keystore -alias k -keyalg RSA -keysize 2048 -validity 10000
apksigner sign --ks my.keystore --ks-pass pass:123456 app_patched.apk
```

- **resources.arsc** 被改动时 Android 11+ 可能拒绝安装（未对齐/未压缩问题）→ 用 `zipalign -p 4`。
- **签名校验绕过**：改完签名后原包内的 hash 校验会失败 → 要么同时改校验点，要么 hook 掉。

## 4. 动态（Frida）

```bash
frida -U -f com.example.app --no-pause -l hook.js
```

```javascript
Java.perform(() => {
  const C = Java.use('com.example.Premium');
  C.isVip.implementation = function () { return true; };
  // 绕过签名校验
  const P = Java.use('android.content.pm.PackageManager');
  P.getPackageInfo.overload('java.lang.String', 'int').implementation = function (p, f) {
    const info = this.getPackageInfo(p, f);
    info.signatures.value = [/* 原包签名 */];
    return info;
  };
});
```

- **native hook**：`Interceptor.attach(Module.findExportByName('libnative.so','check'), {...})`。
- **脱壳**：Frida 脚本 dump `DexFile` 内存（`frida-dexdump`）或 hook `OpenMemory`。

## 5. 常见坑

- **apktool 与 jadx 结果不一致**：以 smali 为准（jadx 反编译可能丢信息）。
- **多 dex 的类加载**：改 smali 后类可能在 `classes2.dex`，注意路径。
- **R8/ProGuard 混淆**：类名 `a.b.c`，靠字符串与调用关系定位。
- **Split APK（AAB）**：要 `bundletool` 合成完整 APK 再改。
- **Android 14+ 的 16KB 页对齐**：改 so 时注意对齐。