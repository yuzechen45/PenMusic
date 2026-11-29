# 有道词典笔 Y02-1 原生 JS 模块 API 全表

> 日期: 2026-07-07
> 设备: 有道词典笔 Y02-1, 固件 4.34.0
> 证据来源:
> - 核心 jsapi: `reverse/device/libjsapi_export_core.so`(1451944 bytes)
> - 框架层: `reverse/device/libfalcon.so`(10752208 bytes)
> - 应用引用: `reverse/dumps/disasm/*.qdis`、`dict_dump/*.qdis` 头部 `# requires:[...]`
> - 提取方法: `strings`/`objdump` 挖 `*_module_init`(模块注册)、`JS*Proxy`(实现类)、成员函数名(SetProtoMethod 绑定)。

---

## 0. 概览

模块分两层:

| 层 | 载体 .so | 注册方式 | require 名 |
|---|---|---|---|
| **核心 jsapi** | `libjsapi_export_core.so` | C++ `*_module_init` + `CreateModule(ctx,m,"名")` | 裸模块名 |
| **框架层** | `libfalcon.so` | `*_module_init`(falcon 内建) | `$` 前缀或裸名 |

require 规则(见 memory `littlep_api_and_net_facts`):裸导入(非 `./` 相对、非 `$jsapi/`)被脚手架标记 external,写进产物 `# requires:[...]` 头部。**必须字面量 require,变量 require 在 QuickJS 打包环境失效。**

第三方 app 可用性并非全部一致 —— 见每模块「可用性」列与 §4。

---

## 1. 核心模块清单(libjsapi_export_core.so)

`CreateModule` 注册的裸模块名(权威 require 名),共 19 个:

```
alipay      andlink     bluetooth   brightness  buttonEvent
global      gsensor     headCamera  headSetInfo httpbridge
logmanager  lte         soundPlayer stitch      systemInfo
tel         userCenterCommon        volume      wifi
```

另有 `ssebridge`、`str_utils`、`userCenter` 存在 `*_module_init` 符号(SSE/字符串工具/用户中心),require 名待真机确认。

模块名 → C++ 实现类映射:

| require 名 | 实现类 | 说明 |
|---|---|---|
| `global` | `JSGlobalProxy` / `YGlobalLookupWordModule` | 扫描/OCR/系统控制,方法最多 |
| `httpbridge` | `JSHttpBridgeProxy` | HTTP 请求(cpr/libcurl),无白名单 |
| `ssebridge` | `JSSSEBridgeProxy` | SSE 流(parseSSEChunk/buildSignedUrl) |
| `soundPlayer` | `JSSoundPlayerProxy` | 音频播放/TTS |
| `stitch` | `JSStitchProxy` | 扫描图像拼接/手写 |
| `systemInfo` | `JSystemInfoProxy` | 设备信息(SN/MAC/版本/存储) |
| `buttonEvent` | `JSButtonEventModuleProxy` | 物理按键/霍尔/旋钮事件 |
| `headCamera` | `JSHeadCameraProxy` | 笔头相机预览/采集 |
| `brightness` | `JSBrightnessProxy` | 背光/屏幕 |
| `volume` | `JSVolumenessProxy` | 音量 |
| `wifi` | `JSWifiProxy` | Wi-Fi |
| `bluetooth` | `JSBlueToothProxy` | 蓝牙(经典+BLE) |
| `gsensor` | `JSGsensornessProxy` | 重力/摇一摇/翻转 |
| `logmanager` | `JSLogManagerProxy` | 日志/上报 |
| `userCenterCommon` | `JSUserCenterCommonProxy` | 登录态/用户信息 |
| `tel` | `JSTelProxy` | 电话(4G 版) |
| `lte` | `JSLteProxy` | LTE 蜂窝网 |
| `andlink` | `JSAndLinkProxy` | 中移 AndLink IoT |
| `alipay` | `JSAliPayProxy` | 支付宝 |
| `headSetInfo` | (headSet 模块) | 耳机状态 |

---

## 2. 核心模块方法详表

### 2.1 global(JSGlobalProxy)—— 最核心

方法逾 140 个,按功能分组。**这是扫描/OCR/系统控制的总入口。**

**OCR / 扫描:**
```
startAlmondMultiScan  startScan  isRestartScan  setAloneScanMode
setShowImgScanMode(勿开,切图片模式丢文字)  setIsOpenScan  disableCapAndOcr
addUseOcrAppId  deleteUseOcrAppId  getUseOcrAppIds   // OCR 归属注册
onOcrComplete  onOcrStart  onOcrStop  onOcrResultChanged  onShowOcrImgResult
onScanning  onScanErrorChanged  onContinueScan  onStopContinueScan
onIsMultiScanMode  getRealMultiScan  onShowNoResultText
getLiftScanConfig  setLiftScanConfig  removeStartupScanFile  getCharType  isHaveChinese
```
子 app OCR 路由(各功能专属 stop 回调):
```
onAIReadingOcrStop onAncientPoemsOcrStop onAnswerQuestionsOcrStop onCloudNoteOcrStop
onLianZiOcrStop onMoreLearnOcrStop onReciterOcrStop onTranslatorOcrStop onWizChatOcrStop
onScanArticleResultChanged onScanWordResultChanged onApolloScanWordResultChanged
onScanAiTutorResultChanged onScanChineseBookResult onScanTextBookResult
```

**当前应用 / 路由:**
```
currentAppId  setCurrentAppId  currentAppIdChanged  getLastAppId  getPreviousAppId
addNewApp  setNavToAppId  isThirdParty  currentPageName  refreshHomePage
```

**相机预览:**
```
notifyHeadCameraViewStatus
```

**屏幕 / 电源:**
```
getBrightness setBrightness screenOnOff getScreenState keepScreenOn
startAlwaysScreenOn stopAlwaysScreenOn startPermanentScreenOn stopPermanentScreenOn
getCloseScreenTime setCloseScreenTime powerOff reboot rebootRecovery
restartMiniapp resetFactory closeBootLogo
```

**文件 / Shell:**
```
createFile fileExists createDirectory getDirectorySize execShell
findFirstPidByName feedWatchdog
```

**设备能力查询:**
```
getPlatform isLowMemoryPlatform isOnline isSurpportCamera isSurpportVideo
isSurpportPin isSurpportSecondaryStartup isAsrLocalEnabled getBagMode setBagMode
getEnvValue getSelfEnvValue themeName subThemeName
```

**UI / Toast / 对话框:**
```
showToast requestUIShowToast requestUIShowToastPlus showSystemDialog
showHeadSetDialog showTrafficDialog trafficDialogClicked
```

**文本编辑 / 跟读 / 听写:**
```
startTextEdit closeTextEdit clearTextEditContent startTextMemory textMemoryComplete
startWordSpell startWordsFollow startSentencesFollow translate
```

**LLM / LTE 等其它:** `setUseLLM getUseLLMStatus`、`requestLteCardDetails` 等。

> 说明: 上述方法名来自 SetProtoMethod 绑定符号,绑定在 `Global` 原型;`new Global()` 实例的 `Object.keys()` 为空是正常的(方法在原型链)。

### 2.2 httpbridge(JSHttpBridgeProxy)
```
httpBridge  request  buildSignedUrl  cancel  cancelAll
```
用法: `import {HttpBridge} from 'httpbridge'` → `new HttpBridge()` → `await bridge.httpBridge({url,method,headers,body})`。底层 cpr/libcurl,**无白名单**,第三方 app 声明即用。

### 2.3 ssebridge(JSSSEBridgeProxy)
```
request  parseSSEChunk  buildSignedUrl  cancel  cancelAll
```
SSE 流式,require 名待真机确认(源文件 `jsapi_sse_module.cpp`)。

### 2.4 soundPlayer(JSSoundPlayerProxy)
```
play playFile playBase64 playTts playStreamTts playMediaSection
playOnlineAudio playOnlineAudioByMoreTransApp stop
getVolume setVolume
playButtonClick playDoubleClick playButtonPress playButtonRelese playButtonLongPress
switchTtsAutoPronType setPlayTTSParam   // TTS 音色/语言参数
```
TTS 相关方法(YSoundPlayerModule):
- `playTts(string text, string)` — 2 参,文本 + lang/音色标记。
- `playStreamTts(string, string, string)` — 流式,3 参。
- `switchTtsAutoPronType(int)` — 切自动发音类型(中英语言判定),日志 `switchTtsAutoPronType leave,qsLang:`。
- `setPlayTTSParam(string)` — 设 TTS 参数,日志会打 `setPlayTTSParam, param:`。
- 回调 `onTtsDataStarted(string,string)` / `onTtsError(string,string)`。

**TTS 引擎 = 微软 Azure Neural TTS(云端,非本地模型)。铁证**:core.so 内挖到两条 SSML 模板明文,含 Azure 专属命名空间 `xmlns:mstts='https://www.w3.org/2001/mstts'`:
```xml
<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts='https://www.w3.org/2001/mstts' xml:lang="%s"><voice xml:lang='%s' xml:gender='Female' name="%s"><prosody rate="%s">%s</prosody></voice></speak>
```
文本经 `playTts` → core.so 拼成上述 SSML → 送云端 Azure 语音服务合成 → 播放。`name` 即 Azure 音色 id(如 zh-CN-*Neural),默认 `Female`。具体音色 id 待抓设备 `setPlayTTSParam, param:` 日志确认。

### 2.5 stitch(JSStitchProxy)
```
getArticleImage decryptArticleData deleteArticleImages resetArticle
enableHandwritten disableHandwritten
```

### 2.6 systemInfo(JSystemInfoProxy)
```
getSNInfo getMacInfo getVersion getDeviceName getDeviceType getDeviceSKUInfo
getStorageInfo getSystemFlashSize getSystemTime getBatteryInfoVisible
```

### 2.7 buttonEvent(JSButtonEventModuleProxy)

> ⚠️ **第三方实例子集(2026-07-09 hwprobe 自测)**：`new ButtonEvent()` 后实例原型仅见 `setButtonEventReady` / `softButtonEvent` / `isHeadButtonPressed` / `emitBottomSwipeBackEvent`。**无**下文列的 `onPowerButton*` / `onHallTop` 等 on* 注册器。笔尖检测用 **`isHeadButtonPressed` 轮询**。下表为原厂原型全量(官方 app 上下文可能有)。

物理按键/霍尔/旋钮/笔头事件回调注册:
```
initObserver setButtonEventReady isHeadButtonPressed softButtonEvent
onHeadButtonPress onHeadButtonRelese onHeadCameraPreviewButtonClick/DoubleClick/Press/Release
onPowerButton{Click,DoubleClick,Press,Release,LongPress}
onHomeButton{Click,DoubleClick,Press,Release,LongPress}
onBackButton{Click,DoubleClick,Press,Release,LongPress}
onForwardButton{...}  onPlayButton{...}  onVolumeUpButton{...}  onVolumeDownButton{...}
onRotaryTurn  onHallTop  onHallBottom
emitBottomSwipeBackEvent onEmitBottomSwipeBackEvent
```

### 2.8 headCamera(JSHeadCameraProxy)
```
startCaptureHeadCamera stopCaptureHeadCamera controlCameraPreview
setImageDataBuffer releaseImageDataBuffer getOIDWidth getOIDHeight
```

### 2.9 brightness(JSBrightnessProxy)
```
getBrightness setBrightness getScreenState screenOnOff keepScreenOn
startAlwaysScreenOn stopAlwaysScreenOn getTpUpdateStatus
onBrightnessChange onBrightnessValueChanged onScreenStateChanged onScreenStatusChanged onTpUpdateResult
```

### 2.10 volume(JSVolumenessProxy)

> ⚠️ **第三方实测(2026-07-09)**：须先 `startVolumeThread()` 再 `getVolume()`，否则 `getVolume` 返回 undefined。

```
getVolume setVolume getCurrentShowPage startVolumeThread stopVolumeThread
onVolumeChange onNotifyVolumeValue
```

### 2.11 wifi(JSWifiProxy)

> ⚠️ **第三方实测(2026-07-09)**：实例无 `onWifiListChanged` 等 on* 回调；`isOpen`/`getIP`/`getWifiQual` 可用。WiFi 列表扫描需 shell `wpa_cli scan_results` 落盘 + `stitch.imageFileToBase64` 读回。

```
open close connect disconnect scan isOpen isConnected getState getIP getWifiQual
startWifiQualTimer stopWifiQualTimer wifiPageBackButtonClicked
onWifiStatusChanged onWifiListChanged onWifiScanError onWifiQualChanged
onInternetConnectChanged onGetWifiPassWd
```

### 2.12 bluetooth(JSBlueToothProxy)
经典 + BLE:
```
open close connect disconnect remove scanStart scanStop isBtOpen isConnected
bleOpen bleClose bleDisconnect bleWrite isBleOpen isConnectBle
btGetBattery btGetColor btGetInfo btStatus checkDoing
onBluetooth{SwitchChanged,ConnectStatusChanged,DeviceListChanged,PairedListChanged,
  BleStatusChanged,BleSwitchChanged,ColorChanged,HfpBatteryChanged,InitStatusChanged,ScanChanged}
onBvraWakeUp onConnectDevice onDisconnectDevice
```

### 2.13 gsensor(JSGsensornessProxy)

> ⚠️ **第三方实测(2026-07-09)**：实例无 `onOrientRes`/`onShakeRes`；可用 **`reportGetAngle`** 轮询读角度。

```
startTest stopTest businessStartTest reportEnable reportDisable reportGetAngle
setCurrentPage setShakeStatus wakeupEnable wakeupDisable
onOrientRes onShakeRes
```

### 2.14 logmanager(JSLogManagerProxy)
```
writeToFile writeErrorLog printReport clearReport addClock addClockToPrint
uploadStartupLog getCurAppIdPageName logSpy
```

### 2.15 userCenterCommon(JSUserCenterCommonProxy)
```
isLogin logout isAIPro queryUserInfo
userId userName userGender userGradeKey userGradeName userIdentity userTag userAvatarPath
onIsLoginChanged onStatusChanged onUserIdChanged onUserNameChanged onUserGradeKeyChanged/NameChanged
onUserGenderChanged onUserIdentityChanged onUserTagChanged onUserAvatarPathChanged
```

### 2.16 tel(JSTelProxy)—— 4G 通话
```
call answer hangup sendMessage getTelNumber getTelImei getSimState getTelProvider
getTelNetWorkType getTelQual getDataFlow setDataFlow getOtgMode setOtgMode
呼叫转移 setForward{Always,InBusy,NoAnswer,NoConnect} + 大量 on* 状态回调
```

### 2.17 lte(JSLteProxy)
```
open close getStatus getIccid getLteImei getLteProvider getLteQual getRevision
entryAirplaneMode exitAirplaneMode startLteQualTimer stopLteQualTimer
onLteStatusChanged onLteQualChanged
```

### 2.18 andlink(JSAndLinkProxy)—— 中移 IoT
```
startInit getAdlDeviceID devDataReport onBound onNetConnected onCmdIncoming
```

### 2.19 alipay(JSAliPayProxy)
```
preInit getPayCode getCollectionCode getBindingCode getBindingStatus getBalanceBitmap
getAidCode getLogonId getNickName getPrivacyCode getSettingCode
unbind resetAll queryOrderResult queryBindingResult queryRemoteBindStatus
breakQueryFlow onBindingProcessNotify
```

---

## 3. 框架层模块(libfalcon.so)

falcon 内建,`*_module_init` 注册,共 5 个:

| module_init | require 名 | 实现类 | 用途 |
|---|---|---|---|
| `service_proxy_module_init` | `$service_proxy` | (FunctionWrapper) | 通用服务代理(falcon:// 服务) |
| `_pm_module_init` | `pm` | `JSPackageManager` | 包管理(装/卸/列举 miniapp) |
| `ams_module_init` | `$am` | `JSAms` | Activity/App 管理 |
| `_updater_module_init` | `$updater` | `JSAppUpdateManager` | 应用更新 |
| `input_module_init` | (input) | — | 输入事件 |

### 3.1 pm(JSPackageManager)
```
installPackage removePackage getPackageInfo getInstalledPackages
getSecondInstalledPackages getPackagesByCategory checkPermission
```
底层 `JQuick::IotPackageManager`(installPackageSync/removePackageDirect/installPackageDirect)。

### 3.2 $am(JSAms)
```
getTopApp closeApp startAppNotShowPage safeGetApp moveToBack hide
hasWindowFocus isAttachedToWindow nativeWindowBootComplete
handleBackPressForJs disableLeftSwipeBackForJs setTouchEventDisabledOnce
emitCancelTouchEvent caputrePictuer(原文拼写) checkPermission
appAttached appDetached appResumed onSubscribe onUnsubscribe
```

### 3.3 $updater(JSAppUpdateManager)
```
getUpdateInfo startDownload installUpdate isReady markCacheExpired
registerStudioApp unregisterStudioApp
```

### 3.4 $service_proxy
通用服务代理机制。有道词典 `universalScanManager` 用 `new (proxy类)()` + `pm.on('package',...)` 连 `falcon://8001684209830578/universalscan`。方法形态: `proxy.sendCommand(命令名, 参数)` + `proxy.on(事件, cb)`。

---

## 4. 第三方 app 可用性(实测 + 推断)

| 模块 | 可用性 | 依据 |
|---|---|---|
| `global` | ⚠️ 部分 | 从零包 require 到实例,但 `startAlmondMultiScan` 曾报 not a fn;OCR 事件监听(`ocrCompleteChanged`)真机可用 |
| `httpbridge` | ✅ | 核心 jsapi 无白名单,memory 已确认第三方可连自建后端 |
| `langningchen` | ✅ | 自行交叉编译注入的 .so(非固件自带),`Fetch.request` 真机 200 |
| `littleP` | ❌ | 系统特权,第三方 require 加载期黑屏 |
| `lookup_word` | ❌ | 同上 |
| `soundPlayer`/`systemInfo`/`brightness`/`volume` 等 | ❓ | core.so 提供,第三方可用性未逐一实测,大概率可用 |
| `$service_proxy`/`pm` | ❓ | 有道词典用,第三方可用性未验证 |

> ⚠️ 关键区分: `global` 的 OCR **被动事件监听**(`global.ocrCompleteChanged.on`)在 newmini 真机跑通;而 `global` 的**主动方法调用**(`startAlmondMultiScan`)在从零包里曾解析失败。二者是不同路径,详见主报告 §5 与 memory `ocr_scan_facts`。

---

## 5. 待真机验证清单

1. `ssebridge`/`str_utils`/`userCenter` 的确切 require 名。
2. `soundPlayer`/`systemInfo`/`brightness`/`buttonEvent` 等模块在第三方从零包里能否 require 到并调用。
3. `global` 主动方法(`startAlmondMultiScan`/`execShell`/`createFile`)在第三方包的可用性 —— 若可用,`execShell`/文件 API 价值很高。
4. `$service_proxy`/`pm`/`$am` 第三方可用性。
5. `input` 模块 require 名与方法。

> 验证方法: 在 newmini 里逐个 `require('模块名')` + `console.warn` dump 原型链(DUMP-ONLY,勿真调硬件避免抢系统通道),抓 `/userdata/applog/YD_PEN_APP.log`。
