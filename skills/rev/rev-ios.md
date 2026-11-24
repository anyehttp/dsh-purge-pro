---
name: rev-ios
description: 【iOS】IPA 逆向：解包 Payload、Mach-O 与 FairPlay 加密、class-dump、Frida 挂载、Keychain 与越狱检测绕过
whenToUse: 目标是 iOS App（.ipa / .app）或越狱环境下的 iOS 进程时
role: exec
category: iOS
tags: [ios, ipa, frida, macho]
enabled: true
---

# iOS IPA 逆向

## 1. 解包与结构

```bash
unzip -o app.ipa -d app_unpacked
ls app_unpacked/Payload/            # App.app
file app_unpacked/Payload/App.app/App.app/App
otool -hv app_unpacked/Payload/App.app/App.app/App
```

- **FairPlay 加密**：App Store 下发的二进制是加密的（`LC_ENCRYPTION_INFO` 的 cryptid=1）。静态反编译只能看到壳；必须在越狱设备上 dump 解密后的内存镜像（`frida-ios-dump` / `dumpdecrypted`）。
- **Info.plist**：`plutil -p Info.plist` 看权限、URL Scheme、ATS 设置。
- **Frameworks/**：Swift 运行时与三方 SDK 常在这里；`otool -L` 逐个看。

## 2. 静态分析

```bash
# 有 class-dump 时
class-dump -H App -o headers/

# 无工具时用 strings 找关键点
strings -a App | grep -Ei 'license|purchase|subscri|premium|jailbreak|cydia'
```

- Swift 符号先 `swift-demangle`。
- ObjC 方法列表可用 `otool -oV`。

## 3. 动态（越狱设备 + Frida）

```bash
frida-ps -U                       # 列出设备进程
frida -U -f com.example.app --no-pause -l hook.js
```

hook.js 模板：

```javascript
if (ObjC.available) {
  const cls = ObjC.classes.ClassName;
  Interceptor.attach(cls['- isPremium'].implementation, {
    onLeave(retval) { console.log('isPremium ->', retval); retval.replace(ptr(1)); }
  });
}
```

- **越狱检测**：常见检查 `Cydia` 路径、`/bin/bash`、`fork()` 成功、`system("cydia://")`；用 Frida hook `NSFileManager -fileExistsAtPath:` 返回 false。
- **SSL Pinning**：hook `NSURLSession` 的 `didReceiveChallenge` 或 `SecTrustEvaluate`，直接返回 `NSURLSessionAuthChallengeUseCredential` + 服务端凭据。
- **Keychain**：`security find-generic-password` 只能读自己的；App 的 keychain 项要 hook `SecItemCopyMatching`。

## 4. 重打包

```bash
# 解密后二进制替换 → 重签
codesign -f -s - Payload/App.app
zip -ry app_patched.ipa Payload/
```

- 重签要带 entitlements（`codesign -d --entitlements` 导出原包的）。
- 装到设备用 `ideviceinstaller -i app_patched.ipa`（需 AppSync 补丁，越狱设备）。

## 常见坑

- **App Store 包加密**：没解密就反编译 = 看壳。先确认 `cryptid`。
- **Swift + ObjC 混合**：Swift 类仍可能暴露 ObjC 运行时名（`@objc`），先在 `ObjC.classes` 里找。
- **Frida 被检测**：App 可能扫 `frida-server` 端口（27042）或检测 `FridaGadget` 段；改端口 + 改 gadget 名。
- **iOS 17+ 的 PPL/SPTM**：内核补丁难度大增，用户态 hook 仍可用。