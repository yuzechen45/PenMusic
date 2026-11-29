# 小P老师 miniapp 逆向分析

> 设备:有道词典笔 Y02-1(固件 4.34.0)
> 小程序:小P老师 v2.34.0,appid `8001707294117702`,Category `LITTLE_P`
> 分析时间:2026-07-05
> 方式:root `adb shell` 读取解包目录 + `strings` 抽取字节码明文,未改动设备任何文件

---

## 一、结论速览

小P老师是有道词典笔上的 **AI 拍照答疑 / 视频讲解**小程序,技术上是一个跑在 QuickJS 上的 **Vue 应用**,前端基于阿里 **HaaS UI(Falcon 引擎)**。核心能力靠云端大模型(DeepSeek 系,带"深度思考"推理链)+ 有道题库(tiku)+ AI 视频生成,全部通过 `hardware-schoolmate.youdao.com` 的 `/teacherp/*` SSE 流式接口实现。端侧只做 UI、扫描拼图、TTS 播放和请求编排,重逻辑与模型都在服务端。

---

## 二、包结构

单一版本槽 `b/`(A 槽为空,当前运行 B 槽),约 190 个文件:

- **~180 个 `.js.bin`**:QuickJS 字节码,每个对应一个 Vue 页面/组件/service,文件名为明文(未混淆)
- **`manifest.json`(404KB)**:清单 + 每个 js.bin 的 md5 校验(cert 段)
- **`libs/`**:该小程序专属原生库对(libbusiness_* / libjsapi_*)
- **`assets/` `images/`**:图片、动画帧资源
- **`data/`**:运行时数据库/缓存/聊天历史

manifest 关键声明:
```
appName : 小P老师
version : 2.34.0            (独立于固件 4.34.0)
appid   : 8001707294117702
quickjs : { version: 20200705, bigNum: false }
meta    : { otaVersion: 4.34.0 }
```

---

## 三、前端技术栈(逆向指纹)

字节码里残留了大量源码路径与库指纹,足以还原开发栈:

| 证据 | 出处 | 说明 |
|------|------|------|
| `src/components/*.vue`、`pages/page/*.vue` | 几乎每个 js.bin | **Vue 单文件组件**源码路径,编译前是标准 `.vue` |
| `$falcon`(出现 118 次) | 全包 | 阿里 **HaaS UI** 的 Falcon 引擎全局对象 |
| `haas`(出现 36 次) | 全包 | HaaS 框架标识 |
| `beforeVueInstantiate` / `vuePrototypeInit success` | app.js.bin | Vue 实例化生命周期,确认 Vue 运行时 |
| `createApp` / `defineComponent` / `reactive` | app.js.bin | **Vue 3** Composition/App API |
| `hassmarked-*.js.bin` + `github.com/markedjs/marked` | Markdown 渲染 | **marked.js** 的 HaaS 定制版,渲染 AI 回答的 Markdown |
| `renderMarkdown` / `getMarkedTokens` | Message 组件 | 大模型流式输出按 Markdown token 增量渲染 |
| `cdn.jsdelivr.net` | 资源引用 | 构建期 CDN(打包残留) |

**判定**:小P老师用 **Vue 3 + 阿里 HaaS UI(Falcon)** 框架开发,TS/JS 源码经 webpack/rollup 类工具打包后编译成 QuickJS 字节码分发。文件名和 `.vue` 路径均未混淆,逆向门槛很低。

### 3.1 「Falcon 到底是不是阿里 HaaS UI」—— 二进制级验证

初判 `$falcon` = 阿里 HaaS UI 只是弱证据($falcon 也可能是有道自造的全局对象名)。为坐实,直接反查宿主原生库 `/usr/lib/libfalcon.so`(10.7MB),得到**决定性指纹**:

| libfalcon.so 内字符串 | 归属 | 说明 |
|------------------------|------|------|
| `iot-as-mqtt.cn-shanghai.aliyuncs.com`、`.mqtt.iothub.aliyuncs.com` | **阿里云 IoT** | AliOS Things / 生活物联网平台的 MQTT 接入点 |
| `jsfm-nvue.js`、`jsfm-service.js`、`/etc/miniapp/resources/framework/jsfm-*.js` | **阿里 Weex** | JSFM = Weex JS Framework;nvue = Weex 原生 Vue |
| `BindingXModule`、`JQuick::bindingx::Expression`、几十个 `_easeInxxx` | **阿里 BindingX** | Weex 生态的手势/动画表达式库 |
| `nvue::registerElmApi`、`register_nvue_jsapi` | **阿里 Weex nvue** | nvue 原生元素 API 注册 |
| `vue-component-`、`first arg should be vue instance` | Vue | 确认底层是 Vue |
| `init_falcon`、`falcon_entry`、`getFalconSchemaInfo`、`haasui` | HaaS UI | Falcon 是 HaaS UI 的渲染引擎 |
| 小程序内 CSS 类前缀 `fl-`(`fl-richtext`/`fl-fade-in-keyframes`) | Falcon | Falcon 的内建样式 |

**结论(修正/确认)**:Falcon **确实是阿里 HaaS UI 的渲染引擎**——底层是阿里 Weex/Rax 系(nvue + JSFM + BindingX)+ 阿里云 IoT 接入能力,跑在 QuickJS 上。有道**没有自造框架**,而是**深度定制**了这套阿里方案:定制层叫 `yd-dictpen-haasui`(在字节码里作为 `../../../../yd-dictpen-haasui/ui/commons/*.vue` 出现 36 次,提供 BasePage/Dialog/ToolButton 等词典笔专用基础组件)。

一句话:**框架底座 = 阿里 HaaS UI(Weex/Falcon/QuickJS);有道在其上加了 `yd-dictpen-haasui` 组件层 + 各业务小程序**。这与「有道官方自研」的直觉不同——上层业务是有道写的,底层 UI 引擎是阿里的。

---

## 四、云端 API 全景

### 4.1 域名
| 域名 | 用途 |
|------|------|
| `hardware-schoolmate.youdao.com` | 主业务域(答疑/批改/视频/题库) |
| `hardware-online-dict.youdao.com` | 在线词典查询 |
| `schoolmate-server.inner.youdao.com` | **内部服务域(测试残留)** |
| `hardware-online-dict-test.inner.youdao.com` | **内部测试词典域(测试残留)** |

> 注:`*.inner.youdao.com` 是有道内网域名,不应出现在量产固件里,属打包时环境配置泄漏。

### 4.2 `/teacherp/*` 业务端点(从字节码抽取,真实可用路径)

**对话 / 答疑(全部 SSE 流式)**
- `/teacherp/chat/ask/sse` —— 通用提问
- `/teacherp/correct/chat/ask/sse` —— 作业批改对话
- `/teacherp/game/chat/ask/sse` —— 知识挑战(游戏化问答)
- `/teacherp/rolePlay/chat/ask/sse` —— 角色扮演对话
- `/teacherp/video/tutor/chat/ask/sse` —— 视频讲解对话

**历史 / 收藏 / 笔记**
- `/teacherp/chat/history/list`、`/history/list/v3`、`/history/detail`、`/history/batch/delete`、`/history/read`
- `/teacherp/chat/collect`(收藏)
- `/teacherp/chat/ainotebook/add`、`/delete`、`removeToMistakeBook`(AI 笔记本 / 错题本)
- `/teacherp/chat/feedback/labels/save`(反馈)
- `/teacherp/chat/common/questions/list`(常见问题)

**题库(tiku)**
- `/teacherp/search/tiku`、`/teacherp/get/hit/tiku`(命中题库)
- `/deepseek/tikuSearch`(DeepSeek 侧题库检索)

**作业批改**
- `/teacherp/correct/batch/progress`、`/teacherp/correct/progress`

**AI 视频辅导**
- `/teacherp/api/smart/ai/video`(生成 AI 讲解视频)
- `/teacherp/video/tutor/result`、`/batch/status`(视频任务结果/批状态)
- `/teacherp/video/tutor/get/share/image/result`、`/share/video/result`(分享)
- `/teacherp/video/tutor/ainotebook/get/state`

**专家 / 真人老师**
- `/teacherp/api/smart/expert/add`、`/expert/info`

**设置 / 用户**
- `/teacherp/setting/info/get`、`/save`、`/save/nickname`、`/save/videoTutorImageStyle`
- `/teacherp/save/custom/video/tutor/image/style`
- `/teacherp/control/info/get`(家长管控信息)

**知识挑战(游戏)**
- `/teacherp/game/role/list`、`/game/theme/list`、`/game/user/rank/info`、`/quiz/theme/list`

**端侧本地接口**
- `local/interface/stitchImages` —— 调用原生 JSAPI 做扫描图像拼接(对应 `JSStitchProxy`)

---

## 五、AI 大模型与"深度思考"

### 5.1 DeepSeek + 深度思考模式
`deepSeekConfig-*.js.bin` 揭示了可切换的深度思考(推理)模式:

- 配置项 `littlePDeepSeekIsOpen`、`littlePDeepseekMode`(取值 `auto` / `off` / `on`)
- 事件 `littlePDeepSeekConfigChange`、`deepThinkingModeChanged`
- 组件 `DeepThinkingSelector`、`ThinkingProcessCard`、`ThinkingFullScreenDialog`、`reasoningTitle`
- 消息类型区分 `ReasoningMessage` / `ReasoningSummaryMessage` 与最终 `result`

即回答分两段流式返回:`thinkingText`(思维链)+ `resultText`(最终答案),UI 上用"思考过程卡片"单独展示——这是 DeepSeek-R1 类推理模型的典型交互。

### 5.2 会话数据模型(deepQAService)
消息对象字段:`chatId`、`userMessageId`、`assistantMessageId`、`resultText`、`thinkingText`、`trialCharged`、`messageScene(DEEP_EXPLAIN)`、`messageSource(YD_GPT_DICTPEN)`、`strategy(hit_tiku)`、`stage(primary_school)`。

模型标识 **`YD_GPT_DICTPEN`**(有道 GPT 词典笔版),策略 `hit_tiku` 表示优先命中题库、命不中再走大模型。

### 5.2b 不止 DeepSeek —— 多大模型后端(新发现)
`LittlePConstants` 常量池里同时出现多个大模型标识,说明服务端可路由到不同厂商模型:

- `deepseek`(DeepSeek,深度思考主力)
- `doubao`(字节跳动 **豆包**)
- `qianwen` / `qianwen`(阿里 **通义千问**,即 Qwen)
- `ziyue3`(疑似有道自研「子曰」教育大模型 3 代)

配套字段 `deepseek_model_prompt`、`modelPromptRateSchema`、`getDayiModelLogType`(答疑模型日志类型),表明端侧只发场景+图文,**具体用哪个模型由服务端按题型/策略动态选择**。

### 5.3 视频模型选择
`VideoModelSelector.vue` 支持多档模型:`defaultModel` / `proModel`,带配额(`proModelRemaining`、`proModelTotal`、`model-quota-warn`)——普通模型免费、Pro 模型按 VIP 配额计费。

### 5.4 计费 / VIP
错误码枚举:`TRIAL_EXHAUSTED`(试用耗尽)、`VIP_QUOTA_EXHAUSTED`(VIP 配额耗尽);字段 `trialCharged`、`vipcheckStatus`;service `vipService`。答疑是**免费试用 + VIP 订阅**的商业模式。

---

## 六、端侧能力(调用的原生 JSAPI)

小P老师通过 miniapp JSAPI 桥调用原生能力,从各 Manager/Mixin 可见:

| 前端模块 | 对应原生 Proxy | 能力 |
|----------|----------------|------|
| `scanStitchImg` / `littlePScanControl` / `stitchImages` | `JSStitchProxy` + `JSHeadCameraProxy` | 笔头扫描 + 多次扫描拼图成整题 |
| `zhiyunTTSMixin` / `streamTTSMixin` / `ttsDataHandleMixin` | `JSStreamTTSProxy` | 有道智云流式 TTS 朗读答案 |
| `recordManager` | `JSSoundPlayerProxy` / 录音 | 语音提问录音 |
| `videoManager` / VideoTutor | `JSVideoPlayerProxy` | 播放 AI 生成的讲解视频 |
| `sseUtil` / `httpBridgeManager` | `JSSSEBridgeProxy` / `JSHttpBridgeProxy` | SSE 流式对话 + HTTP 请求 |
| `userCenterManager` | `JSUserCenterProxy` | 账号 / VIP |
| `parentrcontrolManager` | (家长管控) | 使用管控 |
| `systemInfoManager`(`getSNInfo`/`deviceId`) | `JSystemInfoProxy` | 设备序列号 / deviceId,用于鉴权 |

TTS 走**有道智云(zhiyun)**,与设备端侧 TTS 模型并存,答疑场景优先云端流式合成。

---

## 七、功能地图(从页面还原)

按 `.vue` 页面归类,小P老师包含这些功能:

- **拍照答疑**:ScanPage → 拼图 → 命中题库/大模型 → AnswerResult / DeepQAPage(深度问答)
- **作业批改**:CorrectMessage / CorrectDetails / SingleQuestion,批量进度
- **AI 视频讲解**:VideoTutor / VideoExplainPage,多模型档位、配额、分享
- **同学视频(真人)**:SchoolmateVideo,举报/点赞/原题弹窗
- **知识挑战**:KnowledgeChallenge / KnowQuizQAPage,主题、周排行榜(游戏化)
- **举手提问**:RaiseHandQuestionPage(转人工/专家)
- **讲解 / 追问**:ExplainPage / ExplainMessage,思考过程卡片
- **历史 / 错题本**:HistoryNewPage / HistoryDetail,AI 笔记本、错题本
- **多机型适配**:同一份代码含 y02-1 / y03 / y09p / olive / popcorn 等主题分支组件

---

## 八、有道官方用什么开发?(综合判定)

结合小P老师与前序 miniapp 体系研究,有道词典笔的开发栈可确定为:

| 层 | 技术 | 证据 |
|----|------|------|
| **前端框架** | **阿里 HaaS UI(Weex/Falcon,别名 JQuick/Walos)+ Vue 3**,有道定制层 `yd-dictpen-haasui` | libfalcon.so 内 aliyuncs/jsfm-nvue/BindingX;`.vue`×133 scoped;`$falcon`×118;**POSC 文档确证**(见 8.5) |
| **JS 运行时** | **QuickJS**(20200705) | manifest.quickjs、libquickjs.so / libJQuickBase.so |
| **分发格式** | JS/TS 打包 → **QuickJS 字节码 `.js.bin`** | 全包字节码 + md5 cert |
| **Markdown 渲染** | **marked.js**(HaaS 定制 hassmarked) | markedjs github 字符串 |
| **原生桥** | 自研 JSAPI(~32 个 Proxy) + 逐应用 libbusiness/libjsapi | 见 miniapp 体系研究文档 |
| **原生底层** | C/C++,GStreamer/FFmpeg 媒体,RKNN NPU,ydhal HAL,ydubus IPC | /proc/295/maps |
| **云端 AI** | `YD_GPT_DICTPEN` 网关,后端多模型:**DeepSeek / 豆包 / 通义千问 / 子曰3**;有道题库 + 智云 TTS | API 端点 + LittlePConstants 模型枚举 |
| **构建/工程** | 类 webpack/rollup 打包 + CDN(jsdelivr),Jenkins CI(固件侧) | 打包残留路径 |

**一句话**:底层 UI 引擎是**阿里 HaaS UI(Weex/Falcon/QuickJS)**,有道在其上加 `yd-dictpen-haasui` 组件层用 **Vue** 写业务小程序,编译成 **QuickJS 字节码**分发;AI 是**云端多厂商大模型(DeepSeek/豆包/千问/子曰)+ 有道题库 + 智云 TTS**,端侧只负责扫描、拼图、UI 与流式渲染。

### 8.5 外部佐证:PenOSCrack(POSC)社区抓取的官方开发文档

获得一份第三方资料 `posc-docs.zip` —— 由越狱/魔改社区 **PenOSCrack(POSC / penosext / WalOS)** 于 2026-07-05 从其文档站 **https://docs.posc.net/** 抓取转换的 105 页开发文档(docsify 站点)。据其 `aboutfile.md` 自述:文档"由**杭八识**文档改编而来,深度化适配**网易有道词典笔OS**",组织目标是让词典笔脱离厂商定制、支持自主开发(要做文件管理器和终端)。这份**一手开发文档**把本报告此前的逆向**推断**几乎全部升级为**文档级确证**,并补全大量细节:

**① 框架身份 100% 坐实**。文档中框架自称 **Falcon 小程序框架 / IoT小程序框架 / JQuick**(编译宏 `JQUICK_TARGET_SKU`、`add_definitions(-DJQUICK_...)`),运行时目录 `/home/walos/haasui/data/miniapp/...`,底层运行时叫 **Walos**,硬件扩展 JSAPI 叫 **bashi / Walos扩展**(`libjsapi_wos.so`)。与本报告"阿里 HaaS UI(Falcon 引擎)+ QuickJS(JQuick)"结论完全一致,且 `bs_haasui`(bytecode-share haasui)命名直接印证 HaaS UI 血统。

**② `$falcon` 全局对象模型**(此前只从 `.vue` 里见到 `$falcon.env.custom`,现得到完整定义):

| 挂载点 | 说明 |
|--------|------|
| `$falcon.App` / `$falcon.Page` | 应用基类 / 页面基类(业务类 `extends $falcon.App`) |
| `$falcon.env` | 全局环境信息(含 `env.custom` 自定义 KV —— 即 `deepSeekConfig` 反汇编里 `$falcon.env.custom.$set('littlePDeepSeekIsOpen', ...)` 的落点) |
| `$falcon.$app` | 当前应用 app.js 实例;`$app.finish()` 关闭应用 |
| `$falcon.getPage(component)` | 取页面实例;页面有 `$root`/`$pageName`/`$pageId`/`loadOptions`/`$animation`/`$dom` |
| 全局变量 | `$workspace`(安装目录)、`$dataDir`(私有数据目录)、`$appid` |

这解释了小P老师里 `$falcon.trigger(...)`/`$falcon.env.custom.$set(...)` 的确切语义:前者是全局事件广播,后者是 Falcon 环境级持久化 KV。

**③ 应用生命周期与工程结构**。应用入口 `app.js`(`export default class App extends $falcon.App`),生命周期 `onLaunch/onShow/onHide/onDestroy`;页面 `extends $falcon.Page`,生命周期 `onLoad/onNewOptions/onShow/onHide/onUnload`,须在 `onLoad` 里 `this.setRootComponent(VueComponent)` 绑定根 Vue 组件。`app.json` 的 `pages` 映射页面名→路径(可直接指向 `.vue`)。这与本报告"Vue 3 SFC + 页面路由"的观察吻合,并解释了 178 个 `.js.bin` 中大量 `Page`/`Component` 模块的组织方式。

**④ `.amr` 包与 `pm` 包管理**。分发单元是 **`.amr` 包**(本报告见到的 `.js.bin` 是 amr 内的字节码产物);`pm` JSAPI 提供 `installPackage/removePackage/getPackageInfo/getInstalledPackages` + `installed/removed/updated` 事件。appid 规则:**80 开头、12 位**(如 `8080231029760206`);安装路径 `/etc/miniapp/data/mini_app/pkgs/<appid>/a/`。预置包由 `local_packages.json` 配置,`Category` 决定角色:**HOME(桌面)/GUIDE(开机向导)/TOP_PANEL(下拉面板)** —— 印证了 miniapp 体系研究中"常驻核心小程序 dictpen_home"的判断。

**⑤ themeCustom 多主题机制**。falcon-ui 通过 `app.json` 的 `options.style.themeCustom` 指定主题名,约定路径 `src/styles/<theme-custom>/`(覆盖 `theme.variables.less` + `theme.config.js`)。这**直接解释**了 `deepSeekConfig` 反汇编里出现的 `theme-y03`/`theme-y02-1`/`theme-popcorn`/`theme-olive` —— 它们是不同型号词典笔的 falcon-ui themeCustom 主题名(对应屏幕尺寸/UI 规格),深度思考开关按主题分档就是基于此。

**⑥ 硬件层(bashi/Walos 扩展 JSAPI)**。文档 `jsapi/bashi/` 完整列出端侧原生能力:`algm`(算法)、`mpp`/`mplayer`(音视频)、`nm`(网络)、`gpio`/`uart`(GPIO/串口)、`mqtt`(阿里云 IoT,印证 libfalcon.so 里的 aliyuncs MQTT 指纹)、`http`/`httpserver`、`nfc`(刷卡)、`pid`(身份证)、`wdt`(看门狗)、`webrtc`。系统级 JSAPI 另有 `fs`/`storage-kv`/`sqlite`/`zip`/`crypto` 与容器服务 `nav`/`pages`/`am`/`pm`/`updater`。JSAPI 以 `dlopen` 按应用隔离加载 `libjsapi_*.so`,私有库优先于 `/etc/miniapp/jsapis` 公共库 —— 与本报告"自研 JSAPI Proxy + 逐应用 libjsapi/libbusiness"的观察一致。

> 资料性质说明:该文档是**第三方社区**基于官方(杭州 HaaS/"杭八识")文档改编、面向词典笔越狱开发的,并非有道官方发布物;但其技术描述与本报告独立逆向所得高度一致,可作为**交叉验证**的强证据。原始压缩包留档于 `posc-docs.zip`,解压副本在 `posc-docs/`。

---

## 九、安全 / 观察要点

1. **零混淆**:文件名、`.vue` 路径、API 端点、字段名全为明文,逆向几乎无门槛。md5 cert 只防篡改、不防阅读。
2. **内网域名泄漏**:量产包内含 `schoolmate-server.inner.youdao.com`、`hardware-online-dict-test.inner.youdao.com` 等有道内网/测试域名,属环境配置未清理。
3. **鉴权靠设备身份**:`getSNInfo`/`deviceId` 参与请求,配合 `libgetdevicename.so` 的一机一密(readDeviceSecret)。API 均需 deviceId + token,单独抓路径不足以直接调用。
4. **SSE 明文接口**:`/teacherp/*/chat/ask/sse` 结构清晰,便于抓包分析对话协议(仍受鉴权约束)。
5. 以上均为只读分析,未修改、未联网调用、未触碰任何密钥值。

---

## 十、源代码还原

### 10.1 能还原到什么程度(先说边界)

`.js.bin` 是 **QuickJS 2020-07-05(BC_VERSION=1)字节码**,不是加密、不是压缩,而是编译产物。它的还原度分三层:

| 层 | 能否还原 | 说明 |
|----|----------|------|
| 模块依赖图(import) | ✅ **完全还原** | 序列化头部的 `requires` 表是明文 atom |
| 标识符 / 函数名 / 字段名 | ✅ **完全还原** | 全部进 atom 常量池,未混淆 |
| 字符串字面量 / API / 日志 | ✅ **完全还原** | 同上 |
| 常量枚举 / 模型名 / 音色 | ✅ **完全还原** | 明文 |
| **函数体指令流(反汇编)** | ✅ **完全还原**(本次新达成) | 已构建与固件严格匹配的 QuickJS opcode 表,178 模块 100% 干净反汇编(无非法指令、字节全消费),操作数解引用为可读 atom 名 |
| **函数体逐行高级 JS(反编译)** | ⚠️ **可读但非逐字节** | 反汇编→高级 JS 需重建控制流/作用域,产出行为等价但不保证与原 .vue 逐字一致 |

**结论**:能 100% 还原**语义骨架 + 指令级反汇编**(每个模块的依赖、导出、方法/字段/字符串/API/常量,以及每个函数的完整 opcode 序列)。据此可**重写出行为等价的可读源码**,并能逐条核对真实控制流;但"反编译出与原作者逐字节一致的 .vue 源文件"仍不可达。

### 10.2 还原方法(本次实作)

自写 Python 解析器(`reverse/qjs_atoms.py`、`qjs_reader.py`、`rebuild.py`),不依赖外部工具:

1. 读 1 字节版本号(`0x01`)→ LEB128 读 atom 数量 → 逐个读 atom(长度低位=宽字符标记),得到明文常量池。
2. 读顶层 tag(`0x0F` = `BC_TAG_MODULE`)→ 解析 `requires` 依赖表(自动标定 builtin atom 偏移)。
3. 对 178 个 `.js.bin` 批量提取,把 atom 分类为「API / 标识符 / 字符串 / 常量」,每模块输出一份 `.skeleton.md`,并汇总全局依赖图 `_graph.dot`(1028 条边)与索引 `_index.md`。

产物目录:`reverse/rebuilt/`(178 份骨架 + 依赖图 + 索引),`reverse/littlep/pkg_b/`(完整原始包留档 127MB)。

### 10.2b 指令级反汇编(本次新增,已验证)

在骨架层之上进一步实现了**完整的 QuickJS 字节码反汇编器**(`reverse/qjs_disasm.py`),关键突破点:

1. **opcode 表精确对齐**:从 `quickjs-opcode.h` 生成 opcode 表(`gen_opcodes.py`)。通过字节码对齐实验确认——固件的 QuickJS **未开启 `CONFIG_BIGNUM`**:开启时 `littleP` 模块会解出非法 `0x00` 指令、字节流错位;关闭时字节流完全对齐、零非法指令。据此把 `mul_pow10`/`math_mod` 两个 bignum opcode 从表中剔除,后续短操作码整体前移 2。
2. **builtin atom 表对齐**:从 `quickjs-atom.h` 生成内建 atom 表(`gen_builtin_atoms.py`)。完整表 224 项,但实测 `littleP` 模块 `first_atom(OFF)=209` = 224 − 15(bignum 段)。故生成时跳过 `#ifdef CONFIG_BIGNUM` 段、保留 `CONFIG_ATOMICS` 段,得 209 项,与运行时严格一致(`Array`=143、`Object`=142、`Boolean`=147 均校验通过)。
3. **函数头字段序**:严格对照 `JS_ReadFunctionTag`。修正了 `has_debug` 标志位——它是 flags 的 **bit10**(在 has_prototype/simple_param/derived_ctor/need_home/func_kind[2]/new_target/super_call/super/arguments 之后),不是 bit0。修正后 178 模块全部解析到**精确末字节**。
4. **两套 atom 编码**:头部 atom 用 `leb + 低位标记 + >>1`;而**字节码内 atom 是原始 u32、bit31 作 tagged-int 标记**(见 `JS_ReadFunctionBytecode`),两者不可混用。分别实现后,操作数才正确解引用为 `get_field LittleP`、`set_name getLittlePManager` 等可读名。

**验证结果**:批量反汇编 178 个 `.js.bin`,**178/178 头部解析到精确末字节,178/178 指令流零非法 opcode**(`validate_all.py`)。全量反汇编产物在 `reverse/disasm/*.qdis`(21MB,含每模块每函数的完整 opcode 序列 + 解引用后的 atom/loc/arg/closure/cpool 操作数)。

### 10.2c 反汇编实例(直接来自字节码,非猜测)

`deepSeekConfig.js` 的深度思考开关逻辑,反汇编后可逐条读出:

```
function e(1 args, locals=['e'])       # applyThemeDeepSeekDefault(theme)
    push_atom_value theme-y03          # if (theme === 'theme-y03')
    get_arg0; eq; if_false8 ->69
    get_var $falcon
    get_field env; get_field custom; get_field2 $set
    push_atom_value littlePDeepSeekIsOpen
    push_1; lnot                       #   !1 === false(minifier 惯用法)
    call_method n=2                    #   $falcon.env.custom.$set('littlePDeepSeekIsOpen', false)
    get_var $falcon; get_field2 trigger
    push_atom_value littlePDeepSeekConfigChange
    ...                                #   $falcon.trigger('littlePDeepSeekConfigChange', {...:false})
```

由此**确证**(不再是推测):深度思考总开关通过 Falcon 引擎的环境自定义存储 `$falcon.env.custom.$set('littlePDeepSeekIsOpen', ...)` 落地,并用 `$falcon.trigger('littlePDeepSeekConfigChange', ...)` 广播变更。

> **勘误(经逐指令重建纠正)**:早期草稿曾写"仅 theme-y03 默认*开启*",经核对字节码 `push_1; lnot`(= `!1` = **false**)——实际是 **theme-y03 主题把深度思考强制*关闭***。这是 minifier 用 `!1/!0` 代替 `false/true` 的惯用法(省 1 字节),对照 `RequestNetwork` 里 `isPaused` 默认用 `push_0; lnot`(= `!0` = true)可反向印证。这个纠错正说明"逐指令重建+跳转校验"比"扫一眼推断"可靠。其它主题(`theme-popcorn`/`theme-y02-1`/`theme-olive`)则走 `getDeepSeekMode` 的 `auto/on/off` 三态判定。

`LittlePConstants.js` 反汇编则完整列出小P核心管理器的**原生方法表**(`define_method` 序列),含 `chatAsk`/`chatAskCorrect`/`quizAsk`/`rolePlayAsk`/`videoChatAsk`/`hitTiKu`/`getCorrectTaskStatus`/`zhiyunTTS`/`resetSSE`/`stitchImages` 等 30+ 个,与第六节端侧能力清单一一对应。

### 10.3 依赖图枢纽(被引用最多的共享模块)

| 被依赖次数 | 模块 | 角色 |
|-----------:|------|------|
| 47 | `BaseToolIcon` | 工具栏图标基类 |
| 44 | `globalManager` | 全局状态管理器(单例) |
| 37 | `littleP` / `BackToolButton` | 小P核心管理器 / 返回按钮 |
| 34 | `LittlePConstants` | 全局常量(场景/模型/API 枚举) |
| 27 | `systemInfoManager` / `index-4dad18a9` | 设备信息 / 公共入口 |
| 24 | `soundPlayerManager` / `httpBridgeManager` | 音频 / HTTP 桥管理器 |

典型的 Vue 应用分层:Manager(单例服务)+ Constants(常量)+ 复用组件(ToolButton/Icon)。

### 10.4 还原示范:`sseUtil.js`(SSE 请求编排)

基于该模块还原出的依赖、方法名(`requestSSE`/`cancelSSE`/`createSSEInstance`/`resetSSE`)、请求字段与日志字符串,重写的**行为等价源码**(非逐字节反编译,是据语义重建):

```javascript
// sseUtil.js — 小P老师 SSE 流式请求编排(据字节码 atom 还原)
import { getLittlePManager } from './littleP.js';
import { CONSTANTS } from './LittlePConstants.js';       // messageScene/model/api 枚举
import { getSystemInfoManager } from './systemInfoManager.js';

let sseInstance = null;

// 创建一次性 SSE 通道(底层走 JSSSEBridgeProxy 原生桥)
export function createSSEInstance() {
  sseInstance = getLittlePManager().createSSE();
  return sseInstance;
}

// 发起一次答疑/讲解流式请求
export function requestSSE(params) {
  const sys = getSystemInfoManager();
  const requestData = {
    messageScene:   params.messageScene,        // ASK / DEEP_EXPLAIN / VIDEO_TUTOR_ASK ...
    messageSource:  'YD_GPT_DICTPEN',           // 模型网关标识
    messageContents: {
      pathArray:       params.scanImagesPath,   // 拼接后的扫描图路径
      scanImagesPath:  params.scanImagesPath,
    },
    messageInfo: {
      chatId:          params.chatId,
      questionId:      params.questionId,
      deviceId:        sys.getSNInfo().deviceId, // 设备鉴权
      vipcheckStatus:  params.vipcheckStatus,
      subscribe:       'strategy,hit_tiku',      // 先命中题库, 命不中走大模型
      stage:           'primary_school',
      // 智云 TTS 配置(随请求下发)
      ttsConfig: Object.assign({ configType: 'DEFAULT' }, {
        support:   params.zhiyunTTSSupport,
        voiceName: params.zhiyunTTSVoiceName,    // 太乙真人 / 游校瑾 等
        volume:    params.zhiyunTTSVolume,
        format:    params.zhiyunTTSFormat || 'mp3',
      }),
      // 深度思考 prompt 费率表
      deepseek_model_prompt: params.modelPromptRateSchema,   // DEEPSEEK / PHOTO 模式
      // 作业课堂笔记场景附加字段
      hwClassNoteContentUrl:  params.hwClassNoteContentUrl,
      hwClassNoteUserVoiceKey: params.hwClassNoteUserVoiceKey,
    },
    requestKey: params.requestKey || 'chatAsk',
  };
  console.log('little-p===request===sse===chatId: ', requestData.messageInfo.chatId);
  console.log('little-p===request===sse===messageScanImages:', params.scanImagesPath);
  console.warn('requestSSE====', JSON.stringify(requestData));
  return (sseInstance || createSSEInstance()).send(requestData);
}

export function cancelSSE() { sseInstance && sseInstance.cancel(); }
export function resetSSE()  { sseInstance = null; }
```

> 注:上面 `sseUtil` 的重建**偏语义级**——字段名/日志/常量来自 atom,但控制流是据方法语义推断的,不保证逐行一致。下节 10.6 是更严格的**逐指令级**重建(控制流经跳转校验,忠实于字节码)。

### 10.5b 逐指令级重建示范:`deepSeekConfig.js`(控制流经校验)

在跳转目标修正后(`if_false8`/`if_true8`/`goto8` 的绝对目标 = `pos+1+operand`,已对照 `quickjs.c` 解释器逐条核对,178 模块跳转全部落在指令边界),对小体量、逻辑完整的 `deepSeekConfig.js` 做了**控制流忠实**的重建。完整反汇编见 `disasm/deepSeekConfig-dca5e03e.qdis`,重建源码见 `reverse/rebuilt-src/deepSeekConfig.js`。核心逻辑:

```javascript
// 导出名在字节码里被 minify 成 r/g/s;函数名按语义重命名,控制流忠实于字节码
export function applyThemeDeepSeekDefault(theme) {   // 字节码 fn e
  if (theme === 'theme-y03') {                       // theme-y03 主题:强制关闭深度思考
    $falcon.env.custom.$set('littlePDeepSeekIsOpen', false);   // push_1;lnot = !1 = false
    $falcon.trigger('littlePDeepSeekConfigChange', { littlePDeepSeekConfigChange: false });
  }
}
export function getDeepSeekMode(theme) {             // 字节码 fn t
  if (['theme-popcorn', 'theme-y02-1', 'theme-olive'].includes(theme))
    return $falcon.env.custom.littlePDeepseekMode || 'auto';   // dup;if_true = A || 'auto'
  return 'off';
}
export function setDeepSeekMode(mode) {              // 字节码 fn n
  if (['auto', 'on', 'off'].includes(mode)) {        // 仅接受三态
    $falcon.env.custom.$set('littlePDeepseekMode', mode);
    $falcon.trigger('deepThinkingModeChanged', { mode });
  }
}
```

**可信度分级**(说明这次重建"能信到什么程度"):

| 要素 | 可信度 | 依据 |
|------|--------|------|
| 三个函数的分支结构、条件、返回值 | ✅ 高 | 跳转目标经解释器语义校验,`eq`/`includes`/`||` 模式明确 |
| 常量字符串、字段名、事件名 | ✅ 完全准确 | 直接来自 atom 常量池 |
| `$falcon.env.custom.$set/trigger` 调用序列 | ✅ 高 | opcode 序列一一对应 |
| **导出名、局部变量名** | ❌ 不可恢复 | 已被 minify 成 `r/g/s`/`e`,原名不在字节码里(函数名是按语义重命名的) |
| 注释、代码格式 | ❌ 重建 | 编译期已丢弃 |

这就是 QuickJS 字节码重建的**真实上限**:逻辑与调用可做到高保真,但**变量名与源码外观是重建而非还原**。

### 10.5 一句话总结还原结论

小P老师的**代码结构、接口契约、数据模型、AI 策略可以完整还原**(已还原 178 模块骨架 + 依赖图 + 核心 service 等价源码),并已进一步实现**178/178 模块的完整指令级反汇编**(零非法 opcode、操作数全解引用,产物 `reverse/disasm/*.qdis`),可逐条核对真实控制流与原生调用;**唯有函数体逐字节的高级 JS 原文(如 .vue 源文件)不可还原**。对"搞清楚它怎么工作、调了哪些接口、用了什么模型、开关逻辑如何落地"而言,已彻底到指令级。
