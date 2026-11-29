# 02-reverse-engineering/(逆向工程)

逆向工程的**权威报告集中区**,覆盖小P老师/有道词典/自建 newmini 的全链路分析 + 原生 API 表 + 服务授权边界 + 最新工作交接。

## 推荐阅读顺序(接手此项目的新人)

1. **[handoff.md](handoff.md)** —— 2026-07-10 最新交接,包含三大工程状态、踩坑、设备真相
2. **[master-analysis.md](master-analysis.md)** —— 逆向全链路分析(架构/网络/OCR/网络能力/历史记录)
3. **[native-modules-api.md](native-modules-api.md)** —— 19 个核心 JS 模块 + API 全表(开发速查)
4. **[newmini-report.md](newmini-report.md)** / [newmini-summary.md](newmini-summary.md) / [ocr-implementation.md](ocr-implementation.md) —— newmini 三大件(详细实现)
5. **[falcon-service-auth.md](falcon-service-auth.md)** —— Falcon 服务授权边界(第三方能否用)

## 七篇文档定位

| 文档 | 一句话定位 | 时间 |
|---|---|---|
| [handoff.md](handoff.md) | 三大工程最新进度 + 设备真相 + 工具链命令 + 待办清单 | 2026-07-10 |
| [master-analysis.md](master-analysis.md) | 逆向全链路:小P架构/网络/OCR/自建 app 网络能力/历史记录 | 2026-07-07 |
| [native-modules-api.md](native-modules-api.md) | 19 个核心 JS 模块 API 全表(global/httpbridge/soundPlayer...) | 2026-07-07 |
| [newmini-report.md](newmini-report.md) | newmini 综合逆向报告(含 LVGL PoC / 开机动画机制) | 2026-07-07 |
| [newmini-summary.md](newmini-summary.md) | newmini 项目总结(接手即用,核心结论一句话版) | 2026-07-07 |
| [ocr-implementation.md](ocr-implementation.md) | OCR 扫描取词实现专项(踩坑时间线 + 正确落地顺序) | 2026-07-07 |
| [falcon-service-auth.md](falcon-service-auth.md) | Falcon 服务授权边界(能/不能的实证矩阵) | 2026-07-08 |

## 核心技术结论(一句话版)

### OCR 扫描取词(已真机跑通)

**新方案 = 被动监听 `global` 实例的 `ocrCompleteChanged`/`ocrStopChanged` EventEmitter**,payload 直接是识别文本字符串。设备本地 OCR 引擎(`YOCRMANAGER`)负责识别,不联网。

```js
const g = new (require('global').Global)()
g.ocrCompleteChanged.on(text => askQuestion(text))   // ← 关键:EventEmitter,不是 $falcon.on
g.addUseOcrAppId(JSON.stringify({appid: MY_APPID, scanMethod: 0}))  // 注册抢占
g.setCurrentAppId(MY_APPID)                          // 压制系统查词页
```

### 旧方案被纠正(对照表)

| 旧方案(错误) | 新方案(真机跑通) |
|---|---|
| `littleP.startAlmondMultiScan(0/1)` | 不用主动 start,被动监听 |
| `$falcon.on('ocrStopChanged', fn)` | `globalInst.ocrCompleteChanged.on(fn)` |
| OCR payload = `{ocrResult: '...'}` | payload 直接是纯文本字符串 |
| `addUseOcrAppId` 传功能枚举 `LittleP` | 传**自己数字 appid** 字符串 |

### 第三方 app 网络能力

- **普通 HTTP**:`require('httpbridge')` → `new HttpBridge().httpBridge({url, method, headers, body})`
- **SSE 流式**:优先试核心 SSE 模块,否则自带 `libjsapi_bridge` 风格 .so
- **`littleP.requestData`** 是小P私有、写死有道 baseUrl,第三方**用不了**

### 启动命令铁律

```bash
miniapp_cli start $APPID              # ✅ 正确
miniapp_cli start $APPID --index      # ❌ 错!framework 找不存在 --index.js,页面 mounted 前崩
```

### 毁灭级方法(绝不无参调用)

`resetFactory` / `powerOff` / `reboot` / `resetVerify` / `setCurrentVerifyState` / `verifyLicense` / `setAdbEnable`

### 17 个 core 模块(第三方可 require)

```
global  httpbridge  soundPlayer  stitch  systemInfo  buttonEvent
headCamera  headSetInfo  brightness  volume  wifi  bluetooth
gsensor  logmanager  userCenterCommon  andlink  alipay
```

⚠️ `pm` / `$am` / `$updater` / `input` 仍需谨慎(预加载期可能崩白屏)。
✅ `$service_proxy` 可 require(页面 scope 实证,见 falcon-service-auth.md)