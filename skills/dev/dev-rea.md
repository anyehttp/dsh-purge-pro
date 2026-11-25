---
name: dev-rea
description: 用 REA 拆开「像某某那样」的参考软件，把它真实做了什么读出来，翻译成需求条目。用户只会许愿、给不出功能清单时用。
whenToUse: 用户说「像 X 那样」「参考 X 做个差不多的」「X 有的我都要」，但说不出具体功能时。
role: 参考实现分析
category: dev
tags: rea, reference, reverse, spec, electron, apk, native
enabled: true
---

# 读参考实现：把「像 X」变成条目

用户说「我想要个像 Everything 那样的搜索工具」。这句话里 90% 的信息在一个可执行的实体上——Everything 本体。

与其反复问他「你要哪些功能」（他答不出，因为他自己也是靠感觉判断的），不如把那个软件拆开看：它到底做了几件事、数据放哪、界面分几块。然后拿着清单问他「这几件里你要哪几件」。

**这是把模糊需求变成准确需求最快的路**，比任何提问技巧都快。

## 先查工具在不在

```
dev_rea_status
```

返回 `ready=true` 说明 `rea` 可用。没装：`npm i -g rea-agents`。

装不上不要卡住——降级路径一直存在：

| 目标 | REA 路径 | 降级路径 |
|---|---|---|
| Electron 应用 | `rea analyze_javascript_application <app.asar>` | 直接解 `resources/app.asar`（本项目自带 asar 提取器），读 `package.json` + 入口文件 |
| Android APK | `rea open_binary` + `inspect_artifact` | `apktool d`，读 `AndroidManifest.xml` 与 `res/values/strings.xml` |
| 原生程序 | `rea binary_overview` | `strings -n 6` + `objdump -p`，从 usage 字符串读 CLI 参数 |
| .NET | `rea inspect_managed_artifact` | dnSpy / ILSpy 看类型与方法名 |
| Web / 协议 | `rea inspect_web_network_capture` | 抓包（mitmproxy）看请求结构 |

## 配方（直接取来跑）

```
dev_rea_recipe id=dev.rea.read-electron target="C:/Program Files/Everything/Everything.exe"
dev_rea_recipe id=dev.rea.read-apk      target="D:/samples/app.apk"
dev_rea_recipe id=dev.rea.read-native   target="D:/samples/tool.exe"
dev_rea_recipe id=dev.rea.compare-to-ours
```

四条配方分别对应：拆 Electron、拆 APK、拆原生、与自己规格对齐。返回的 `steps[].cmd` 里的 `{target}` 已经回填，可直接用 shell/run_code 执行。

## 拆完怎么读

**第一层：它做了几件事（3–7 条，动词开头）**
看入口菜单、窗口标题、主界面按钮。Everything 的例子：索引磁盘文件名、按名字即时搜索、支持通配与正则、按大小/时间排序、导出结果列表。

**第二层：数据放在哪**
配置文件、索引文件、数据库。这决定了你的技术选型（要不要建索引、要不要持久化）。Everything 用 NTFS USN 日志 + 内存索引——你就知道「即时搜索」靠的是预建索引，不是每次遍历磁盘。

**第三层：哪一件是核心**
用户真正卡住的那件事，通常只有一个。Everything 的核心是「输入即出结果」，其余都是配套。核心那条必须进 must，配套可以进 must_not。

## 翻译成规格

拆出来的每一条，问三个问题：

1. **用户要的是这个行为，还是这个界面？** 行为进 `must`，界面进 `acceptance` 的描述里。
2. **这一条不做会怎样？** 不会怎样 → 进 `must_not`。会卡住用户 → 进 `must`。
3. **我是不是在替用户判断？** 是 → 进 `unknowns` 的 `assumption`。

然后：

```
dev_spec_save project_id=my-search
  jobs=["输入关键词，立刻看到匹配的文件名", "按大小或修改时间排序", "把结果列表导出成文本"]
  must=["输入框每次按键后 200ms 内刷新结果列表（1 万文件规模）", "支持 * 与 ? 通配", "结果可导出为 txt，一行一个完整路径"]
  must_not=["不做正则", "不做文件内容全文搜索", "不做云盘挂载"]
  acceptance=["目录下放 1 万个文件，输入 *.log 后 200ms 内列表出现且条数与 dir *.log 一致",
              "导出后 txt 行数与列表条数相同，路径可直接打开"]
  unknowns=[{"q":"是否要索引整个磁盘还是只索引指定目录","assumption":"只索引用户指定目录，不建全盘索引"}]
```

## 边界

**参考实现是参考，不是可以照抄的代码。** 规格里写「行为」，不写「它用 XX 库所以我们也用」——除非技术约束一致（同平台、同规模）。

**别把它的全部功能照搬。** 用户卡住的是一件事，不是整个产品。搬全了你的交付周期从一周变三个月，而他要的那件事第一周就能用。

**别拆到算法层。** 知道「它预建索引」就够了，不需要还原它的索引结构。除非用户明确要「和它一样快」，那才需要往下钻。

**商用软件拆出来的结论不要写进对外文档。** 内部用来对齐需求可以，写成「我们参考了 XX 的实现」不合适。

## 红线

- 用户没提参考软件、你也找不到，不要硬拆一个来凑——回到七问，问入口和验收。
- 拆完不给条目、只给一句「它功能挺全的」，等于没拆。
- 把参考软件的收费功能当免费需求写进 must，最后做不完。
