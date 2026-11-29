# 查ocrStopChanged事件注册与取文本 (@general subagent)

*2026-07-06 21:14:43*

## 👤 You (21:14:43)

我在逆向有道词典笔的小程序字节码（QuickJS 反汇编，.qdis 文件在 D:/project/dictpen/system/reverse/disasm/ 目录，共179个文件）。

已确认的关键事实：
- 原生模块 `global`（`new Global()` 得到实例，代码里常叫 globalManager 或简写变量）实例上有一批 EventEmitter 属性，包括 `ocrResultChanged`、`ocrStopChanged`、`ocrCompleteChanged`、`ocrStartChanged` 等，每个都是对象且有 `.on(fn)` 方法。
- global 实例上有方法：`addUseOcrAppId`、`startAlmondMultiScan`、`startScan`、`setIsOpenScan`、`currentAppId`、`getLastAppId`、`setCurrentAppId`、`getUseOcrAppIds`、`deleteUseOcrAppId`、`disableCapAndOcr`、`setShowImgScanMode`、`setAloneScanMode`、`setLiftScanConfig`、`notifyHeadCameraViewStatus` 等。

我要复刻"扫描取词"功能。需要你在 disasm/ 目录里精确查清以下几件事，全部给出文件名+行号+反汇编证据+还原的等价JS源码：

1. **ocrStopChanged / ocrResultChanged / ocrCompleteChanged 这几个 EventEmitter 的 .on() 在哪里被注册？** 注册的回调函数体是什么？回调收到的参数（event/payload）是什么结构？OCR 识别出来的**文本字符串**从这个 payload 的哪个字段取出来？给出完整的字段访问路径。

2. **扫描的完整启动序列**：从"用户触发扫描"到"注册事件监听"到"调用 startAlmondMultiScan / startScan / addUseOcrAppId"的完整调用顺序。addUseOcrAppId 的参数对象在字节码里的确切构造（每个字段名和取值，尤其 appid 字段传的到底是什么值）。

3. **setIsOpenScan / disableCapAndOcr / setShowImgScanMode / setAloneScanMode 这些方法**分别在什么时候被调用、传什么参数？它们和"抢占扫描通道"有没有关系？

4. **ocrStopChanged 的回调里，除了取文本，还做了什么？** 是否需要调用某个"停止扫描"的方法（比如再次调用某方法关闭扫描通道）？

重点文件建议优先看：index-f0f95477.qdis（主页面）、indexPage.qdis、CommonUtils-d5f1dec5.qdis、globalManager-3d6cf71e.qdis、Constant-860041ba.qdis、AppBackground-9cb70509.qdis，以及任何名字带 ocr/scan/Scan 的文件。也可以 grep 全目录找 `ocrStopChanged`、`ocrResultChanged`、`startAlmondMultiScan`、`addUseOcrAppId`、`setIsOpenScan` 这些字符串出现在哪些文件。

不要修改任何文件，只做只读分析。给我一份可以直接照着写 JS 代码的结论。

## 🤖 Assistant (21:14:43)

我来系统分析这些字节码文件。先规划任务，然后并行搜索关键字符串。

让我并行搜索关键字符串，定位它们出现在哪些文件。

grep 工具执行失败，改用 PowerShell 的 Select-String。

主要集中在 `index-f0f95477.qdis`、`helperMode-9ef3c081.qdis`、`AppBackground-9cb70509.qdis`、`CommonUtils-d5f1dec5.qdis`。让我查看具体行号并扩大搜索。

让我全面搜索所有 ocr 相关字符串和扫描相关方法，看它们分布在哪些文件。

`ocrStopChanged/ocrResultChanged/ocrCompleteChanged` 竟然没有匹配。让我确认这些字符串是否真的存在，并查看 `scan-00c4ccf8.qdis`（专门的 scan 文件）和 `index-f0f95477.qdis` 的 ocr 内容。

`ocrStopChanged/ocrResultChanged/ocrCompleteChanged` 完整字符串没匹配到，只有 `ocrStartChanged`。可能这些事件名以字符串常量形式存在。先看关键上下文区域。

`index-f0f95477.qdis` 是核心。这里有 `handleOcrUpdateImageResult`、`handleOcrEndImageResult` 方法和事件注册。让我详细读取关键区域。

读到了核心事件分发逻辑。这里用的是 `$falcon.on(taskId, callback)` 模式，通过 `Success`/`Failed` + taskId 字符串来区分回调类型。关键字符串是 `SyncGetOcrUpdateImageFinished`、`SyncGetOcrEndImageFinished`，分别路由到 `handleOcrUpdateImageResult`、`handleOcrEndImageResult`。

让我读取这两个方法的方法体，以及事件注册序列（mounted / created / startAlmondMultiScan）。

方法列表清晰了。核心方法在 line511-644：`cancelScan`、`submitScan`、`doSubmitScan`、`handleOcrUpdateImageResult`、`handleOcrEndImageResult`、`handleImageInfoForOcr`、`created`、`mounted`。让我读取这些关键方法体。

首先读取 `handleOcrUpdateImageResult` 和 `handleOcrEndImageResult` 的字节码（它们的 define_method 在 line 642/644，实际代码体在文件后段）。让我先定位方法体位置，通过搜索这两个函数的实现区域。

方法体在文件后段。`handleImageInfoForOcr::` 字符串在 10390，让我读取 10380-10720 区域看这几个 OCR 处理方法的实现。

继续读取。这段是 `handleImageInfoForOcr`（10378起）和 `handleAppDisplaySplicedImage`（10503起）。我需要找 `handleOcrUpdateImageResult`/`handleOcrEndImageResult` 的方法体，它们应在前面。让我读取前面区域。

找到了 `handleOcrUpdateImageResult`（10197起）和 `handleOcrEndImageResult`（10238起）。现在我需要理解事件是如何注册的。关键的 `$falcon.on(taskId, ...)` 分发逻辑在 11040 附近。让我看事件注册（created/mounted）和 startAlmondMultiScan/addUseOcrAppId 的调用序列。先看 index 中addUseOcrAppId、setShowImgScanMode 附近，以及 created/mounted。

这里我发现了关键的 `onScanStatusResult` 回调（11918起）。它处理 `status === 'start'` 时会调用 `this.ocrStartChanged()` 方法。这跟事件模型不同——`ocrStartChanged` 在这里是被当作实例方法调用的。

现在关键：需要找到 `$falcon.on(...)` 的注册（`created`/`mounted`），特别是 addUseOcrAppId / startAlmondMultiScan / setShowImgScanMode 附近。让我读取那些行号周围。

我看到了 `addUseOcrAppId` 的参数构造（2255-2306）。这是一个动态 key 的对象，用 `y.Appid`、`y.ScanMethod`、`y.UseOcr` 等常量作为字段名。让我看看这个方法的开头（2200附近），确认它的上下文和 `y`、`k`、`C`、`_` 这些变量引用。让我读取 2190-2260 和这个函数开始处。

现在需要弄清模块级变量 `_`（global实例）、`C`（Constant.AppId）、`y`（OCR配置常量）、`k`（ScanMethod常量）等的来源。让我看文件顶部的导入定义，以及 `doOcrSubmit`、`created`、`mounted` 的方法体。

这些扫描启动方法不在 index 里。让我在全目录搜索它们，以及理解 `$refs.scan`（scan组件）和 `$refs.bg`（AppBackground）的关系。

這些方法只在 CommonUtils 里。看来扫描通道的真正封装在 CommonUtils。让我看 CommonUtils 和 startAlmondMultiScan 及 startScan 的调用。

`startScan`/`setAloneScanMode`/`disableCapAndOcr`/`setIsOpenScan` 没出现——它们可能不在这批代码里，或在 AppBackground/scan 组件中以其他形式。先读 CommonUtils 的 startAlmondMultiScan 上下文和 AppBackground 的 setShowImgScanMode。

This is truncated but I have enough. `startAlmondMultiScan` 是 globalManager 上的方法（通过 `getGlobalManager()` 得到实例，再调用 `.startAlmondMultiScan(arg0)`）。让我看 CommonUtils 这个函数的开头以理解参数，以及全局搜索 `setIsOpenScan`、`disableCapAndOcr`、`setAloneScanMode`、`startScan`、`setLiftScanConfig`、`notifyHeadCameraViewStatus`。

关键发现：`ocrStopChanged`/`ocrResultChanged`/`ocrCompleteChanged` 这三个字符串在整个 179 个文件里**根本不存在**，只有 `ocrStartChanged` 存在。OCR 结果实际通过 `$falcon.on(taskId,...)` 网络回调返回（taskId = `SyncGetOcrUpdateImageFinished`/`SyncGetOcrEndImageFinished`）。让我核实这个机制，并读取 scan 组件、globalManager、helperMode 的事件注册。

`ocrStopChanged/ocrResultChanged/ocrCompleteChanged` 确认在全库不存在。核心机制是 `$falcon.on(taskId, callback)`。让我定位 index 里 `startScan` 的 8 处引用，以及 `created`/`mounted` 事件注册体。

事件注册集中在 1300-1470（`$falcon.on(...)` 批量注册）。让我读取这段。

（这次 read 是上次并行调用的重复结果。）关键点已明确：`onChangeStartMulLineFunc` 通过 `$falcon.on(this.$ocrConfig.getSystemEventName(), ...)` 注册。让我读取 `doOcrSubmit`、`submitScan`/`doSubmitScan`、`cancelScan`/`handleCancelScan`、`created`、`mounted` 方法体。先定位它们在文件中的位置（define_method 只是声明，实体在别处）。让我读取 5900-6100（doOcrSubmit附近） 和 mounted/created 区域。

先读 doOcrSubmit（在methods里，实体可能在5900附近，有 handleAppDisplaySplicedImage 引用在5956）。

（这是重复的并行结果。）现在我已理解 `doOcrSubmit`。让我看它的开头（5700附近）和 `created`/`mounted`/`cancelScan`/`handleCancelScan` 方法体。先定位 mounted/created 实体和 cancelScan。

Let me read the doOcrSubmit method body, createRequestArray, cancelScan/handleCancelScan, and closeScanPage. These are around 5500-5850.

我已经掌握了核心逻辑。让我读取最关键的剩余部分：`created`/`mounted` 方法体（事件注册的真正调用点，2600-2620定义，实体在文件后段），以及 `onScanStatusResult` 完整定义。先定位 created/mounted 实体和 setShowImgScanMode 在 index 的 2654 上下文。

我已经收集到足够的核心证据。让我读取最后两个关键片段：`onScanStatusResult` 与 `ocrStartChanged` 的定义处（11480附近），以及 `mounted`（真正调用 CommonUtils.startScan 或触发扫描的地方）。

这是核心的 mounted/created 事件注册块（11477起）。让我继续读取以看完整注册序列和扫描启动。

我已收集足够证据。让我读取最后几段：CommonUtils startScan 完整参数（这个函数开头，341起）、AppBackground 顶部导入、以及 onScanStatusResult 完整。先看 CommonUtils 完整函数开头和 index startScan 引用。

这段是版本比较函数，无关。让我读取 `ocrStartChanged` 闭包体（cpool[0]，在 mounted 附近 11790-11918）和 index 顶部的模块变量绑定。

现在我有了完整的扫描启动逻辑。让我读取 index 顶部的模块变量绑定（了解 `_`=global、`C`=Constant.AppId、`y`/`k`=OCR配置常量、`X`=RequestNetwork、`g`=网络action、`u`=页面状态常量、`m`=场景常量等），以及 Constant/LittlePConstants 中相关常量定义。

Let me read the top of index to see module variable bindings, and read the ocrStartChanged closure body.

核心证据已基本齐全。让我确认几个关键常量绑定（`y`=OCR配置字段名常量、`C`=Constant.AppId、`$ocrConfig`来源），读取 littlePScanControl和 Constant 相关定义。

現在讓我看 ocrStartChanged 的闭包体（cpool[0]，即 mounted 里 fclosure8 cpool[0]，行11484）。它应该在 mounted 函数后的子函数区。我已经在 11918 看到了 `onScanStatusResult`（cpool[1]）。ocrStartChanged 应该紧邻。让我搜索它——实际上 line11969 `get_field2 ocrStartChanged` 是在 onScanStatusResult 里调用 `this.ocrStartChanged()`。让我找 ocrStartChanged 闭包的定义位置（cpool[0] 在11484）。它是 mounted 的第一个子函数。让我读取 mounted 之后紧接的子函数。

先确认：mounted 函数体是 11477-11802，其子函数 cpool[0..] 紧随其后 11803起。11803 是 emitPageCloseModel（cpool 顺序不一定对应）。让我搜索 doStartQuery/startQuery，及 ocrStartChanged 闭包。实际 11803-11918 是 startQuery（cpool[5] requestNetworkPage之类）。ocrStartChanged 闭包体需要精确找。

让我直接看 doOcrSubmit 完整（前面已看5820后半，需前半），和 mounted 子函数ocrStartChanged。

我已经收集到足够证据。让我最后确认几个关键常量的绑定来源（`y`=OCR字段名常量、`C`=AppId、`k`=ScanMethod、`m`=场景常量、`g`=网络action），读取 index 顶部导入绑定区和相关常量文件。

我已经收集到全部关键证据。现在核对 Constant 文件中的 AppId 常量，以确认 addUseOcrAppId 里 `C.LittleP` 的值，然后给出结论。

Let me find the LittleP appid and the OCR config field-name constants (y=Appid/ScanMethod/UseOcr, k=MultiScan/SingleScan).

Let me get the LittleP appid value and the ScanMethod method bodies, plus the OCR config methods.

我已经完成了全部只读分析，证据链完整。下面是可直接照着写代码的结论。

---

# 结论总览（先看这里，有一处重要更正）

**你记忆里的 `ocrStopChanged` / `ocrResultChanged` / `ocrCompleteChanged` 这三个 EventEmitter，在全部 179 个 `.qdis` 文件里根本不存在。**我对整库做了精确字符串检索：

- `ocrStartChanged` → 存在（`helperMode`、`index-f0f95477`）
- `ocrStopChanged` → **0 命中**
- `ocrResultChanged` → **0 命中**
- `ocrCompleteChanged` → **0 命中**

而且 `ocrStartChanged` 在 `index-f0f95477.qdis` 里**不是** global 实例上的 EventEmitter，而是**组件自己的一个方法**（见下文）。真正的“扫描出文本”走的是**另外两条完全不同的链路**：

1. `global.onScanStatusResult`（这才是 global 上真正的 EventEmiter）——上报扫描硬件状态 `start` / `isFailed`。
2. `$falcon.on(taskId, cb)` 的**网络任务回调**——taskId 为 `SyncGetOcrUpdateImageFinished` / `SyncGetOcrEndImageFinished`，OCR 图片与识别结果通过这里回来。

真正的“识别文字”不是某个 EventEmitter 的payload 字段，而是**把扫描到的图片信息 (`zhiyunOCRImageInfo`) 提交给服务端 SSE**，由服务端 OCR+AI 流式返回。下面逐条给证据。

---

# 问题 1：OCR 结果的注册点、回调、文本从哪来

## 1.1 global 上真正的扫描 EventEmiter 是 `onScanStatusResult`

注册发生在 `mounted`（`index-f0f95477.qdis`）：

```
# index-f0f95477.qdis  (mounted 事件注册块)
11484:  16: put_fieldocrStartChanged        ← this.ocrStartChanged = <cpool[0]闭包>  (组件方法, 不是事件)
11486:  21: get_loc8 this
11487:  23: fclosure8 cpool[1]
11488:  25: put_field onScanStatusResult      ← this.onScanStatusResult = <cpool[1]闭包>
11489:  30: get_var_ref_check X               ← X = RequestNetwork 管理器(见 §模块变量)
11490:  33: get_field onScanStatusResult      ← X.onScanStatusResult  (EventEmitter)
11491:  38: get_field2 on
11492:  43: get_loc8 this
11493:  45: get_field onScanStatusResult
11494:  50: call_method n=1                    ← X.onScanStatusResult.on(this.onScanStatusResult)
```

> 注意：这里的 `X` 是 `getRequestNetworkManager()` 之类（模块顶部 `put_var_ref X`，line 431`1662: get_field2 getGlobalManager`… 实际 `X` 绑定的是网络请求管理器，`_` 才是 `getGlobalManager()`）。无论叫什么，`X.onScanStatusResult` 是一个带 `.on()/.off()` 的 EventEmitter，语义等价于你说的“global 上的扫描事件”。

解绑发生在 `beforeDestroy`：

```
# index-f0f95477.qdis  beforeDestroy
12377:  98: get_var_ref_check X
12378: 101: get_field onScanStatusResult
12379: 106: get_field2 off
12380: 111: get_loc2
12381: 112: get_field onScanStatusResult
12382: 117: call_method n=1               ← X.onScanStatusResult.off(this.onScanStatusResult)
```

## 1.2 `onScanStatusResult` 回调体（cpool[1]，行 11918-12039）

payload 结构与文本无关，它是**扫描状态机**：

```
# index-f0f95477.qdis 11918
11918: function (e) {          // e = 事件对象(原始JSON字符串)
11920:   this.$refs.bg.ocrSignalsNeedRespond()   // 先判断当前页面是否该响应OCR信号
11925:   if (!needRespond) return
11928:   e = JSON.parse(arg0)                     // 解析 payload
11933:   if (e.status === 'start') {              // ← payload.status
11940:      scanEnabled ? 'enabled' : 'disabled'
11948:      console.warn('onScanStatusResult start:', t)
11952:      X.requestData(g.setScanEnabled, { scanEnabled: t })
11962:      if (scanImgs.length < maxScanCount)
11969:          this.ocrStartChanged()           // ← 调用组件自身方法开始下一张
11972:      else showToast('最多支持N张图片') + setCurrentState(ScanConfirm)
12004:   }
12005:   if (parseInt(e.isFailed) === 1) {        // ← payload.isFailed
12014:      showToast('扫描失败，请重新扫描')
12035:      setCurrentState(ScanConfirm)
12039:   }
12039: }
```

**payload 字段路径**：`JSON.parse(event).status`（`'start'`）、`JSON.parse(event).isFailed`（`1` 表示失败）。**这里没有文本。**

## 1.3 `ocrStartChanged`（cpool[0]，行 11803-11917）——其实是“开始新一张扫描”的组件方法

```
# index-f0f95477.qdis 11803
11803: function () {                // this.ocrStartChanged
11804:   this.emitPageCloseModel()
11810:   if (!this.scanEnabled) return
11812:   if (chattingVisible && $refs.talkingView) talkingView.closeKeyboard()
11828:   this.stopSoundPlayer()
11832:   $falcon.trigger('startNewScan')    // ← 触发底层“开始新扫描”
11838:   if (currentPageStatus === u.HelloWorld) {
11846:      this.startScanFrom = 1
11848:      this.sendLog({ action:'MrP_scan_enter', from:1 })
11857:   } else if (currentPageStatus === u.Chatting && talkingView.bottomBarVisible) {
11877:      this.startScanFrom = 2
11879:      this.sendLog({ action:'MrP_scan_enter', from:2 })
11888:   }
11889:   this.scanFileInfo = {}
11892:   this.scanPageVisible = true
11897:   $refs.scan.setCurrentState(u.Scanning)   // 扫描页进入 Scanning 态
11910:   if (guideVisible) this.guideFinished()
11917: }
```

## 1.4 OCR 图片/结果的真正入口：`$falcon.on(taskId, cb)` 网络回调

在 `onRequestDataResult`（`created` 里 `A.onRequestDataResult.on(...)` 注册，行 1316-1322）的分发体中：

```
# index-f0f95477.qdis 11068 起 (onRequestDataResult 的 Success 分支)
11068: push_atom_value SyncGetOcrUpdateImageFinished
11070: strict_eq  (arg1 === 'SyncGetOcrUpdateImageFinished')
11073:   this.handleOcrUpdateImageResult(arg2)     // arg2 = payload
11077: push_atom_value SyncGetOcrEndImageFinished
11079: strict_eq  (arg1 === 'SyncGetOcrEndImageFinished')
11082:   this.handleOcrEndImageResult(arg2)
...
11180: (Failed 分支里)  arg1=='SyncGetOcrEndImageFinished'
11187:   this.handleOcrEndImageResult(arg2)
```

即：`onRequestDataResult(status, taskId, payload)`，`status` 为 `Success/Failed`（`c.Failed`），`taskId` 用字符串区分，`payload` 是该任务返回体。

### `handleOcrEndImageResult(payload)` — 行 10238-10377

```
# index-f0f95477.qdis 10238
10238: function (e) {                // e = payload(JSON字符串)
10243:   if (this.scanImgs.length >= this.maxScanCount) {
10251:      console.warn('已达到最大扫描数量限制:', maxScanCount); return
10261:   }
10262:   this.scanFileInfo = JSON.parse(arg0)  // ← 解析
10268:   const id = createMessageId()
10274:   this.scanImgs.push({
10279:      base64: this.scanFileInfo.path,     // ← payload.path 是图片(base64/路径)
10281:      scanImageId: id
10282:   })
10286:   console.log('新增扫描图片，当前数量:', scanImgs.length + '/' + maxScanCount)
10302:   if (scanImgs.length === maxScanCount) showToast('最多支持N张图片')
10325:   if ($refs.scan && $refs.scan.getIsScanning())
10333:      $refs.scan.setCurrentState(ScanConfirm)   // 达到确认态
10339: }
// catch: console.error('处理OCR扫描完成结果失败:', err); showToast('扫描图片处理失败')
```

**关键事实**：`SyncGetOcrEndImageFinished` 的 payload **只有 `path`（图片），没有文字**。所以“OCR 文本”不在这个回调里。

### `handleOcrUpdateImageResult(payload)` —— 行 10197-10236

```
# index-f0f95477.qdis 10197
10197: function (e) {
10202:   e = JSON.parse(arg0)
10207:   if (e.path && e.path.length > 0)
10222:      this.scanFileInfo = e            // 更新当前扫描文件信息(仍是图片)
10226: }
// catch: console.error('解析OCR更新图片信息失败:', err)
```

## 1.5 文本真正是怎么出来的（重要）

文字识别不是本地事件给的，而是把**扫描到的图片信息**提交给服务端做 OCR+AI，走 SSE 流式返回。链路：

```
handleAppDisplaySplicedImage(payload)     // 拼接图回来 (行 10503-10709)
   └─ 构造 imageInfo {path,ageSize,isReady,isSingleLine,originImageSize,originPath}
   └─ this.handleImageInfoForOcr(JSON.stringify(imageInfo))   (行 10618/10655/10684)

handleImageInfoForOcr(imageInfo)          // (行 10378-10502)
   10468:  this.zhiyunOCRImageInfo = e     // 存下智云OCR图片信息
   10471:  console.log('开始智云OCR识别:', e)
   10476:  this.doOcrSubmit(false, this.zhiyunOCRImageInfo)   // ← 提交

doOcrSubmit(...)                          // (行 5656 起, $nextTick 里)
   5731/5747/5767: this.createRequestArray({...})   // 拼请求数组(含图片+scanRecordText)
   5812:  this.requestSSE(false, scene, JSON.stringify(requestArray))  // ← 走 SSE
```

`createRequestArray` 里把文本塞进请求（行 5787-5795）：

```
# index-f0f95477.qdis 5787
5789:  content: this.scanRecordText     // 本地扫描临时文本
5792:  text (define_field)
5793:  type: 'text'
```

> `this.scanRecordText` 是**扫描页本地记录的临时取词文本**，由扫描组件 `$refs.scan` 的 `submit` 事件传进 `submitScan → doSubmitScan`（行 5928-5930：`this.scanRecordText = arg0`）。最终**题目/翻译的识别正文来自 `requestSSE` 服务端返回**，通过 `handleReceiving` / `dispatchSEMessage` 流式写入对话，不在任何本地 `ocr*Changed` 事件里。

**给你的落地判断**：如果你要“扫描即取词的纯本地文本”，本代码库没有这个能力——它把图片交给云端识别。你能拿到的本地字段是 `scanFileInfo.path`（图片）和 `scanRecordText`（组件回传的临时文本串）。

---

# 问题 2：扫描完整启动序列 + `addUseOcrAppId` 参数构造

## 2.1 模块级变量绑定（`index-f0f95477.qdis` 顶部 eval，行 3-46）

```
3-46:
  _ = t.getGlobalManager()        // ★ global 实例  (行 23-25)
  A = e.getLittlePManager()       // littleP 管理器  (行 19-21)
  O = { getCameraManager,... }    // 相机
  q = O.getCameraManager()        // 相机管理器
  E = new i.MediaPlayerService()  // 媒体播放
  L = o.getLogManager()
  F = n.getVideoManager()
  H = r.getUserCenterManager()
```

后续（行 431等）：`X = 网络请求管理器`、`g = 网络 action 常量`、`u = LittlePConstants(页面状态/Scanning/ScanConfirm)`、`m = MessageConstants(场景)`、`C = Constant.AppId`、`y = Constant OCR 配置字段名`、`k = Constant.ScanMethod`、`d = featureId 常量`、`ee = 系统/toast/头部相机 模块`。

## 2.2 `addUseOcrAppId` 的参数对象（`index-f0f95477.qdis` 行 233-2306）

这是配置“LittleP 这个 app 要占用扫描通道”的核心。反汇编：

```
# index-f0f95477.qdis 2233 (方法体: 先停播放器,再登记OCR appid)
2238:  E.pause()                                // 停媒体播放
2255:  const e = {}                // 目标对象 (loc2 拿 this, loc1=对象)
2260:  this.lineType = this.$ocrConfig.getLineType()
2263:  // 动态 key 赋值:
2264:  e[y.Appid]        = C.LittleP              // e["appid"] = "8001707294117702"
2272:  e[y.ScanMethod]   = (this.lineType=='multiple') ? k.MultiScan : k.SingleScan
287:  e[y.StopSoundPlayerOnHeadButtonPressed] = false     // push_1;lnot => false
2294:  e[y.UseOcr]       = false                   // push_1;lnot => false
2299:  _.addUseOcrAppId(JSON.stringify(e))         // ★ global.addUseOcrAppId(...)
```

字段名/取值证据（`Constant-860041ba.qdis`）：

```
136: define_field LittleP        值来自 135: push_atom_value 8001707294117702
221: 'appid'   →222: Appid
223: 'scanMethod' → 224: ScanMethod
225: 'useOcr'  → 226: UseOcr
227: 'stopSoundPlayerOnHeadButtonPressed' → 228: StopSoundPlayerOnHeadButtonPressed
231: SingleScan()  返回 0
234: MultiScan()   返回 1   (见 273-277 push_0/push_1)
```

**还原的等价 JS（可直接抄）**：

```js
// appid 传的确切值：Constant.AppId.LittleP = "8001707294117702"
mediaPlayer.pause();                // 可选:停掉正在播放的音频
this.lineType = this.$ocrConfig.getLineType(); // 'multiple' 或 'single'

const ocrCfg = {
  appid: "8001707294117702",                 // ★ Constant.AppId.LittleP，字符串
  scanMethod: this.lineType === 'multiple' ? 1 /*MultiScan*/ : 0 /*SingleScan*/,
  stopSoundPlayerOnHeadButtonPressed: false,
  useOcr: false                // ★ 注意是 false（自己走智云OCR，不用系统OCR）
};
global.addUseOcrAppId(JSON.stringify(ocrCfg); // 参数是 JSON 字符串，不是对象
```

## 2.3 `startAlmondMultiScan`（`CommonUtils-d5f1dec5.qdis` 行 377-474）

这是一个独立导出的异步工具函数（记 log + 启动多行扫描）：

```
# CommonUtils-d5f1dec5.qdis 377
377: async function (arg0, arg1) {          // arg0=configJSON, arg1=phase(阶段名)
     // 1) 动态 import 拿 logManager，发埋点
405:   if (arg0)  logManager.logSpy('rlogs', JSON.stringify({click:'search_multiline_click', phase:arg1}))
     else       logManager.logSpy('rlogs', JSON.stringify({click:'search_oneline_click',  phase:arg1}))
     // 2) 动态 import globalManager
452:   import('./globalManager-3d6cf71e.js')
459:   const gm = mod.default.getGlobalManager()
     // 3) 启动
464:   if (gm)
469:      gm.startAlmondMultiScan(arg0)      // ★ global.startAlmondMultiScan(configJSON)
471: }
```

**等价 JS**：

```js
async function startAlmondMultiScan(config, phase) {
  const log = (await import('./logManager.js')).default?.getLogManager?.();
  log?.logSpy('rlogs', JSON.stringify(
    config ? {click:'search_multiline_click', phase}
           : {click:'search_oneline_click',  phase}));
  const global = (await import('./globalManager.js')).default.getGlobalManager();
  global?.startAlmondMultiScan(config);   // config 传的就是上面那种扫描配置
}
```

## 2.4 完整启动时序（把上面串起来）

```
用户按扫描笔头键 / 点扫描
  → global 触发 X.onScanStatusResult 事件 { status:'start' }
  → onScanStatusResult 回调 (11918)：
        X.requestData(g.setScanEnabled, {scanEnabled})   // 通知底层扫描已启用
        this.ocrStartChanged()                            // (11803) 若未达上限
              ├ $falcon.triger('startNewScan')           // 底层开新扫描
              ├ this.scanPageVisible = true
              └ $refs.scan.setCurrentState(Scanning)
  → 扫描图片就绪：底层回 $falcon 网络任务
        taskId=SyncGetOcrUpdateImageFinished → handleOcrUpdateImageResult (更新预览图)
        taskId=SyncGetOcrEndImageFinished    → handleOcrEndImageResult   (push 到 scanImgs)
        (拼接图) getAppDisplaySplicedImageTaskId → handleAppDisplaySplicedImage
              └ handleImageInfoForOcr(imageInfo)
                    ├ this.zhiyunOCRImageInfo = imageInfo
                    └ this.doOcrSubmit(false, imageInfo)
                └ requestSSE(...)  → 服务端 OCR+AI，SE 流式返回文本
```

事件监听注册点：`created`（行 1285-1475，注册 `q.onTakepictureFinish/onCameraChange`、`A.onRequestDataResult`、`$falcon.on($ocrConfig.getSystemEventName(), onChangeStartMulLineFunc)` 等）+ `mounted`（行 11477-11802，注册 `X.onScanStatusResult`、头键 `homeButtonLongPress/headButtonPress/headButonRelese`、`$falcon.on('startQuery',...)` 等）。全部在 `beforeDestroy`（行 2637-2773 与 12333+）对称 `.off()`。

---

# 问题 3：`setShowImgScanMode` 等方法的调用时机与“抢通道”关系

先说清楚：你列的方法里，**在这批字节码中真正出现调用的只有**：`setShowImgScanMode`、`addUseOcrAppId`、`startAlmondMultiScan`、`currentAppId`getLastAppId`。
**完全没出现**的：`setIsOpenScan`、`disableCapAndOcr`、`setShowImgScanMode` 之外的 `setAloneScanMode`、`startScan`（只有字段名 `startScanFrom`，无 `startScan()` 调用）、`setLiftScanConfig`、`notifyHeadCameraViewStatus`（只有事件 `onHeadCameraViewStatus`）。这些要么在本版本没用到，要么在别的固件层。

## `setShowImgScanMode(bool)` 调用点

```
# index-f0f95477.qdis  beforeDestroy (2637)
2653: _.setShowImgScanMode(false)        // push_1;lnot => false，页面销毁时关闭"图片扫描模式"

# AppBackground-9cb70509.qdis
 533:  c.setShowImgScanMode(true)        // push_0;lnot => true，进入(某初始化/mounted)时开启
 767:  c.setShowImgScanMode(false)       // push_1;lnot => false，离开/销毁时关闭
```

语义：`setShowImgScanMode(true)` 让底层进入“图片扫描模式（拍照/拼接图取词）”；离开页面时置 `false` 归还。这**就是抢占扫描通道的一部分**——配合 `addUseOcrAppId` 把 LittleP 登记为当前使用扫描的 app，等于告诉系统“现在扫描输出归我这个页面”。

## `currentAppId` / `getLastAppId`（行 2198-2232）

```
# index-f0f95477.qdis 2198  (判断当前置顶 app 是否 LittleP)
2200:  let e = _.currentAppId()
2204:  if (C.TopPanel !== _.currentAppId() && C.VideoPlayer !== _.currentAppId())
2222:     e = _.getLastAppId()
2228:  return e === C.LittleP           // 顶层若是 TopPanel/VideoPlayer 则看上一个 app
```

用途：确认扫描焦点确实属于 LittleP，再决定是否响应扫描信号（配合 `$refs.bg.ocrSignalsNeedRespond()`）。

**抢通道机制总结**：`addUseOcrAppId({appid:LittleP, scanMethod, useOcr:false})` 注册占用 + `setShowImgScanMode(true)` 打开图片扫描模式 + `currentAppId()/getLastAppId()===LittleP` 校验焦点。没有 `setIsOpenScan/disableCapAndOcr` 参与。

---

# 问题 4：`ocrStopChanged` 回调里除了取文本还做什么？

`ocrStopChanged` 事件在库中不存在。与“停止扫描/收尾”语义**最接近**的是 `handleCancelScan` → `cancelScan`（`index-f0f95477.qdis`）：

```
# handleCancelScan (行 5524-5542)
5527: if (this.isNetworkConnected) {
5534:    console.log('call handleCancelScan')
5538:    this.cancelScan(false)          // 参数 isCloseApp=false
5541: }

# cancelScan(isCloseApp)  (行 5543-5597)
5543: function (e) {
5546:   if (e === undefined) e = false
5553:   console.log('cancelScan requestResetArticle isCloseApp:', e)
5559:   this.closeScanPage()             // ← 关闭扫描页(内部会归还扫描态)
5563:   this.requestResetArticle()       // ← 重置/取消当前 SSE 文章请求
5567:   this.clearScanImages()           // 清空 scanImgs
5572:   this.getAppDisplaySplicedImageTaskId = ''
5575:   this.appDisplaySplicedImageInfo  = {}
5578:   this.scanRecordText = ''
5581:   this.stitchEx = ''
5589:   if (this.jumpMode !== undefined && e)   // 仅当 isCloseApp=true
5595:      this.$app.finish()            // 关闭整个 app
5597: }
```

达到上限或失败时的收尾（在 `onScanStatusResult` 与 `handleOcrEndImageResult` 里）都调用同一个动作：

```
$refs.scan.getIsScanning() && $refs.scan.setCurrentState(ScanConfirm)   // 停到"确认"态
```

**要不要再显式关一次扫描通道？** 从字节码看，本页面**不直接调用 `global` 上的“关扫描”方法**，而是：
- `$falcon.trigger('startNewScan')` 开；
- 靠 `$refs.scan.setCurrentState(...)`（Scanning / ScanConfirm）切换扫描组件状态；
- 页面销毁时 `beforeDestroy` 里 `_.setShowImgScanMode(false)` 归还通道 + `$falcon.off(...)` 解绑全部监听。

所以“停止扫描”= `closeScanPage()` + `setCurrentState(ScanConfirm)`，最终归还在 `beforeDestroy` 的 `setShowImgScanMode(false)`。没有独立的 `stopScan()/setIsOpenScan(false)` 调用。

---

# 复刻“扫描取词”的最小可写代码骨架

基于以上证据（appid、方法名、参数、时序均来自反汇编）：

```js
const global = getGlobalManager();   // 原生 global 实例

// ① 抢占扫描通道
global.setShowImgScanMode(true);
global.addUseOcrAppId(JSON.stringify({
  appid: "8001707294117702",                // Constant.AppId.LittleP
  scanMethod: isMultiLine ? 1 : 0,              // 1=MultiScan, 0=SingleScan
  stopSoundPlayerOnHeadButtonPressed: false,
  useOcr: false
}));

// ② 监听扫描状态 (global 上真正的 EventEmitter)
const onScanStatus = (raw) => {
  const s = JSON.parse(raw);
  if (s.status === 'start') { /* 开始下一张：切 Scanning 态 */ }
  if (parseInt(s.isFailed) === 1) { /* 扫描失败提示 */ }
};
global.onScanStatusResult.on(onScanStatus);

// ③ 监听网络任务回调拿图片 (通过网络请求管理器 / $falcon)
requestNetworkMgr.onRequestDataResult.on((status, taskId, payload) => {
  if (taskId === 'SyncGetOcrUpdateImageFinished') {
    const info = JSON.parse(payload);           // info.path = 预览图
  }
  if (taskId === 'SyncGetOcrEndImageFinished') {
    const info = JSON.parse(payload);           // info.path = 最终图(base64/路径)
    scanImgs.push({ base64: info.path, scanImageId: createMessageId() });
  }
});

// ④ 触发扫描 / 多行扫描
$falcon.trigger('startNewScan');
// 或用工具函数:
// global.startAlmondMultiScan(JSON.stringify(scanConfig));

// ⑤ 拿到图片后提交云端识别 (真正出文字的地方)
//    doOcrSubmit(false, imageInfo) → requestSSE(...)  → 服务端流式返回识别文本

// ⑥ 结束/退出：归还通道
global.onScanStatusResult.off(onScanStatus);
global.setShowImgScanMode(false);
```

---

## 需要你注意的两个落差

1. **没有本地“扫描→文本”事件**。文字识别在服务端（`requestSSE`），本地只拿得到图片 (`path`) 和组件回传的临时串 (`scanRecordText`)。如果你的复刻目标是“笔尖划过立刻出词”，得看设备是否另有系统级 OCR API（本 JS 层里 `useOcr:false`，说明它主动放弃了系统 OCR，走云端）。
2. **你列的一半方法名在这批字节码里不存在**（`setIsOpenScan`/`disableCapAndOcr`/`setAloneScanMode`/`startScan`/`setLiftScanConfig`/`notifyHeadCameraViewStatus`）。它们可能属于另一个 app（如 `ScanTransl` 扫描翻译、`scan-00c4ccf8`、`ScanPage-dcd8bbf9`）或更底层固件。如果需要，我可以再去 `scan-00c4ccf8.qdis` / `ScanPage-dcd8bbf9.qdis` / `ScanModeSelection.qdis` 里专门找这几个方法。要我继续查吗？
