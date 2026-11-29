# 逆向压制查词页的开关 (@general subagent)

*2026-07-06 22:25:54*

## 👤 You (22:25:54)

我在逆向有道词典笔(Y02-1)的固件字节码，目标是找到"压制系统查词页弹出"的开关方法。

背景：设备有本地OCR引擎。笔尖扫一行字，系统本地OCR识别出文字后，通过 global 实例的 EventEmitter 属性 `ocrStopChanged`/`ocrCompleteChanged`/`ocrResultChanged` 广播文字。但同时系统默认把扫描当"查词(isLookup=true)"，会弹出系统查词UI页面。

日志关键证据：
```
[YOCRMANAGER] onScanFinish==getLookupWordContextModule()->currentAppId==:8001783248989431
[YOCRMANAGER] onScanFinish==isLookup===true===before,headAppid=8001783248989431
[YOCRMANAGER] onScanFinish==isLookUp==0==isScanPoem==1
[YCapture] paragraphsOCRNotLowMemory realPic=YOCRMANAGER->m_isShowImgMode=1
```

global 实例(new Global())的原型链上有这些相关方法(depth=1)：
setCurrentAppId, setNavToAppId, currentAppId, getLastAppId, getPreviousAppId,
startAlmondMultiScan, getRealMultiScan, addUseOcrAppId, getUseOcrAppIds, deleteUseOcrAppId,
startScan, setShowImgScanMode, setAloneScanMode, setIsOpenScan, disableCapAndOcr,
setLiftScanConfig, getLiftScanConfig, isRestartScan, notifyHeadCameraViewStatus,
setBagMode, getBagMode, setShowImgScanMode

需要你做的事：
1. 在 D:/project/dictpen/system/reverse/disasm/ 目录下(179个.qdis反汇编文件，这是小P老师app)，搜索这些方法的**调用点**：addUseOcrAppId, setIsOpenScan, disableCapAndOcr, setShowImgScanMode, setAloneScanMode, deleteUseOcrAppId, setLiftScanConfig。找到小P是在什么时机、用什么参数调用它们的。

2. 在 D:/project/dictpen/system/reverse/dict_dump/ 目录下(有道词典app的反汇编，含 scantransl.qdis, ScanTranslIndex-c845d709.qdis, ScanTranslApolloIndex-b2fd5ab5.qdis, index.qdis, RequestNetwork-4ddec0ab.qdis, universalScanManager-69fe3d9a.qdis, globalManager-3d6cf71e.qdis)，搜索同样这些方法的调用点。有道词典的扫描翻译(ScanTransl)是怎么防止查词页乱弹的。

3. 重点回答：
   - `addUseOcrAppId` 传入的配置对象里，除了 appid/scanMethod/useOcr/stopSoundPlayerOnHeadButtonPressed 还有哪些字段？特别是有没有和 "isLookup" / "lookup" / "scanType" / "poem" 相关的字段？完整列出所有见过的字段名和取值。
   - `setIsOpenScan`、`disableCapAndOcr`、`setShowImgScanMode`、`setAloneScanMode` 各自的调用参数和时机是什么？
   - 有没有一个方法能明确地"关闭系统默认查词行为"，让扫描结果只广播不弹查词UI？

请用 grep 搜索 .qdis 文件里的 push_atom_value 和方法名。反汇编格式示例：
```
get_field2 addUseOcrAppId
push_atom_value {配置字符串}
call_method n=1
```

只做只读分析，不修改任何文件。给我详细的证据(文件名+行号+反汇编片段)和结论。

## 🤖 Assistant (22:25:54)

我来分析这个逆向任务。先规划任务并开始搜索。

开始系统性搜索。先建立任务清单。

主要文件是 `index-f0f95477.qdis`。让我详细查看调用点。

让我查看这些调用点的上下文。

让我往前看这个函数的开头，理解配置对象 `e` 的完整构造。

小P 的 `addUseOcrAppId` 配置对象字段已清晰。现在看字段名常量 `y` 和 `k` 的定义，同时并行搜索 dict_dump 目录（有道词典）。

发现 `lookupWordManager-296ecb02.qdis` 文件很关键。让我并行搜索：小P字段常量定义、dict_dump的调用点。

有道词典的两个 `addUseOcrAppId` 调用点在 index.qdis。让我详细查看，同时看小P的 scanType 上下文。

有道词典的 addUseOcrAppId 只传了 `Appid` 和 `ScanMethod` 两字段（比小P少）。现在看关键的 `lookupWordManager`（查词管理器）和小P的 scanType 上下文。

lookupWordManager 只是个瘦封装。现在看小P的 scanType 上下文（5622附近），以及 setShowImgScanMode 的调用点。

现在我理解了 setShowImgScanMode 的两处调用（true=进入拍照模式，false=退出）。scanType 是有道自己的字段(slide/click)，与系统无关。

让我搜索关键：小P字段常量 `y` 和 `k` 的真实定义（配置对象键名可能是自定义常量），以及有道 ScanTransl 里如何防止查词，还有 `isLookup`/`lookup`/`disableCapAndOcr`/`setIsOpenScan` 相关。

发现关键文件 `lookupServiceManager-519da155.qdis`。这是查词服务管理器。让我查看它的核心逻辑，特别是 `setIsNotFirstEnterDictPage`、`continueLookUp`、`otherAppIndexLookup` 等。同时搜索 `addUseOcrAppId` 常量对象定义。

找到常量文件 `Constant-860041ba.qdis`。让我查看这些常量的完整定义，这是理解配置对象字段的关键。

配置对象确认只有4字段：`appid`, `scanMethod`, `useOcr`, `stopSoundPlayerOnHeadButtonPressed`。**没有** isLookup/lookup/poem/scanType 字段。SingleScan=0, MultiScan=1。

现在看有道的 universalScanManager 和 globalManager 如何控制查词，以及 lookupServiceManager 的核心逻辑。

universalScanManager 是走独立 IPC 服务(falcon://8001684209830578/universalscan)。现在看有道 ScanTransl 的核心 setCurrentAppId/startAlmondMultiScan 调用，以及 index.qdis 里addUseOcrAppId 前后的 setCurrentAppId 逻辑。

关键发现！有道 index.qdis 在 addUseOcrAppId 之后紧接着调用 `setCurrentAppId(ScanTransl)`（3133行）。这就是接管扫描的核心。让我看 `clearScanMode` 和有道进入/退出ScanTransl页的完整时序，以及 setCurrentAppId 附近逻辑。

现在看有道 `clearScanMode` 的具体实现（在 globalManager 或 scantransl 里定义），以及有道扫描完成后如何处理 OCR 广播。搜索 clearScanMode 定义和 ocr相关。

发现关键点：有道用 `getUseOcrAppIds` 读取列表，并配合 `$falcon.env.custom.scanNavToApp`。让我看这段完整逻辑（2100-2200），这可能就是"决定扫描导航到哪个app"的核心。

巨大发现！`ocrStartDefaultBehavior`（829行）是关键方法——"OCR开始时的默认行为"。这正是控制查词页弹出的开关。它传入 `arg0` 和 `false`。让我全库搜索这个方法，看它是全局实例方法还是页面方法，以及它的定义。

`ocrStartDefaultBehavior` 是有道自己的方法（定义在有道 index.qdis:104），不是系统 global 方法。它是有道 App 内部对"OCR开始默认行为"的处理。让我看它的完整定义，以及 delayNavToOtherAp 的定义——这两个揭示了有道如何决定"扫描后导航/查词"。

有道 ScanTransl 页面的方法清单非常有启发性。关键方法：`ocrStartChanged`, `ocrStopChanged`, `ocrStartDefaultBehavior`, `parseNavToJsonLookup`, `otherAppNavToLookup`, `changeNavTo`, `onCurrentAppIdChanged`。

让我读取 `ocrStartChanged` 和 `ocrStartDefaultBehavior` 的完整函数体，这是理解有道防弹查词逻辑的核心。先定位这些函数在文件里的实际字节码位置。

现在读 `ocrStartChanged`（1897附近）和 `parseNavToJsonLookup`（4145附近）以及 `changeNavTo`（4046附近）的完整实现。这三个揭示了有道如何处理 OCR 事件并决定是否弹查词。

这是 `ocrStartChanged` 处理器——按 appId 白名单决定是否接管。现在读 `parseNavToJsonLookup`、`otherAppNavToLookup` 的函数体（3500-3800区域），以及 changeNavTo 相关。

现在我对整体机制已经理解得很清楚了。让我再确认两个关键点：小P 的 `startScan`/`setShowImgScanMode` 调用时机（AppBackground），以及小P的 addUseOcrAppId 是在什么函数上下文（提问小P的相机模式）。已经看到足够证据了。让我快速核对 AppBackground 的 setShowImgScanMode 调用。

已收集足够证据。现在看有道的 `changeNavTo` 和 `setCurrentAppId`/`setNavToAppId` 的更多线索，以及全库搜 `setNavToAppId`/`navTo` 确认导航控制方法。

让我看 index.qdis:1120 附近的 scanNavToApp 用法，这是有道读取"扫描导航目标app"配置的地方。

我已收集到充分证据。让我最后确认小P的 startScan (startScanFrom) 和 addUseOcrAppId 所在函数的触发场景，以及 `disableCapAndOcr` 是否在系统层。已足够，现在综合分析。

---

# 逆向分析报告：有道词典笔查词页弹出机制

## 一、核心结论（先说答案）

系统 `global` 实例上**没有**独立的"关闭查词"开关字段。你日志里看到的 `isLookup=true` 是系统的**默认扫描行为**——当 `currentAppId` 停留在系统查词 App 时，系统 OCR 扫完一行就默认走查词流程并弹 UI。

**压制查词页弹出的真正机制有两条，二选一或组合：**

1. **`setCurrentAppId(自己的appid)` — 把"当前扫描归属"抢到自己名下**（有道 ScanTransl 用的就是这招，见 `dict_dump/index.qdis:3133`）。系统 `onScanFinish` 里的 `currentAppId` 一旦不是查词 App，就不会弹系统查词页。
2. **`addUseOcrAppId({appid, scanMethod, useOcr:true, ...})` —— 把自己注册进"接管 OCR 的 App 白名单"**，让系统把 OCR 结果通过事件广播给你，而不是自己消费去查词。

这两个是配套使用的。**没有**一个叫 `disableLookup` / `setIsLookup(false)` 的字段——`addUseOcrAppId` 的配置对象里也**不存在** `isLookup`/`lookup`/`scanType`/`poem` 字段（下面有铁证）。

---

## 二、`addUseOcrAppId` 配置对象的完整字段（铁证）

配置对象的键名常量定义在 `disasm/Constant-86041ba.qdis:220-235`：

```
220:    1032: object
221:    1033: push_atom_value appid                ← 键名 "appid"
222:    1038: define_field Appid
223:    1043: push_atom_value scanMethod                         ← 键名 "scanMethod"
224:    1048: define_field ScanMethod
225:    1053: push_atom_value useOcr                             ← 键名 "useOcr"
226:    1058: define_field UseOcr
227:    1063: push_atom_value stopSoundPlayerOnHeadButtonPressed ← 键名 "stopSoundPlayerOnHeadButtonPressed"
228:    1068: define_field StopSoundPlayerOnHeadButtonPressed
229:    1073: put_var_ref3
230:    1074: object
231:    1075: fclosure8 cpool[12]
232:    1077: define_method SingleScan      ← 返回 0 (见 273-274: push_0)
233:    1083: fclosure8 cpool[13]
234:    1085: define_method MultiScan       ← 返回 1 (见 276-277: push_1)
```

配置对象**总共只有 4 个字段**，全部键名：

| 字段键名 | 常量引用 | 含义 | 取值 |
|---|---|---|
| `appid` | `Appid` | 注册的 App ID | 字符串，如 `LittleP`/`ScanTransl` |
| `scanMethod` | `ScanMethod` | 单行/多行扫描 | `SingleScan=0` 或 `MultiScan=1` |
| `useOcr` | `UseOcr` | 是否接管 OCR | true |
| `stopSoundPlayerOnHeadButtonPressed` | `StopSoundPlayerOnHeadButtonPressed` | 按笔头键时停止播放器 | true/false |

**结论：没有 `isLookup`、`lookup`、`scanType`、`poem` 任何字段。** 全库搜 `isLookup`/`lookup` 只在 `lookupServiceManager-519da155.qdis`（查词服务 IPC 代理）里出现，是日志字符串和 IPC 方法名，不是 `addUseOcrAppId` 的字段。你日志里的 `isLookup`/`isScanPoem` 是系统 `YOCRMANAGER`（native 层）内部状态，JS 层配置控制不到它，只能通过"归属权"绕开。

---

## 三、小P（little-p app）如何调用这些方法

### 3.1 `addUseOcrAppId` — `disasm/index-f0f95477.qdis:2233-2306`

这是"提问小P"进入相机/OCR 模式的函数。配置对象 `e` 用 `put_array_el` 逐字段构造后传入：

```
2264: get_field Appid            → 值 = C.LittleP          (键 appid)
2271: get_field ScanMethod       → 键 scanMethod
2275: get_field lineType (来自 $ocrConfig.getLineType())
2277: strict_eq "multiple"       → 若多行则 MultiScan 否则 SingleScan
2287: get_field StopSoundPlayerOnHeadButtonPressed → push_1 lnot = true
2294: get_field UseOcr           → push_1 lnot = true
2300: get_field2 addUseOcrAppId
2302: JSON.stringify(e)          ← 注意：整个配置对象被 JSON.stringify 后传入
2304: call_method n=1
```

**时机**：小P 在准备接管相机做 OCR（提问场景）时注册自己。参数 `{appid:LittleP, scanMethod:动态(单/多行), useOcr:true, stopSoundPlayerOnHeadButtonPressed:true}`。注意值全部经 `JSON.stringify` 序列化再传给 native。

### 3.2 `setShowImgScanMode` —— 两处调用

**开启（true）** `disasm/index-f0f95477.qdis:1459-1464`：
```
1460: get_field2 setShowImgScanMode
1461: push_0
1462: lnot                → true
1463: call_method n=1
```
上下文是页面 mounted/进入拍照识别流程时（前面在读 `chatSource` storage、`requestData`）。开启"显示图像扫描模式"。

**关闭（false）** `disasm/index-f0f95477.qdis:2653-2658`：
```
2654: get_field2 setShowImgScanMode
2655: push_1
2656: lnot                → false
2657: call_method n=1
```
上下文是清理函数（清 `delayCheckParentControlledTimer`、`off` 各种相机回调、`setCurentAssistantStep(AS_ASTip)`），即**退出该模式时关闭**。

`AppBackground-9cb70509.qdis:532-536` 也有一处 `setShowImgScanMode(false)`，在页面 `pageShowing` 前，逻辑同上（退出图像扫描态）。

对应你日志里的 `m_isShowImgMode=1` —— 这就是 `setShowImgScanMode(true)` 打开的位。

### 3.3 小P 未使用的方法

`setIsOpenScan`、`disableCapAndOcr`、`setAloneScanMode`、`deleteUseOcrAppId`、`setLiftScanConfig` 在整个 `disasm/` 179 个文件里**零调用**。小P 只用 `addUseOcrAppId` + `setShowImgScanMode` + `setCurrentAppId` 组合。

---

## 四、有道词典 ScanTransl 如何防止查词页乱弹（核心答案）

有道用的是"**抢占 currentAppId + 注册 OCR 白名单 + 自己接管导航**"三件套，全在 `dict_dump/index.qdis`。

### 4.1 进入 ScanTransl 时：注册 + 抢占（`dict_dump/index.qdis:3072-3137`）

```
3091: get_field Appid            → 键 appid
3094: get_field ScanTransl       → 值 = ScanTransl 的 appid
3098: get_field ScanMethod       → 键 scanMethod
3103: MultiScan / 3106: SingleScan  ← 按 multiScan_scantrans 配置选
3110: get_field2 addUseOcrAppId
3112: JSON.stringify(t)          ← 只放了 appid + scanMethod 两个字段！
3114: call_method n=1

3120: put_field clickClose       → false
3124: put_field isPageActive     → true
3126: setShakeSourcePage(scanAndTranslPageMode)

3133: get_field2 setCurentAppId ← 关键！
3135: get_field ScanTransl
3136: call_method n=1            → setCurrentAppId(ScanTransl)
```

**注意对比**：有道的 `addUseOcrAppId` 配置对象**只放了 `appid` 和 `scanMethod` 两个字段**（`3091-3108`），连 `useOcr`、`stopSoundPlayerOnHeadButtonPressed` 都没传，说明这两个字段是可选的（native 侧有默认值）。

**紧接着调用 `setCurrentAppId(ScanTransl)` 就是防止系统查词页弹出的关键动作**——把"当前 App"从系统查词页改成自己，之后系统 OCR 扫完不再弹默认查词 UI，因为归属权已经是 ScanTransl 了。

### 4.2 OCR 事件监听：白名单过滤（`ocrStartChanged`，`dict_dump/index.qdis:1893-1973`）

有道监听系统 `ocrStartChanged` 事件后，先按 `currentAppId` / `getLastAppId` 做白名单判断：

```
1897: push_atom_value homeindex===this.ocrStartChanged+appid=  ← 日志
1932-1944: 判断 appid 是否 8001652263736380 / EasayChecker / TextBook
1974-1998: 判断 AIReading / LittleP / Reciter / Translator / ChineseArticle...
```

对**不属于自己**的 appid（一长串系统 App 白名单），执行 `disconnectSignals(true)`（`1971`）主动断开信号，避免误接管；对属于自己的场景才处理。

### 4.3 OCR 完成后自己决定导航：`ocrStartDefaultBehavior`（`dict_dump/index.qdis:2062-2169`）

这是有道 App **自己实现**的方法（不是系统 global 方法，定义在 `dict_dump/index.qdis:104: define_method ocrStartDefaultBehavior`）。它读取系统配置 `$falcon.env.custom.scanNavToAp`（`2093`）决定扫描结果导航到哪个 App：

```
2084: get_field2 getUseOcrAppIds  → 读系统 OCR 白名单列表
2087: JSON.parse                → 白名单是 JSON 字符串
2093: get_field scanNavToApp      → $falcon.env.custom.scanNavToApp
2101-2104: 判断 scanNavToApp !== ScanTransl
2162: get_field2 delayNavToOtherApp  → 延迟导航到别的 App
2169: get_field2 ocrStartDefaultBehavior(arg0, false)
```

也就是说：**系统提供 `getUseOcrAppIds` + `$falcon.env.custom.scanNavToApp` 两个数据源，App 自己读取后决定"这次扫描要不要弹查词、导航去哪"**。

### 4.4 退出时清理：`clearScanMode`（`dict_dump/scantransl.qdis:184` 定义，`index.qdis:3033` 调用）

离开 ScanTransl 页时调用 `clearScanMode()` 恢复系统默认扫描状态（`scantransl.qdis:2457, 2513, 3084`）。

有道的 `otherAppNavToLookup`（`3572-3626`）走的是 `lookupWord` 模块的 `otherAppIndexLookup` — 这是**有道自己主动发起查词**时才调，与系统默认弹窗是两回事。

---

## 五、直接回答你的三个重点问题

**Q1：`addUseOcrAppId` 配置对象除 appid/scanMethod/useOcr/stopSoundPlayerOnHeadButtonPressed 还有别的字段吗？有没有 isLookup/lookup/scanType/poem？**

没有。`Constant-860041ba.qdis:220-228` 铁证：配置对象常量定义只有这 4 个键，别无其他。全库搜 `isLookup`/`lookup`/`poem`/`scanType` 均不属于此配置对象（`scanType` 是有道自己 imageConfig 里的 slide/click 值，见 `disasm/index-f0f95477.qdis:5636-5639`，与系统无关）。`isLookup`/`isScanPoem` 是 native `YOCRMANAGER` 内部状态，JS 配置层无此字段。

**Q2：`setIsOpenScan`/`disableCapAndOcr`/`setShowImgScanMode`/`setAloneScanMode` 各自参数和时机？**

- `setShowImgScanMode(bool)`：**进入**图像扫描/OCR 相机模式时传 `true`（`disasm/index-f0f95477.qdis:1460`），**退出/清理**时传 `false`（`:2654`，`AppBackground:533`）。对应日志 `m_isShowImgMode=1`。
- `setIsOpenScan`、`disableCapAndOcr`、`setAloneScanMode`：**小P 和有道两个 App 都从未调用**（全库零命中）。它们在原型链上存在，但当前分析的这两个 App 没用。`disableCapAndOcr`（禁用拍摄+OCR）从命名看是"彻底关闭扫描能力"的开关，但没有调用样本可佐证时机。

**Q3：有没有方法能明确"关闭系统默认查词、只广播不弹 UI"？**

没有单一的"关查词开关"。可行方案是**复刻有道的做法**：

1. 进入你的场景时 `global.addUseOcrAppId(JSON.stringify({appid: 你的appid, scanMethod: 0或1}))` 把自己注册进 OCR 接管白名单（`useOcr` 可选传 true）。
2. **紧接着 `global.setCurrentAppId(你的appid)`** — 这是关键，把扫描归属从系统查词页抢过来。之后 native `onScanFinish` 里的 `currentAppId` 不再是查词 App，系统就不会弹默认查词 UI（对照你日志 `currentAppId==:8001783248989431` 正是查词 App 在占位）。
3. 自己监听 `ocrStopChanged`/`ocrCompleteChanged`/`ocrResultChanged` 事件拿到广播文字，自行处理，不触发查词。
4. 退出时调用等价于有道 `clearScanMode` 的恢复逻辑（`deleteUseOcrAppId` + 把 `currentAppId` 交还系统），否则会一直占用。

补充：系统还提供 `getUseOcrAppIds`（读白名单）和配置项 `$falcon.env.custom.scanNavToApp`（扫描默认导航目标 App），有道 App 靠读这两个来自主决定导航，而不是让系统默认弹查词。如果你能改到 `scanNavToApp` 配置或占住 `currentAppId`，就能压制查词页弹出。

---

**说明**：以上全部基于只读反汇编分析，未修改任何文件。`disableCapAndOcr`/`setIsOpenScan`/`setAloneScanMode` 因两个 App 都无调用样本，其确切参数签名无法从这批字节码佐证，只能从命名推断语义。
