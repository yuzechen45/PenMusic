# 查 addUseOcrAppId 与 OCR 路由机制 (@general subagent)

*2026-07-06 19:58:09*

## 👤 You (19:58:09)

我在逆向一个词典笔（讯飞/科大 AIoT 平台，QuickJS 字节码反汇编成 .qdis 文件）的 OCR 扫描取词机制。

背景：原版小P应用（appid 8009900011112222）扫描取词工作正常。我在从零搭的 miniapp（appid 8001783248989431）里成功调用了原生模块 global 的 startAlmondMultiScan(0) 和 addUseOcrAppId(...)，方法都存在且调用无异常，但 OCR 扫描的文本结果通过 $falcon.on('ocrStopChanged'/'ocrResultChanged') 收不到回调——结果被系统查词功能截走了。

我怀疑：OCR 结果是按 currentAppId（当前应用ID）路由的，系统把结果发给了真正的当前应用（如系统查词），而不是我的 miniapp。addUseOcrAppId 里我传的 Appid 字段是 "LittleP"（功能枚举字符串），可能不对。

请在以下目录搜索并阅读相关 .qdis 反汇编文件，帮我搞清楚 OCR 结果的完整路由机制：

搜索目录：
- D:\project\dictpen\system\reverse\disasm\  （179个 .qdis 文件，原版小P反汇编）

重点搜索这些关键词/文件（用 grep 搜字符串常量和方法名）：
1. addUseOcrAppId —— 它的完整参数结构、被谁调用、调用时 Appid 字段实际传的值
2. startAlmondMultiScan / startScan —— 调用前后的完整上下文
3. currentAppId / onCurrentAppIdChanged / setCurrentAppId / getCurrentAppId —— 当前应用ID如何设置，OCR 结果如何按它路由
4. ocrStopChanged / ocrResultChanged / ocrCompleteChanged —— 这些事件的订阅方，谁在监听，handler 里怎么判断"这个结果是给我的"
5. globalManager-3d6cf71e.qdis 和 CommonUtils-d5f1dec5.qdis （已知含扫描相关代码）
6. index-f0f95477.qdis （已知 L2233-2306 有 addUseOcrAppId 逻辑）
7. indexPage.qdis （已知 L22651-22779 有 ocrStopChanged handler）
8. Appid 相关的枚举常量：LittleP、以及是否有 setCurrentAppId 之类把自己设为当前应用的调用

我需要你回答：
A. addUseOcrAppId 的完整参数对象结构（所有字段名和取值），特别是 Appid 字段到底该传什么——是功能枚举字符串（LittleP）还是 miniapp 的数字 appid？
B. 系统如何决定把 OCR 结果路由给哪个应用？是否需要先调用某个"把自己注册/设置为当前OCR使用者"的方法（比如 setCurrentAppId、addNewAppId、onAddNewAppId 对应的设置方法）？
C. ocrStopChanged/ocrResultChanged handler 内部的完整逻辑——它怎么判断该不该处理这个事件？（比如是否比对 currentAppId == 自己的 appid）
D. 原版小P从点扫描按钮到拿到 OCR 文本的完整调用链，按顺序列出每一步调用的方法名和关键参数。

请给出具体的文件名、行号、以及反汇编里的字符串常量证据。这是纯研究任务，不要修改任何文件。

## 🤖 Assistant (19:58:09)

我来系统地搜索和分析这些反汇编文件。先并行搜索关键词和定位重点文件。

ripgrep 执行失败，先确认目录结构和 ripgrep 可用性。

ripgrep 不可用（这是内置 grep/glob 工具失败的原因）。我用 PowerShell 的 Select-String 搜索。先定位重点文件并搜索关键词。

`addUseOcrAppId` 只在 index-f0f95477.qdis 出现，globalManager 文件只有 499 字节（很小）。没有 indexPage.qdis，但有 KnowLedgeChallengeIndexPage.qdis。先搜索全部关键词分布。

`ocrStopChanged/ocrResultChanged/ocrCompleteChanged` 三个事件名 0 匹配——说明真实事件名不同。同时 `indexPage.qdis` 不存在。我先建任务清单，再做宽泛的 OCR 相关搜索找出真实事件名。

真实事件名是 `ocrStartChanged`（不是 `ocrStopChanged`），另有 `OcrResult`、`OcrEndImageResult`、`OcrUpdateImageResult`。开始深入分析。先定位 `startAlmondMultiScan`、`addUseOcrAppId` 和事件订阅点。

关键修正：真实事件是 `ocrStartChanged`（不是 `ocrStopChanged`）。核心路由逻辑在 index-f0f95477.qdis 的 currentAppId(L2201-2216) 和 addUseOcrAppId(L2300) 相邻区域。深入阅读这几个关键区域。

核心逻辑已定位。L2233-2306 是 `addUseOcrAppId` 调用，L2198-2232 是一个关键的判断函数。现在要解析枚举 C/y/k/_ 的真实取值。批量搜索。

核心枚举定义在 Constant-860041ba.qdis。同时需要解析 `addUseOcrAppId` 参数对象里的字段枚举(`y`=字段名枚举、`k`=扫描方式枚举)以及 index 里 ocrStartChanged handler。

关键发现已浮现。Constant-860041ba.qdis 揭示了核心真相。继续验证枚举绑定、调用者和事件 handler。

解码进展顺利。Constant-86041ba.qdis 是关键：`Appid` 字段值取自 appid 数字枚举（`LittleP=8001707294117702`），而不是字符串 "LittleP"。现在验证 currentAppId 路由判断函数、OCR handler 主体、globalManager 原生桥、以及 AppBackground 里的 currentAppId 逻辑。

発現重要。`ocrSignalsNedRespond`（L95，define_method）——这正是"该不该响应这个OCR信号"的判断函数！而 L2198-2232 的匿名函数（含 currentAppId 三重比对 + getLastAppId LittleP 判断）很可能就是它的实现或核心。深入读取这些关键函数体。

核心机制已基本清晰。剩下几个关键点：解读 `ocrSignalsNedRespond`(cpool[12]) 函数体、L11040 附近的信号分发入口（谁调用 ocrSignalsNeedRespond），以及 doOcrSubmit。定位 fclosure8 cpool[12] 对应的函数体位置。

核心逻辑基本清晰。最后确认几处：`ocrSignalsNeedRespond` 的两个调用点(L1548, L11923)、它的函数体实现，以及 `doOcrSubmit`。

核心已完全清晰。现在阅读 `ocrSignalsNedRespond` 函数体（cpool[12]，对应 L2198-2232 那个匿名函数），以及 handleOcrEndImageResult / doOcrSubmit 的关键部分，确认结果如何交付。我先确认 L2198 匿名函数就是 ocrSignalsNeedRespond，并读 handleOcrEndImageResult 主体。

重大发现：`ocrSignalsNedRespond` 定义在 **AppBackground-9cb70509.qdis:48**（不是 index），而 L338-367 正是它的实现——三重 currentAppId 比对 + getLastAppId==LittleP。这就是 OCR 路由的核心判断。完整读取 AppBackground 的这个函数。

核心机制已经清晰。`ocrSignalsNeedRespond`(AppBackground:335-369) 就是路由闸门。还需确认三点：OCR 文本结果的实际交付通道（不是 ocrStopChanged）、handleOcrEndImageResult 的处理、以及那个 requestResultType 回调的注册点。

核心机制已完全清晰。做最后两处确认：`onRequestDataResult` 结果回调的注册点(L1316附近) 和 `ocrStartChanged` 触发扫描的函数体。

核心机制已完全清晰。做最后确认：确认 L2233 函数（调用 addUseOcrAppId）就是 `ocrStartChanged` handler，以及扫描命令如何通过 requestData 发给原生。

核心链路已经清楚。做最后一组确认：`handleOcrEndImageResult` 的函数体（OCR 最终文本如何交付），以及确认 L2233 就是 `ocrStartChanged` handler。

我已经收集到全部关键证据。下面给出完整分析。先纠正一个基础前提：**你监听的事件名 `ocrStopChanged`/`ocrResultChanged`/`ocrCompleteChanged` 在 179 个文件里全部 0 匹配**——小P根本不是靠这些事件收结果的。真实机制完全不同，下面详述。

---

## 核心数据结构：Constant-860041ba.qdis 是所有谜题的钥匙

这个文件定义了 5 组枚举（`index` 里 `C`/`y`/`k` 都从这里 import，见 index L2 `requires` 第 11 项 `./Constant-860041ba.js`）：

**(1) appid 数字枚举**（Constant L4-191，第一个 object → 对应 index 里的 `C`）：
```
LittleP      = 8001707294117702   (L135-136)
TopPanel     = 808022250178405   (L25-26)
VideoPlayer  = 8001661999525016   (L65-66)
... 共90+ 个应用
```
关键：`LittleP` 是一个**数字 appid 字符串**，不是功能名。

**(4) addUseOcrAppId 的字段名枚举**（Constant L220-229，`put_var_ref3` → index 里的 `y`）：
```
Appid                = "appid"                (L221-222)
ScanMethod                           = "scanMethod"                         (L223-224)
UseOcr                               = "useOcr"                             (L225-226)
StopSoundPlayerOnHeadButtonPressed   = "stopSoundPlayerOnHeadButtonPressed" (L227-228)
```

**(5) 扫描方式枚举**（Constant L230-235，`put_var_ref r` → index 里的 `k`）：
```
SingleScan = 0   (cpool[12] → push_0, L273-275)
MultiScan  = 1   (cpool[13] → push_1, L276-278)
```

---

## A. addUseOcrAppId 的完整参数结构

证据在 **index-f0f95477.qdis L2233-2306**（这是 `ocrStartChanged` 的 handler，稍后 D 会说明）。逐条反汇编还原：

```javascript
// L2255-2260
this.lineType = this.$ocrConfig.getLineType();
// L2261 object → e = {}
let e = {};
// L2263-2269: e[y.Appid] = C.LittleP
e["appid"] = 8001707294117702;                // ← 数字 appid！
// L2270-2284: 三元判断
e["scanMethod"] = (this.lineType === "multiple")
    ? k.MultiScan   // 1
    : k.SingleScan; // 0
// L2285-2291: push_1 lnot = false
e["stopSoundPlayerOnHeadButtonPressed"] = false;
// L2292-2298: push_1 lnot = false
e["useOcr"] = false;
// L2299-2305
_.addUseOcrAppId(JSON.stringify(e));   // _ = globalManager (native 'global')
```

**答案 A：`Appid` 字段传的是数字 appid 字符串（`C.LittleP` = `"8001707294117702"`），绝不是功能枚举字符串 `"LittleP"`。** 你传 `"LittleP"` 是错的。完整对象结构：

```json
{
  "appid": "8001707294117702",
  "scanMethod": 0,
  "stopSoundPlayerOnHeadButtonPressed": false,
  "useOcr": false
}
```

整个对象经 `JSON.stringify` 后作为**单个字符串参数**传入。注意 `useOcr: false` 这个反直觉的取值——字段名叫 UseOcr 但传的是 false。

对你的 miniapp：`appid` 应传 `"8001783248989431"`（你自己的数字 appid），既不是 `"LittleP"`，也不是 `LittleP` 对应的 `8001707294117702`。

---

## B. 系统如何路由 OCR 结果 — currentAppId 机制

路由闸门是方法 `ocrSignalsNeedRespond`。它在两处定义（AppBackground 组件和 index 主组件各一份，逻辑一致）。看 **AppBackground-9cb70509.qdis L335-369**（index 版在 L2198-2232，完全相同）：

```javascript
function ocrSignalsNeedRespond() {
    let e = c.currentAppId();                // c = globalManager (native 'global')
    // L341-358: 如果当前不是被 TopPanel/VideoPlayer 遮挡
    if (i.TopPanel !== c.currentAppId()
        && i.VideoPlayer !== c.currentAppId()) {
        // e 保持 = currentAppId
    } else {
        e = c.getLastAppId();                // 被顶部面板/视频遮挡时取上一个 appid
    }
    return e === i.LittleP;                       // ← 只有等于自己的 appid 才返回 true
}
```

`c`（globalManager）是原生 `global` 模块的封装——见 **globalManager-3d6cf71e.qdis** `requires: ['global']`，它只是 `new Global()` 后暴露 `getGlobalManager()`。所以 `currentAppId()` / `getLastAppId()` 都是**原生方法**，由系统维护"当前前台活跃应用是谁"。

搜索证实：**全库没有 `setCurrentAppId`/`getCurrentAppId`/`addNewAppId` 这些 JS 方法**（0 匹配）。`currentAppId` 只在 index(3) 和 AppBackground(3) 里被**读取**，从不被 JS 设置。结论：

**答案 B：OCR 结果由原生层按 `currentAppId`（当前前台应用）路由。你无法用 JS 把自己"设为当前应用"——它是系统根据哪个 miniapp 在前台自动决定的。`addUseOcrAppId` 只是向原生注册"我这个 appid 要接收 OCR"，是必要条件但不充分；最终还要 `currentAppId`（或被遮挡时的 `getLastAppId`）等于你的 appid，结果才会发给你。**

你现在"结果被系统查词截走"，正是因为原生的 `currentAppId` 指向系统查词/其它应用，而不是你的 miniapp（8001783248989431）。

---

## C. handler 内部如何判断"这个结果是给我的"

真正的入口不是你想的事件，而是两条链，全都以 `ocrSignalsNeedRespond()` 为门禁：

**门禁点 1 — onScanStatusResult**（index L11918-11927）：
```javascript
function onScanStatusResult(arg0) {   // fclosure cpool[1]，在 mounted L11488 注册到 X.onScanStatusResult
    let e;
    if (!this.$refs.bg.ocrSignalsNeedRespond()) return;   // ← L11922-11927 不是给我的，直接 return
    e = JSON.parse(arg0);
    if (e.status === "start") { ... 触发 ocrStartChanged ... }  // L11933-11970
}
```
`this.$refs.bg` 就是 AppBackground 组件，`ocrSignalsNeedRespond` 返回 false 就在 L11927 直接 `return_undef`——这就是你收不到结果的确切代码位置对应的机制。

**门禁点 2 — enableHandwriten 分支**（index L1529-1569）：
```javascript
function(e, t) {
    ...
    if (t && e !== C.TopPanel) {           // L1540-1543
        if (this.ocrSignalsNeedRespond()) { // L1547-1550
            A.requestData({...enableHandwritten}); // 是我的 → 启用
        } else {
            this.$emit("cancelScan");       // L1558-1561 不是我的 → 取消扫描
            A.requestData({...disableHandwritten});
        }
    }
}
```

**答案 C：handler 不比对事件内容里的 appid，而是调用 `ocrSignalsNeedRespond()`，该函数内部拿原生 `currentAppId()`/`getLastAppId()` 和硬编码的自身 appid（小P 里是 `LittleP`=8001707294117702）做 `===` 比较。返回 false 时函数直接 return，结果被丢弃。** 你的 miniapp 若照抄，需把这里的 `LittleP` 换成你自己的 appid，但前提仍是原生 `currentAppId` 得是你。

---

## D. 完整调用链（点扫描按钮 → 拿到 OCR 文本）

按顺序，附文件行号：

**挂载期注册回调**（index mounted，L1290-1345 与 L11477-11540）：
1. `q.onTakepictureFinish.on(...)` (L1302) — 拍照完成
2. `A.onRequestDataResult.on(this.onRequestDataResult)` (L1317-1322) — **OCR 结果总回调**，`A`=littlePManager
3. `X.onScanStatusResult.on(this.onScanStatusResult)` (L11489-11494) — 扫描状态回调（门禁点1）
4. `$falcon.on("startQuery", ...)` (L11531-11536)

**扫描触发链**：
5. 用户扫描 → 原生发 `onScanStatusResult`，payload `{status:"start"}`
6. `onScanStatusResult`：先过 `ocrSignalsNeedRespond()` 门禁 (L11922)；通过后若 `scanImgs.length < maxScanCount` → 调 `this.ocrStartChanged()` (L11968-11970)
7. **`ocrStartChanged` handler**（index L2233-2306，即 A 节那段）：构建 `{appid, scanMethod, useOcr, stopSoundPlayerOnHeadButtonPressed}` → `globalManager.addUseOcrAppId(JSON.stringify(...))` (L2300)。这一步告诉原生"把 OCR 结果发给 appid=LittleP"
8. OCR 拼图完成后 → `doOcrSubmit(false, zhiyunOCRImageInfo)` (L10476)，`console.log("开始智云OCR识别:")` (L10471)

**结果返回链**：
9. 原生完成识别 → 触发 `onRequestDataResult(requestResultType, taskId, response)` (index L11015)
10. `if (c.OK === requestResultType)` (L11029-11031) 且 `requestResultType === "SyncGetOcrEndImageFinished"` (L11077-11079) → `this.handleOcrEndImageResult(response)` (L11082)
    - 中间态 `"SyncGetOcrUpdateImageFinished"` → `handleOcrUpdateImageResult` (L11068-11073)
11. `handleOcrEndImageResult` 拿到最终 OCR 文本并渲染

原生命令常量在 **LittlePConstants-b277d123.qdis**：`local/interface/getOcrEndImage`(L304)、`local/interface/getOcrImage`(L301)、`local/interface/setScanEnabled`(L328)、`local/interface/enableHandwritten`(L289) 等。结果类型字符串 `SyncGetOcrEndImageFinished` / `SyncGetOcrUpdateImageFinished` 在 index L11033-11034、L11068、L11077、L11180。

`startAlmondMultiScan` 在 **CommonUtils-d5f1dec5.qdis** 的 `ocrScanModeSwitch`(L14) 里：动态 `import('./globalManager')` → `getGlobalManager()` → `a.startAlmondMultiScan(arg0)` (L469)。它属于底层多行扫描启动，不在词典查词主链的每步里。

---

## 针对你问题的结论

三个独立错误叠加导致收不到结果：

1. **事件名全错**：`ocrStopChanged`/`ocrResultChanged`/`ocrCompleteChanged` 在整个固件反汇编里不存在。真实通道是原生 `littlePManager.onRequestDataResult` 回调（判 `requestResultType === "SyncGetOcrEndImageFinished"`）+ `onScanStatusResult`，不是 `$falcon.on(...)`。

2. **Appid 字段值错**：应传数字 appid 字符串（你的是 `"8001783248989431"`），你传的 `"LittleP"` 是功能枚举名，原生认不出。

3. **路由根因（最关键）**：OCR 结果按原生 `currentAppId` 路由，`ocrSignalsNedRespond` 用 `currentAppId()/getLastAppId() === 自身appid` 决定是否处理。没有任何 JS API 能把 `currentAppId` 设成你自己——它由系统按前台应用决定。系统查词能截走，说明在原生眼里当前应用是查词而非你的 miniapp。**光调 `addUseOcrAppId` 注册还不够，你的 miniapp 必须是原生认定的 currentAppId。** 这很可能受限于 miniapp 的注册类型/权限（小P 是系统级预置应用，能占据 currentAppId），而普通 miniapp 未必能进入这个路由。建议下一步逆向原生 `global` 模块（QuickJS 之外的 native 层）确认 `currentAppId` 的设置条件，或核对你的 miniapp 是否被授予了与小P同级的 OCR 前台权限。

全程未修改任何文件。
