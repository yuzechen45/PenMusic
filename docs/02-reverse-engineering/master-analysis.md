# 小P老师 miniapp 逆向分析

> 来源:对设备安装包 `8001707294117702`(小P老师 v2.34.0)的 QuickJS 字节码反汇编(178 个组件)+ 固件原生 so 符号分析。所有结论均有反汇编/符号证据支撑。JS 层不可见项(真实 host、签名算法、SSE wire 格式)已明确标注。

---

## 1. 应用架构全景

### 1.1 启动与路由
- `app.js` `onLaunch` → `$falcon.useDefaultBasePageClass(BasePage)` 注册页面基类,页面注册表在 `app.qdis` L69-110。
- 首页 `index.js` 按设备主题分流:y08/y09/y11 加载 `helperMode`,其余加载真正的首页 `index-f0f95477`(13974 行)。
- 全局挂载 `jump(pageName)` 方法(带 `isJumping` 防抖)。
- Splash:`Y03Splash` 组件只显示 `/splash.png`。

### 1.2 页面清单(主要)
| 页面组件 | 功能 |
|---|---|
| index / index-f0f95477 | 主聊天首页(底栏 + 对话流) |
| DeepQAPage / deepQAService | 深度问答(DeepSeek 深度思考) |
| ExplainPage / ExplainMessage | 讲解页 |
| VideoExplainPage / VideoTutor / VideoShare | 视频讲解 / 生成 / 分享 |
| ScanPage / ScanGuidePage / ScanModeSelection | 拍照扫描 |
| RecordingPage / RecordSection | 语音录制 |
| KnowLedgeChallengeIndexPage / KnowledgeChallengePage / KnowQuizQAPage / KnowQuizSummaryPage | 知识挑战 |
| CorrectDetails / SubmitTeacher | 批改详情 / 提交老师 |
| HistoryNewPage / HistoryDetail | 历史记录 列表 / 详情 |
| RaiseHandQuestionPage | 举手提问(视频答疑) |

### 1.3 底栏 4 按钮(各自 `$emit`)
- **ScanButton** → `scanButtonClicked` → 扫描流程(跳 ScanPage)
- **CameraButton** → `cameraButtonClicked` → `aiCamera` 场景
- **SpeakButton** → `speakButtonClicked` → 切换到 RecordSection 语音录制(`homeRecord`)
- **PortraitModeButton** → `portraitModeButtonClicked` → 竖屏"P模式"

### 1.4 公共模块(单例 `getXxxManager` / Service / Mixin)
- **globalManager** — 全局状态单例
- **httpBridgeManager** — HTTP 桥接(走设备原生 `httpbridge`)
- **userCenterManager** — 登录/用户中心(`$service_proxy`,`checkAndOpenLoginView`)
- **recordManager** — 录音 + ASR 结果分发
- **soundPlayerManager / videoManager / lookupServiceManager** — 音频播放 / 视频任务 / 查词
- **systemInfoManager** — `getSNInfo()` 取 deviceId
- **deepQAService / videoStrategyService / vipService** — 深度问答 / 视频策略 / VIP 权益
- **Mixin** — `littlePIndexMixin`(首页主逻辑,5081 行)、`streamTTSMixin`/`zhiyunTTSMixin`/`ttsDataHandleMixin`(流式 TTS)、`closePageMixin`/`tipBarMixin`/`progressStepsMixin`

---

## 2. 网络层与鉴权

### 2.1 请求如何发出(关键:不走 fetch/XHR)
- 普通 HTTP 走**原生 bridge**:`require('httpbridge')` → `new HttpBridge()` → `await bridge.httpBridge({url, method, headers, body})`。封装在 `index-4dad18a9.qdis`。
- SSE 流式走**另一条私有路**:`littleP` 原生模块的 `requestData`(`sseUtil-54486094.qdis` L931-948)。**这条写死有道 baseUrl,第三方连不了自己的后端。**
- UI 层的 `falcon://` 只是页面路由,非网络。

### 2.2 Base URL / 接口路径
- **Base URL 未硬编码在 JS**:`index-4dad18a9.qdis:45` 用 `r.baseUrl(isOpenApi)` 动态取,host 由**原生侧**决定。
- **接口路径全集**(约 40 条,注册表 `LittlePConstants-b277d123.qdis:334+`):
  - 问答类:`/teacherp/chat/ask/sse`、`/teacherp/correct/chat/ask/sse`、`/teacherp/game/chat/ask/sse`、`/teacherp/rolePlay/chat/ask/sse`、`/teacherp/video/tutor/chat/ask/sse`、`/teacherp/hwClassNote/chat/ask/sse`
  - 推荐问题:`/teacherp/chat/common/questions/list`
  - 历史:`/teacherp/chat/history/detail | list | list/v3 | read | batch/delete`
  - 题库:`/teacherp/get/hit/tiku`、`/teacherp/search/tiku`
  - 其他:`/teacherp/correct/progress`、`/teacherp/vip/getBenifit`、`/teacherp/setting/info/get|save`、`/teacherp/control/info/get`、`/teacherp/chat/ainotebook/add|delete`、`/zhiyun/tts`、`/zhiyun/stitch`

### 2.3 鉴权(签名算法在原生侧)
- `keyId` + `secretKey` 签名,但**签名计算在原生 so**,JS 只把密钥对传给 `httpBridge`。
- **两套密钥**(`index-4dad18a9.qdis`):
  - 默认:`keyId=dictpen_keyid`,`secretKey=K7H0@Mfi6h#68`
  - OpenApi 分支:`keyId=5779ec4c71dc5433`,`secretKey=bczG1bzOvk1jR8olEUzpA7x22WgzwOw1`
- `appId = 8001707294117702`(硬编码)
- `deviceId` 由 `getSNInfo()` 取;`token` 由原生 userCenter 管理。JS 中**未见** Authorization/Cookie 头拼装 → token/cookie 注入也在原生侧。

### 2.4 公共请求参数
每请求带:`appId`、`method`、`url`、`params`、`timeout`(默认 10000)、`keyId`、`secretKey`、`useCookies`、`isOpenApi`。
SSE 请求体额外带:`deviceId`、`chatId`、`messageScene`、`messageContents`、`messageSource`、`vipcheckStatus`、`configType`。

---

## 3. 文字问答链路(最短复现路径)

### 3.1 推荐问题
- `POST /teacherp/chat/common/questions/list`,带 `currentGrade`(小学/高中)。
- `QuestionScroll` `requestQuestionsData` 拉取 → `filter/reduce/shuffle` → `$falcon.trigger('initQuestionsDataFinished', {questionsData})`。
- `ShuffleQuestions` 只做前端洗牌,不发网络。

### 3.2 问答请求
- `POST /teacherp/chat/ask/sse`(`chatAsk` 方法)。
- 请求体(`sseUtil-54486094.qdis` L100-560):`deviceId`、`messageScene`、`chatId`、`questionId`、`stage`(默认 `primary_school`)、`messageSource`(`YD_GPT_DICTPEN`,图片场景 `yd_gpt_ai_notebook_server`)、`messageContents=[{content,text,type:'text'}]`、`messageInfo`(JSON,含 `modelPromptRateSchema=deepseek_model_prompt`)、`subscribe=strategy,hit_tiku`、`vipcheckStatus`、`zhiyunTTS*` 等。

### 3.3 SSE 返回与错误码
- 流式回调解析出两段文本:`resultText`(正文)+ `thinkingText`(思维链)。状态机 `IDLE/STREAMING/DONE/ERROR`。
- 错误码(`LittlePConstants`):
  - **608 = DUPLICATE_TASK**(重复任务 → 触发从历史恢复 chatId/messageId)
  - **642 = TRIAL_EXHAUSTED**(试用耗尽)
  - **643 = VIP_QUOTA_EXHAUSTED**(VIP 配额耗尽)

### 3.4 多轮上下文
- 靠 `chatId` 贯穿请求体与本地会话表(`userMessageId`/`assistantMessageId`)。
- `/teacherp/chat/history/list`(POST:`deviceId, page, pageSize, chatId, firstMessageScenes`)拉历史列表。
- `/teacherp/chat/history/detail`(POST,超时 10000ms)按 chatId 拉完整 messages。

---

## 4. 第三方 app 的网络能力(自建后端方案可行性)

> 结论:**我的第三方 app 可以直接 `require('httpbridge')` 连自己的后端。**

### 4.1 证据
- **require 机制**(脚手架 `aiot-vue-cli/src/rollup-plugins/falcon-module.js`):任何裸导入(非 `$jsapi/xx`、非本地 `./`)被标记 `external`,写进产物头部 `# requires: [...]`。原生模块无需装 npm 包,不在 deps 里只 warn 不报错。**无白名单**。
- **httpbridge 是固件核心模块,非小P私有**:`/etc/miniapp/jsapis/libjsapi_export_core.so` 含符号 `JSHttpBridgeProxy::httpBridge`、`httpbridge_module_init_jsapis`,源码路径 `jsapi/core/httpBridge/jsapi_httpbridge_module.cpp`,底层用 cpr(libcurl)。
- **调用形态**(反汇编 `httpBridgeManager-14b9f9bc.qdis` 印证):
  ```js
  import { HttpBridge } from 'httpbridge'
  const bridge = new HttpBridge()
  const resp = await bridge.httpBridge({ url, method, headers, body })
  ```

### 4.2 SSE 流式(两条路)
- **首选(待验证)**:核心存在 `jsapi/core/httpBridge/jsapi_sse_module.cpp`,尝试核心 SSE API 连任意 URL。
- **备选(已证实可行)**:随 app 打包自带原生 .so。设备 `libjsapi_bridge_*.so` 导出 `fetch`/`fetchStream`/`WebSocket`/`downloadFile`(符号 `FetchAsyncManager`、`StreamSession::Start`),自定义 baseUrl。

### 4.3 连不了的路
- `littleP.requestData`(小P 的 SSE 通道)在 `libjsapi_littlep_*.so`,是**小P私有且写死有道 baseUrl**,第三方 app 用不了。

### 4.4 原生模块全集(178 文件头 `# requires` 汇总)
global(35)、littleP(29)、httpbridge(23)、pm(22)、$service_proxy(22)、systemInfo、soundPlayer、buttonEvent、logmanager、brightness、$am、gsensor、camera、bluetooth、wifi、crypto 等。

---

## 5. 自建后端复现方案(推荐)

1. **app 侧**:`require('httpbridge')` 发普通 HTTP;SSE 优先试核心 SSE 模块,不行则自带 `libjsapi_bridge` 风格的 .so。
2. **后端**:实现一个返回 SSE 文本流的 `/chat/ask/sse`,接 DeepSeek/OpenAI。请求/响应字段可自定义(不必照搬有道协议),因为 app 和后端都是自己的。
3. **闭环**:`输入 → sendMessage → httpbridge POST /chat/ask/sse → 解析 SSE → RobotMessage 渲染`。无需相机/录音/OCR/原生签名。

### 待验证项
- httpbridge 在第三方 app 里的**实际** require + 发请求(设备实测)。
- 核心 SSE 模块的 require 名与 API 形态。

---

## 6. OCR / 扫描取词全链路(真机实测 + 反汇编交叉验证)

> 来源:ADB root 真机 `MF53000010611244`,applog `/userdata/applog/DictPen_*.log` + home_pkg / littlep 反汇编(`reverse/disasm/*.qdis`、`reverse/device/home_pkg/indexPage-b6434364.js.bin`)。

### 6.1 原生模块调用链(自上而下)
- **JS 入口**:`getGlobalManager().startAlmondMultiScan(isSingle)`
  - `getGlobalManager()` = `require('global').Global` 的 `new Global()` 单例(`globalManager-3d6cf71e.js`,仅 156 字节薄封装)。
  - 参数 `startAlmondMultiScan(bool)`:传 `env.custom.multiScan_littleP` 决定单行/多行。
    - home `indexPage`(19224 附近):`te.startAlmondMultiScan($falcon.env.custom.multiScan_littleP ? 1 : 0)`。
    - littlep `CommonUtils.ocrScanModeSwitch` 亦调 `getGlobalManager().startAlmondMultiScan(arg0)`。
- **底层 native(日志实证)**:
  - `YGlobalLookupWordModule.addUseOcrAppId` → `YOCRMANAGER->startAlmondMultiScan  scanMethod=1`
  - `YCapture.startAlmondMultiScan` → `ydstitch_set_scan_mode(isSingle)`
  - `YCapture.parseMultiScanOcrResult` → 解析 OCR 文本
  - `YOCRMANAGER.onScanFinish` → `getOcrCompletedResult`
  - 相机预览显隐:`Global.notifyHeadCameraViewStatus(size, isShow)`(日志 size:4/5, isShow:0/1)

### 6.2 $falcon 系统事件(Global publish → 页面 `$falcon.on` 订阅)
从 `8080222501178405`(TOP_PANEL)打印的注册表 dump 得到,OCR 相关:
- `ocrStartChanged` — OCR 开始
- `ocrResultChanged` — 中间/最终 OCR 文本变化
- `ocrCompleteChanged` — OCR 完成
- `ocrStopChanged` — OCR 停止(home indexPage 订阅此事件做子app路由,见 22651 handler)
- `scanErrorChanged` — 扫描错误
- `onIsMultiScanMode` — 多行模式切换
- 云 OCR 变体:`cloudOcrStopChanged` `ancientPoemsOcrStopChanged` `lianZiOcrStopChanged` `wizChatOcrStopChanged` `AnswerQuestionsOcrStopChanged` `MoreLearnOcrStopChanged`
- 子app专属结果:`scanArticleResultChanged` `scanTranslatorResultChanged` `scanReciterResultChanged` `scanTextBookResult` `scanChineseBookResult` `scanAIReadingResultChanged` `scanAiTutorResultChanged`
- 相机:`onHeadCameraViewStatus`

> home `indexPage` 的 `ocrStopChanged` handler **本身不提取文本**,只按 `currentAppId` 把结果路由给子app(EasayChecker/AIReading/Reciter/YdCloudNote/Translator/LianZi/GreenScreen/WizChat/AnswerQuestions/MoreLearn/LittleP/AIMistakebook)。禁用开关:`env.custom.disableLittlePScan` / `disableAIMistakebookScan`。

### 6.3 OCR 结果 payload 形状(真机 JSHttpBridge 上行报文实证)
`dayiPracticeScan` 场景下,问答历史里扫描题的 `messageContents` item:
```json
{ "image": {
    "ocrResult": "纯硫酸是一种无…",   // ← OCR 识别的题目文本
    "ocrCost": 62,                    // 识别耗时 ms
    "lineType": "single",             // single=单行 / multiple=多行
    "patterns": "subjects",
    "format": "jpg",
    "imageSize": "49,231",            // 逗号分隔分块尺寸
    "idx": 0,
    "url": "https://dictpen-server.nosdn.127.net/…jpg"  // 上传后题图URL
  }, "type": "image" }
```
- 纯文字提问:`{ "text": { "content": "…" }, "type": "text" }`,`messageScene=dayiPracticeAsk`。
- 扫描提问:`messageScene=dayiPracticeScan`。

### 6.4 原版小P扫描完整调用链(字节码实证,2026-07-06 逆向确认)

> 三处铁证,把"启动扫描 / 抢占通道 / 取文本"三环全部锁定。

**(a) getGlobalManager 就是 `new (require('global').Global)()` 单例**
`globalManager-3d6cf71e.qdis`(仅 156 字节,`# requires: ['global']`):
```
get_field Global ; call_constructor n=0 ; put_var_ref1   // 模块加载时 new Global() 存单例
getGlobalManager(): return 该单例
```
→ 与 clone 里 `_ocrGlobal` 的 `new (require('global').Global)()` 写法**完全一致,写法无误**。

**(b) 启动扫描**(`CommonUtils-d5f1dec5.qdis` `ocrScanModeSwitch`,L452-472):
```js
;(await import('./globalManager-3d6cf71e.js')).getGlobalManager()
  .startAlmondMultiScan(arg0)   // arg0: 0/1 单/多行
```

**(c) 抢占扫描通道的关键前置:`addUseOcrAppId`**(`index-f0f95477.qdis` L2233-2306)。
`startAlmondMultiScan` **之前**必须先注册本功能为 OCR 使用者,否则扫描结果被系统查词截走。
配置对象 `JSON.stringify` 后传给 `getGlobalManager().addUseOcrAppId(...)`:
```js
{
  Appid: LittleP,                             // ← 功能枚举(字符串常量),非 miniapp 数字 appid
  ScanMethod: lineType=='multiple' ? MultiScan : SingleScan,
  StopSoundPlayerOnHeadButtonPressed: true,
  UseOcr: true,
  lineType: this.$ocrConfig.getLineType()
}
```
配套方法(core.so `Global` 原型,地址实证):`getUseOcrAppIds`@0xac11c / `addUseOcrAppId`@0xac13c / `deleteUseOcrAppId`@0xac15c / `startAlmondMultiScan`@0xabd4c。

**(d) 取文本字段 = `message.ocrResult`**(`Message-d2bc183c.qdis` L5110-5117 getter,L6602 渲染):
```js
get message(){ return this.message?.ocrResult || '' }   // isOcrResultVisible 为真时渲染进 message-text
```

**(e) home 首页 `ocrStopChanged` handler 只转发不提取**(`indexPage.qdis` L22651-22779):
按 `currentAppId` 匹配子app(EasayChecker/AIReading/…/LittleP/AIMistakebook),命中后
`dictpenHome.requestData(arg0, {resetArticle})` 转发,自己不读 `ocrResult`。

### 6.5 clone 落地要点 & 待验证
落地顺序(基于上述):`getGlobalManager()` → **先 `addUseOcrAppId(JSON.stringify(cfg))` 注册** → `startAlmondMultiScan(0)` → 订阅 `ocrStopChanged`/`ocrResultChanged` → 从 payload 取 `ocrResult` → 喂 `askQuestion(text)`。

待验证/未解:
- **核心疑点**:newmini(从零搭包,appid `8001783248989431`)里 `require('global')` 是否真解析到原生模块。真机探针曾报 `startAlmondMultiScan not a fn`——写法与原版一致却调不动,强烈指向**从零包的原生模块解析环境与完整小P包不同**(小P是完整字节码,`global` 原生模块由固件按包能力注入)。
- `Appid` 枚举值:原版用 `LittleP` 这类**功能枚举**,第三方从零包能否注册、注册成什么值(数字 appid?自定义?)待验。
- `ocrResultChanged`/`ocrStopChanged` 推给 JS 的 event 对象**确切字段名**(disasm 全目录无这些事件名字符串 → 订阅点在原生侧或未打包;历史上行报文里是 `ocrResult`,但 `$falcon.on` payload 字段名仍需真机抓一次)。
- 事件名字符串在 179 个 qdis 中**一个都没有**(agent 全量搜证实)→ 说明 OCR 事件订阅/分发在原生层,JS 只是 `$falcon.on` 订阅方。

### 6.6 真机环境备忘
- 设备 root,`/userdata/.disable_app_whitelist_clean` 已放置(白名单清理已禁)。
- clone appid `8009900011112222`,cat=`LITTLE_P_CLONE`,实装于 `/userdisk/secondary/miniapp/data/mini_app/pkg/8009900011112222/b/`。
- MiMo 聊天真机已验证:`[HBTEST] RESP status=200 … OK answerLen=…`(`console.warn` 落 applog)。
- `packages.json` 在 `/userdata/miniapp/data/mini_app/pkg/packages.json`;拉取时用 `MSYS_NO_PATHCONV=1` 防 git-bash 把 `/userdata` 前缀转成 Windows 路径。

---

## 7. 【真机验证·定论】OCR 扫描取词的正确做法(2026-07-06 实测通过)

> 本章由真机日志逐条验证,**纠正 §6 的多处猜测**。§6 是纯字节码推演(基于小P,它走图片→云端OCR),
> 本章是 newmini(appid `8001783248989431`)真机实测的**能跑通的最终方案**。冲突以本章为准。

### 7.1 一句话结论
newmini 从零包 **能** `require('global')` 拿到固件原生模块;设备**有本地 OCR 引擎**(`YOCRMANAGER`,
不联网);扫描取词的正确姿势是 **被动监听 `global` 实例上的 `ocrCompleteChanged`/`ocrStopChanged`
EventEmitter + 用 `setCurrentAppId` 抢占归属压制系统查词页**。全链路(扫字→取文本→喂 MiMo)已实测通过。

### 7.2 §6 中被真机推翻/修正的猜测
| §6 的说法 | 真机实测结论 |
|---|---|
| `require('global')` 可能解析不到(曾报 not a fn) | **能解析到**。之前 not a fn 是因为用了**变量 require**(`const r=require;r('global')`),打包器只认**字面量** `require('global')`。改字面量后 `Global` 构造器、`startAlmondMultiScan`/`addUseOcrAppId`/`setCurrentAppId` 全部 typeof=function |
| OCR 结果宿主是 `littleP` 模块(`new LittleP()`) | **错**。`require('littleP')` 会在**页面加载期**去 `/etc/miniapp/resources/framework/js_modules/littleP.js.bin` 找文件→找不到→ReferenceError→**黑屏**。framework js_modules 只有 `events`/`qjs-dbus`/`util` 三个文件模块。`littleP`/`lookup_word` 是系统特权 app 专属,普通 miniapp 拿不到 |
| 事件走 `$falcon.on('ocrStopChanged', fn)` | **错**。`ocrStopChanged`/`ocrResultChanged`/`ocrCompleteChanged` 是 **`global` 实例上 depth=0 的 EventEmitter 属性**(带 `.on()/.off()`),必须 `globalInst.ocrCompleteChanged.on(fn)`,不是 `$falcon.on` |
| 取文本靠 `onRequestDataResult`(taskId=SyncGetOcrEndImageFinished)拿图片再传云端 | **对小P对,对我们不适用**。`onRequestDataResult`/`requestData` 在我们能拿到的 `global` 上 depth=-1(**不存在**)。我们直接从 `ocrCompleteChanged` 事件的 **payload(就是纯文本字符串)** 拿到识别结果,无需云端 |
| `addUseOcrAppId` 的 Appid 传功能枚举 `LittleP` | 传**自己的数字 appid** `"8001783248989431"`;字段名**小写** `appid`/`scanMethod`;`useOcr`/`stopSound...` 可选(有道 ScanTransl 只传 appid+scanMethod) |

### 7.3 关键日志实证(逐条)
```
# require('global') 字面量 → 原型链 dump(depth=0 是实例自身属性, depth=1 是 Global.prototype 方法)
[HBTEST] find ocrCompleteChanged depth=0 typeof=object{on=function}   ← EventEmitter,这才是取文本的通道
[HBTEST] find ocrStopChanged     depth=0 typeof=object{on=function}
[HBTEST] find addUseOcrAppId     depth=1 typeof=function
[HBTEST] find setCurrentAppId    depth=1 typeof=function
[HBTEST] find onRequestDataResult depth=-1 typeof=undefined          ← littleP 那套不存在
[HBTEST] find requestData         depth=-1 typeof=undefined
[HBTEST] currentAppId()=8001783248989431   getLastAppId()=8080222437664451(桌面)

# 笔尖扫一行字 → 设备本地 OCR 引擎(不联网)
[YOCRMANAGER] notifyGetFrameEnd ... "status":"end","scanType":1
[YOCRMANAGER] onScanFinish==getOcrCompletedResult:五碳糖包括随利核糖，六   ← 本地识别出的文字
[HBTEST] EVT ocrCompleteChanged typeof=string val="五碳糖包括随利核糖，六"  ← 事件 payload=纯文本string
[HBTEST] OCR TEXT from ocrCompleteChanged => 五碳糖包括随利核糖，六
[HBTEST] === ask: 五碳糖包括随利核糖，六 ===  → RESP status=200 → OK answerLen=96   ← 喂 MiMo 成功
```

### 7.4 事件 payload 确切形状(§6.3 待验项已定论)
`ocrCompleteChanged`/`ocrStopChanged`/`ocrResultChanged` 的回调参数**直接是识别文本字符串**(不是对象):
```js
globalInst.ocrCompleteChanged.on((text) => { /* text === "五碳糖包括随利核糖，六" */ })
```
三个事件在一次扫描里都会触发,内容相同。用 `ocrCompleteChanged` 最稳(扫描完成),
配合"一次扫描只消费一次"的 `_ocrConsumed` 标志去重。

### 7.5 压制系统查词页(isLookup 问题)
日志 `onScanFinish==isLookup===true` 是 native `YOCRMANAGER` 内部状态,**JS 层无字段直接关**。
唯一有效手段 = 学有道 ScanTransl(`dict_dump/index.qdis:3072-3137`):
```js
globalInst.addUseOcrAppId(JSON.stringify({ appid: MY_APPID, scanMethod: 0 }))  // 注册进 OCR 白名单
globalInst.setCurrentAppId(MY_APPID)   // ★ 抢占扫描归属,系统 onScanFinish 里 currentAppId 不再是查词app→不弹查词UI
```
`addUseOcrAppId` 配置对象**只有 4 个合法字段**(`Constant-860041ba.qdis:220-228` 铁证):
`appid` / `scanMethod`(SingleScan=0,MultiScan=1) / `useOcr` / `stopSoundPlayerOnHeadButtonPressed`。
**没有** `isLookup`/`lookup`/`scanType`/`poem` 字段。退出页面时 `deleteUseOcrAppId(JSON.stringify({appid}))` 归还。
> 铁律:**绝不调 `setShowImgScanMode(true)`** —— 那会把扫描切成图片模式(`m_isShowImgMode=1`),就拿不到文本了。

### 7.6 最终落地骨架(newmini/src/pages/index/index.vue 实现)
> 关键修正(真机实证):mounted 太早时 `new Global()` 会返回**空壳**(方法/事件全 undefined),
> 固件原生模块尚未初始化完。**不能盲目缓存单例**——只缓存校验完整(有 `addUseOcrAppId` +
> `ocrCompleteChanged.on`)的实例,空壳不缓存,带重试(500ms×12)地武装,直到就绪。
```js
// 1) 就绪校验:必须有 addUseOcrAppId + ocrCompleteChanged.on 才算完整(非空壳)
_ocrGlobalReady(inst){ return !!(inst && typeof inst.addUseOcrAppId==='function' && inst.ocrCompleteChanged && typeof inst.ocrCompleteChanged.on==='function') }
// 2) 取实例:已缓存且就绪则复用;否则 new,只缓存就绪实例(空壳丢弃下次重试)
_ocrGlobal(){ if(this._g&&this._ocrGlobalReady(this._g))return this._g; const m=require('global'); const inst=new (m.Global||m.default)(); if(this._ocrGlobalReady(inst))this._g=inst; return inst }
// 3) mounted:带重试武装(空壳→500ms 后重试,最多 12 次)
mounted(){ this._armOcr(0) }
_armOcr(n){ const g=this._ocrGlobal(); if(g&&this._ocrGlobalReady(g)){ this._bindOcrEvents(g); this._grabScan(g,this.multiScan); return } if(n<12) setTimeout(()=>this._armOcr(n+1),500) }
// 4) 监听(EventEmitter,非 $falcon.on)
_bindOcrEvents(g){ g.ocrCompleteChanged.on(t=>this._onOcrText(t)); g.ocrStopChanged.on(t=>this._onOcrText(t)) }
// 5) 抢占归属压制查词页
_grabScan(g,isMulti){ g.addUseOcrAppId(JSON.stringify({appid:MY_APPID,scanMethod:isMulti?1:0})); g.setCurrentAppId(MY_APPID) }
// 6) 拿到文本→去重→喂 MiMo
_onOcrText(t){ if(this._ocrConsumed)return; this._ocrConsumed=true; this.askQuestion(String(t).trim()) }
// 7) beforeDestroy: 解绑 + deleteUseOcrAppId 归还
```

### 7.7 打包器/环境铁律(踩坑固化)
- **字面量 require**:`require('global')` 必须字面量。变量 require 运行时无可赋值的 require(编译期宏)→抛异常;
  且打包器把字面量模块名写进 amr requires 头,加载期预解析——**存在的原生模块(global)成功,不存在的(littleP)黑屏**。
- **framework js_modules** 只有 `events`/`qjs-dbus`/`util`。`global` 不在此(是注入的 `libjsapi_langningchen.so` 原生注册)。
- 剩余待验:`$service_proxy`/`pm`/`gsensor` 能否 require(有道 universalScanManager 走这条,是另一条通用扫描服务路线,probe 页待测)。
- 网络:MiMo 请求偶发 `sslRead error 5`(TLS 瞬时错误)→需重试兜底,不是逻辑问题。

### 7.8 【真机突破·定论】页面不 mounted 的根因 = `miniapp_cli start` 的 `--index`(2026-07-07 实测)
**现象**:代码/打包产物都正确(md5 与本地一致、含 `[HBTEST]`),但 `uninstall→install→start`
后几十次都**看不到任何新 `[HBTEST]`**,页面像没加载。日志反复出现:
```
fpath(...//--index.js.bin) stat failed, errno 2
ReferenceError: could not load module filename '--index.js'
(console().error.1): cannot read property 'prototype' of undefined
```
**根因**:部署脚本 `do_start` 用了 `miniapp_cli start $APPID --index`。framework 把 `--index`
当成**要加载的页面名**,去找不存在的 `--index.js.bin` → 在页面 mounted **之前**就崩,
永远进不到 `mounted()`,自然没有 `[HBTEST]`。这个 `--index.js` 错误在别的桌面 app 上也会出现,
是**通用噪音**,极易误判成"我的页面代码有问题",实际是启动命令参数错误。
**修复**:`miniapp_cli start $APPID`(不带任何 page 参数)。真机实证:去掉 `--index` 后**一次成功**:
```
[HBTEST] global ready (cached)          ← 拿到完整实例(非空壳)
[HBTEST] EM.on ocrCompleteChanged ok    ← OCR 文字监听挂上
[HBTEST] EM.on ocrStopChanged ok
[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...{"appid":"8001783248989431","scanMethod":0}=  ← 固件确认收到抢占
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":0}
[HBTEST] setCurrentAppId ok             ← 扫描归属抢到,压制系统查词页
[HBTEST] armOcr ok attempt=0            ← 一次就绪,无需空壳重试
```
> 铁律:`miniapp_cli start` **只传 appid,绝不加 `--index` 或其它 page 参数**。deploy.sh 已固化。

### 7.9 日志文件位置变化(踩坑)
- 早期 `[HBTEST]` 落在 `/userdata/applog/DictPen_YYYYMMDD_*.log`(设备每次重启新建一个,可能更旧)。
- 现在统一落 `/userdata/applog/YD_PEN_APP.log`。抓日志优先 `YD_PEN_APP.log`,兜底再找 `DictPen_*.log`。
- deploy.sh `do_log` 已按此优先级修正。
