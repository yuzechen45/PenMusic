# 逆向有道词典扫描取词流程 (@general subagent)

*2026-07-06 21:53:14*

## 👤 You (21:53:14)

我在逆向有道词典笔的"有道词典"app（本地扫描取词能出文字），已反汇编出关键文件。需要你彻底搞清楚它如何通过 universalScanManager 从扫描拿到**文字结果**的完整流程。

反汇编文件位置（都是 QuickJS 字节码反汇编的 .qdis 文本）：
- D:\project\dictpen\system\reverse\dict_dump\universalScanManager-69fe3d9a.qdis （通用扫描管理器，已知它用 $service_proxy + pm 连 falcon://8001684209830578/universalscan 服务，方法有 init/connect/queryScanTypeResult/queryFirstResult/querySubResult/on/off/startWebScoket/stopWebScoket/sendQuestion/requestOnlineTTS/queryAssociation 等，都通过 proxy.sendCommand(命令名,参数) 发送）
- D:\project\dictpen\system\reverse\dict_dump\ScanTranslIndex-c845d709.qdis （扫描翻译主页面）
- D:\project\dictpen\system\reverse\dict_dump\ScanTranslApolloIndex-b2fd5ab5.qdis （扫描翻译Apollo版主页面）
- D:\project\dictpen\system\reverse\dict_dump\scantransl.js -> scantransl.qdis （扫描翻译逻辑）
- D:\project\dictpen\system\reverse\dict_dump\index.qdis （词典入口）
- D:\project\dictpen\system\reverse\dict_dump\RequestNetwork-4ddec0ab.qdis （网络请求）

我需要你回答（每条都要给出 .qdis 文件名 + 行号作为证据）：

1. **谁调用 getUniversalScanManager() 并 connect**？在哪个页面的哪个生命周期（created/mounted）里初始化扫描服务？

2. **扫描触发流程**：用户扫一行字后，universalScanManager 的哪个方法被调用来拿结果？是 queryScanTypeResult / queryFirstResult / querySubResult 中的哪个？它们的参数是什么？调用顺序是什么？

3. **结果回调**：通过 `usm.on(key, callback)` 注册了哪些 key（事件名字符串）来接收扫描结果？callback 收到的参数结构是什么？**扫描识别出的文字在结果对象的哪个字段**（比如 .word / .text / .queryText / .result 等，要具体字段路径）？

4. **$service_proxy 和 pm 这两个模块**：universalScanManager 顶部 requires ['$service_proxy', 'pm']。看它们怎么被使用的（proxy = new (那个类)()，pm.on('package',...)）。这两个是不是通用服务代理机制？sendCommand 和 proxy.on 的具体语义。

5. **完整的最小调用序列**：把"初始化服务 → 连接 → 注册结果回调 → 触发扫描 → 从回调拿到文字"这条链，用等价 JS 伪代码写出来，每步标注来自哪个 .qdis 的哪些行。

只做只读分析，不要修改任何文件。给我详尽的、带行号证据的报告。重点是第3条——扫描文字到底从哪个回调的哪个字段出来。

## 🤖 Assistant (21:53:14)

我先规划任务，然后系统性地分析这些反汇编文件。

我先制定分析计划，然后从最核心的 universalScanManager 开始读起。

我已读完 universalScanManager 核心逻辑。现在制定计划并并行搜索其他文件的调用点。

grep 工具执行失败，改用 bash 里的 Select-String（题目允许必要时使用）来定位调用点。

调用点不在这些文件里用相同方法名。页面可能通过 require 引入。我搜索更广的关键词。

页面 ScanTranslIndex/ScanTranslApolloIndex 自己也 require 了 `$service_proxy` 和 `pm`，说明它们内联了类似逻辑。我全面搜索关键命令字符串与事件名。

页面直接内联了 proxy 逻辑。我在页面文件中搜索 proxy 相关的调用和事件 key 字符串。

页面也内联了 falcon 连接逻辑。我读 ScanTranslIndex 中这两处 falcon:// 上下文，以及页面里如何使用扫描结果。

页面没有直接用 getUniversalScanManager，而是自己 require `$service_proxy`+`pm` 内联了 proxy。我搜索页面中的 sendCommand、proxy、以及扫描结果事件 key。

ScanTranslIndex 没有直接 sendCommand，但有事件注册（8923, 11094）和 `resultText`/`scan-result-text`/`spechManager.asrResult`。核心扫描逻辑很可能在 scantransl.qdis。我并行搜索 scantransl.qdis 和另外几处关键点。

页面用的是导航 falcon（navTo），不是 proxy。真正的 proxy 使用在页面内联。我聚焦事件注册点和结果字段。先看 ScanTranslIndex 的 proxy 构造与事件 key。

scantransl.qdis 是核心，有成批的 on/off 注册（2629-2862、12184-12403）。我读这些注册块并提取事件 key 字符串。

这批是 lookupWord/$falcon 层的事件（backpressed、lookupWordResult、dictNodesChanged 等）。真正的扫描结果 key 应该在另一批。我读 12160-12420 的注册块和 8100-8250（resultText 相关）以及 11380 附近的 asrResult。

（输出内容与工具已返回的一致）我拿到了核心事件 key 清单。看到 `ocrResultChanged`、`scanWordResultChanged`、`apoloScanWordResultChanged`。现在需要确认这些是通过 proxy 还是别的机制注册的，以及回调里读取哪个字段。先定位这个 `on` 挂载对象 `t`（loc_check t）是什么，向上回溯这个函数的开头。

找到关键：`ocrResultChanged`、`scanWordResultChanged`、`apolloScanWordResultChanged` 等信号。这些挂在 `loc t` 上。我需要弄清 `t`/`e`/`s`/`loc3(this)` 是什么，以及这些回调（如 `ocrResultChanged`、`scanWordResultChanged`）的实现读哪个字段。先回溯这个 connectSignals 函数开头，理解 t/e/s 的来源。

我需要看这些回调实现，特别是 `ocrResultChanged` 和 `scanWordResultChanged` 定义的方法体。先定位它们作为 method 定义的位置。

这些是类头部的 define_method 声明。我需要找到实际函数体。先读类定义头部理解结构，再定位函数体。

这些方法体是嵌套函数。我需要找到 connectSignals 的函数体开头，看 t/e/s 从哪来（哪个信号源对象），以及回调实现。先定位 connectSignals 体的起始与信号源获取。

这批信号是从 `$getAsyncModules(['lookupWord','buttonEvent','wordbook'])` 解构出来的（11936-11940）。我需要看这个函数的开头，确认 t/e/s 分别对应哪个模块，并找到 `ocrResultChanged`/`scanWordResultChanged` 回调方法体。先回溯函数头。
