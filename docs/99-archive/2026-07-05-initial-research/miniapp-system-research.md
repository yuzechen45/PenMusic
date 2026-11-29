# 有道词典笔 miniapp 小程序体系研究

> 设备:有道词典笔 Y02-1(固件 4.34.0)
> 生成时间:2026-07-05
> 采集方式:root `adb shell`,依据 `local_packages.json` 权威清单 + 各包 `manifest.json`

---

## 一、体系概述

有道词典笔的**全部上层功能都以"小程序(miniapp)"形式实现** —— 从系统级的设置、输入法、下拉菜单,到业务功能如翻译、听写、AI 拍照,均是独立小程序包,由统一的 miniapp 运行时加载。这是一种类似微信小程序的架构:一个 native 宿主 + 大量可热更新的 JS 小程序。

| 项目 | 内容 |
|------|------|
| 运行时宿主 | `/usr/bin/miniapp`(主进程)、`/usr/bin/miniapp_cli`(命令行工具) |
| JS 引擎 | **QuickJS**(版本 20200705,轻量级 JS 引擎,非 V8) |
| JSAPI 桥 | `/oem/secondary/etc/miniapp/jsapis/libjsapi_export.so`(438KB,原生能力导出给 JS) |
| 前端框架 | Vue 技术栈(`yd-miniapp` + `yd-gui-core`,编译产物为 `.js.bin`) |
| 代码格式 | `.js.bin`(QuickJS 字节码),每个文件带 md5 签名校验 |
| 进程内存 | miniapp 进程 RSS 约 378MB(设备最大业务进程) |

---

## 二、目录结构

### 预置小程序(固件内置,只读)
```
/oem/secondary/etc/miniapp/
├── jsapis/libjsapi_export.so       原生能力桥(JSAPI)
├── resources/
│   ├── local_packages.json         预置包权威清单(36 个)
│   ├── fonts/                       字体资源
│   └── presetpkgs/                 36 个 .amr 预置包(共 ~680MB)
```

### 已安装小程序(可写,运行态)
```
/userdisk/secondary/miniapp/data/mini_app/pkg/<appid>/    内置小程序解包后(4.9GB)
/userdisk/miniapp/data/mini_app/pkg/<appid>/              用户下载小程序
/userdata/miniapp/                                        小程序系统数据(125MB)
```

### 单个小程序包结构(以"设置"为例)
```
<appid>/
├── b/  或  a/              版本槽(A/B,支持热更新回滚)
│   ├── manifest.json      应用清单(名称/版本/引擎/签名)
│   ├── app.js.bin         入口字节码
│   ├── *.js.bin           各页面/组件字节码
│   └── assets/            图片/样式资源
└── data/                  运行时数据(数据库/缓存/用户内容)
```

### .amr 包格式
预置包扩展名 `.amr` 实为 **ZIP 压缩包**(文件头 `PK\x03\x04`),内含 `app.js.bin` 等字节码。命名为 appid,首次启动时解压到 `/userdisk`。

---

## 三、manifest.json 结构

每个小程序的清单文件字段:

| 字段 | 说明 |
|------|------|
| `appName` | 显示名称(如"设置""全科知识点") |
| `version` | 小程序版本(如 2.34.0,独立于固件版本) |
| `appid` | 唯一 ID(16 位数字) |
| `icon` | 图标文件 |
| `quickjs.version` | QuickJS 引擎版本(20200705) |
| `meta.otaVersion` | 关联固件 OTA 版本 |
| `props.supportUnInstall` | 是否可卸载 |
| `props.addDesktop` | 各设备平台是否加桌面图标(见下) |
| `props.supportCleanUp` | 是否支持清理 |
| `props.extraCleanupDirectories/Files` | 额外清理路径(如设置 app 可清 `/userdisk/corefile`) |
| `props.Icons` | 分主题图标(theme-hermes/popcorn/y02-1/y09p 等) |
| `cert` | **每个 `.js.bin` 的 size + md5**(完整性/防篡改校验) |

### 多平台支持(addDesktop)
manifest 中声明支持的词典笔平台,印证 miniapp 是**有道词典笔全系列通用框架**:
`coco_platform`、`almond_platform`、`x3s_platform`、`apollo_platform`、`hermes_platform`、`hermes_plus_platform`、`y06_platform`、`y02-1`、`y03`、`y07`、`y09p` 等。

---

## 四、预置小程序完整清单(36 个,来自 local_packages.json)

固件版本 4.34.0。`SystemApp=true` 全部为系统应用。

### 系统/框架类(Important=true,核心不可缺)
| 名称 | Category | 包大小 | 说明 |
|------|----------|--------|------|
| 验证引导 | GUIDE | 149 MB | 开机引导/激活验证(最大预置包) |
| 下拉菜单 | TOP_PANEL | — | 顶部下拉控制面板 |
| 输入法 | IM_PANEL_DICT | 3.7 MB | 词典输入面板 |

### 系统功能类
| 名称 | Category | 包大小 |
|------|----------|--------|
| 设置 | SETTING | 10 MB |
| 个人中心 | USER_CENTER | 4.9 MB |
| 应用商店 | APPSTORE | 3.4 MB |
| 家长管控 | PARENTCONTROL | 3.0 MB |
| 音频播放器 | MEDIAPLAYER | 12 MB |
| 视频播放器 | VIDEOPLAYER | 3.2 MB |
| 录音服务 | RECORD_SERVICES | 128 KB |
| 耳机 | youdao_openear | 21 MB |

### 学习功能类
| 名称 | Category | 包大小 | 说明 |
|------|----------|--------|------|
| Hi Echo | Hi_Echo | 180 MB | AI 英语口语对话(最大功能包) |
| 小P老师 | LITTLE_P | 121 MB | AI 视频辅导/答疑 |
| 有道随身听 | LISTENING | 17 MB | 教材听力 |
| 英语同步学 | TEXTBOOK | 18 MB | 英语点读教材 |
| 语文同步学 | CHINESEBOOK | 14 MB | 语文教材 |
| 数学同步学 | MATHBOOK | 7.4 MB | 数学教材 |
| 新课标 | NEWTEXTBOOK | 14 MB | 新课标教材 |
| 背单词 | RECITER | 7.4 MB | 单词记忆 |
| 单词本 | WORD_BOOK | 5.2 MB | 生词收藏 |
| 听写 | DICTATION | 9.7 MB | 单词听写 |
| 拼读 | SPELL | 3.0 MB | 自然拼读 |
| 跟读 | REPEAT_AFTER | 6.7 MB | 跟读评测 |
| 背诵 | TEXT_MEMORY | 15 MB | 课文背诵 |
| 小语种翻译 | TRANSLATOR | 4.7 MB | 多语种翻译 |
| 同声传译 | TRANSLATIONASSISTANT | 6.9 MB | 实时翻译 |
| 写作指导 | ESSAY_CHECKER | — | 英语作文批改 |
| 语文写作 | CHINESE_ARTICLE | 9.2 MB | 语文作文 |
| 拍照朗读 | PHOTOGRAPH_READING | 5.1 MB | 拍照转朗读 |
| AI拍照 | AI_CAMERA | 6.4 MB | AI 拍照识别 |
| 学习小组 | StudyGroup | 13 MB | 社交学习 |
| 课堂笔记 | CLASSNOTE | 3.4 MB | 笔记 |

### 数据/云类
| 名称 | Category | 包大小 |
|------|----------|--------|
| 有道云盘 | CLOUDDISK | 8.4 MB |
| 相册 | PHOTO_ALBUM | 14 MB |
| 历史记录 | HISTORY | 3.8 MB |

---

## 五、用户额外下载的小程序(非预置,5 个)

对比"已安装 40 个"与"预置 36 个",用户从应用商店额外安装了:

| 名称 | appid | 版本 | 说明 |
|------|-------|------|------|
| 网易云音乐 | 8001649731775833 | 2.30.0 | 音乐(对应 cloudmusic.db) |
| 有道云笔记 | 8001656491465980 | 2.31.0 | 云笔记(录音存 record/) |
| 古诗文讲解 | 8001659430761211 | 2.34.0 | 古诗词(AncientPoems.db) |
| 百度网盘 | 8001661310449825 | 2.30.0 | 云盘(baidu_yunpan_*.db) |
| 全科知识点 | 8001677746544702 | 2.30.0 | 多学科知识(240MB 图库) |

> 说明:实际"已安装"目录含 40 个包,预置 36 个 + 用户下载 5 个,存在少量 ID 交叉(部分预置包按需展开)。以上 5 个为清单外确认的用户安装项。

---

## 六、运行机制要点

1. **A/B 版本槽**:每个小程序目录下有 `a/` 或 `b/` 两个槽,支持热更新与失败回滚,与整机 A/B OTA 分区理念一致。
2. **字节码分发**:JS 源码编译为 QuickJS 字节码 `.js.bin`,体积小、加载快、一定程度防逆向。
3. **完整性校验**:manifest 的 `cert` 段为每个 `.js.bin` 记录 size + md5,加载时校验防篡改。
4. **独立版本**:小程序版本(2.3x.0)独立于固件(4.34.0),可单独通过应用商店热更新,无需整机 OTA。
5. **原生能力桥**:JS 通过 `libjsapi_export.so` 调用摄像头扫描、TTS、录音、数据库、网络等原生能力。
6. **数据隔离**:每个小程序自带 `data/` 目录(独立数据库与缓存),互不干扰。
7. **主题适配**:同一小程序为不同词典笔机型/主题(hermes/popcorn/y02-1/y09p 等)准备不同图标资源。

---

## 七、JSAPI 原生能力清单(小程序能调用的原生桥)

miniapp 里的 JS 通过 **JSAPI 桥**调用底层 C/C++ 原生能力。桥由两个导出库实现,内部各注册一批 `*Proxy` 代理类,每个 Proxy 对应一组暴露给 JS 的方法。

### 7.1 硬件/多媒体桥 —— libjsapi_export.so
路径:`/oem/secondary/etc/miniapp/jsapis/libjsapi_export.so`(438KB)。偏硬件与音视频,共 **11 个 Proxy**:

| Proxy 类 | 能力域 | 面向的小程序场景 |
|----------|--------|------------------|
| `JSCameraProxy` | 摄像头取流/扫描 | AI 拍照、拍照朗读、扫描查词 |
| `JSCVPlayerProxy` | CV/视觉播放 | 拍照识别、点读定位 |
| `JSStreamTTSProxy` | 流式 TTS 合成 | 跟读、朗读、同声传译 |
| `JSVideoPlayerProxy` | 视频播放 | 视频播放器、小P老师 |
| `JBatteryInfoProxy` | 电量信息 | 设置、下拉菜单 |
| `JSOtaProxy` | 固件 OTA | 设置-系统升级 |
| `JSResourceProxy` | 资源包管理 | 教材/词库下载 |
| `JScreenCastProxy` | 投屏 | 投屏功能 |
| `JSPinnessProxy` | PIN/引脚控制 | 硬件外设 |
| `JSUploadAppLogProxy` | 应用日志上报 | 全局诊断 |
| `JSProxy` | 通用基类 | 框架内部 |

### 7.2 系统/连接桥 —— libjsapi_export_core.so
路径:`/etc/miniapp/jsapis/libjsapi_export_core.so`。偏系统服务、网络与连接,共 **21 个 Proxy**:

| Proxy 类 | 能力域 |
|----------|--------|
| `JSystemInfoProxy` | 系统信息(型号/版本/序列号) |
| `JSWifiProxy` | Wi-Fi 连接管理 |
| `JSLteProxy` | 蜂窝网络(LTE) |
| `JSBlueToothProxy` | 蓝牙 |
| `JSAndLinkProxy` | AndLink 设备互联 |
| `JSTelProxy` | 电话/通话 |
| `JSHttpBridgeProxy` | HTTP 请求代理 |
| `JSSSEBridgeProxy` | SSE 流式代理(AI 大模型对话流) |
| `JSAliPayProxy` | 支付宝支付 |
| `JSUserCenterProxy` / `JSUserCenterCommonProxy` | 账号/个人中心 |
| `JSSoundPlayerProxy` | 音效播放 |
| `JSVolumenessProxy` | 音量控制 |
| `JSBrightnessProxy` | 屏幕亮度 |
| `JSButtonEventModuleProxy` | 物理按键事件 |
| `JSGsensornessProxy` | 重力/姿态传感器 |
| `JSHeadCameraProxy` | 笔头摄像头(扫描查词核心) |
| `JSStitchProxy` | 图像拼接(长文本扫描拼行) |
| `JSStrUtilsProxy` | 字符串工具 |
| `JSLogManagerProxy` | 日志管理 |
| `JSGlobalProxy` | 全局上下文 |

> 合计约 **32 个 Proxy 代理类**,覆盖硬件、网络、账号支付、AI 流式对话、传感器等。其中 `JSHeadCameraProxy`(笔头摄像头)+ `JSStitchProxy`(拼行)+ `JSCVPlayerProxy`/`JSCameraProxy` 构成词典笔"扫一扫查词"的原生底座;`JSSSEBridgeProxy`(SSE 流)是 Hi Echo、小P老师等 AI 大模型对话的传输通道。

### 7.3 设备身份桥 —— libgetdevicename.so
路径:`/etc/miniapp/messageknife/libgetdevicename.so`。导出设备身份/密钥读写:`readDeviceName`、`readDeviceSecret`、`writeDeviceSecret`、`readProductAndDeviceInfo`。用于设备激活、云端鉴权、一机一密。

---

## 八、运行时库架构

从 `/proc/295/maps`(miniapp 主进程 PID 295)可完整还原运行时加载的原生库,呈现清晰的分层:

```
┌─────────────────────────────────────────────────┐
│  小程序 JS 字节码 (.js.bin, QuickJS bytecode)     │
├─────────────────────────────────────────────────┤
│  JS 引擎层                                        │
│    libquickjs.so        QuickJS 解释器            │
│    libJQuickBase.so     QuickJS 基础运行时         │
├─────────────────────────────────────────────────┤
│  JSAPI 桥层                                       │
│    libjsapi_proxy.so         Proxy 分发框架        │
│    libjsapi_export.so        硬件/多媒体桥         │
│    libjsapi_export_core.so   系统/连接桥           │
│    libjsapi_<app>_<id>.so    逐小程序专属 JSAPI    │
├─────────────────────────────────────────────────┤
│  业务逻辑层(逐小程序原生库)                       │
│    libbusiness_<app>_<id>.so 每个小程序的原生实现  │
│    libyddal_business(_core).so  业务数据抽象层     │
├─────────────────────────────────────────────────┤
│  HAL 硬件抽象层                                    │
│    libydhal_base/comm/devices/logging/ota.so      │
├─────────────────────────────────────────────────┤
│  IPC 层                                           │
│    libydubus_center.so / libydubus_sender.so      │
├─────────────────────────────────────────────────┤
│  媒体/AI 底座                                      │
│    GStreamer (libgst*-1.0.so ×10)                 │
│    FFmpeg (libavcodec/libavformat.so)             │
│    librknnrt.so   Rockchip NPU 推理运行时          │
└─────────────────────────────────────────────────┘
```

### 8.1 双重架构:字节码 + 原生库
关键发现:每个小程序**不只是 JS 字节码**,还随包附带一对原生库:

- `libbusiness_<name>_<id>.so` —— 该小程序的 C/C++ 业务实现(性能敏感/机密逻辑下沉到原生)
- `libjsapi_<name>_<id>.so` —— 该小程序专属的 JSAPI 扩展(在通用桥之外注册私有能力)

`<id>` 为库内部编号,与 appid 不同。这套"JS 字节码 + 逐应用原生库对"的双重架构,使小程序既能热更新 JS 逻辑,又能把重计算/防逆向部分放进编译好的 `.so`。

### 8.2 从 maps 观测到的逐应用原生库对(节选)
| 小程序 | business 库 | jsapi 库 |
|--------|-------------|----------|
| 桌面主页 dictpen_home | libbusiness_dictpen_home_1232099924.so | libjsapi_dictpen_home_1232099924.so |
| 查词引擎 lookup | libbusiness_lookup_1081626979.so | libjsapi_lookup_1081626979.so |
| 设置 settings | libbusiness_settings_5509882.so | libjsapi_settings_5509882.so |
| 应用商店 appstore | libbusiness_appstore_274574340.so | libjsapi_appstoreIndependent_274574340.so |
| 个人中心 user_center | libbusiness_user_center_1121519024.so | libjsapi_user_center_1121519024.so |
| 音频播放器 mediaplayer | libbusiness_mediaplayer_496421101.so | libjsapi_mediaplayer_496421101.so |
| 录音 record | libbusiness_record_1543994937.so | libjsapi_record_1543994937.so |
| 家长管控 parentcontrol | libbusiness_parentcontrol_1305650970.so | libjsapi_parentcontrol_1305650970.so |
| 随身听 listening | libbusiness_listening_86802204.so | libjsapi_listening_86802204.so |

### 8.3 框架溯源
- **HaaS UI 框架**:JSAPI 源码路径残留 `/build/hardware/workspace/Y02-1_Package/app/yd-dictpen-haasui/jsapi/`,表明前端基于阿里 **HaaS UI**(轻量 IoT 前端框架,QuickJS + Vue 语法)定制,而非标准微信小程序或纯 Vue。
- **Azure TTS**:核心库内含微软 Azure TTS 的 SSML 模板字符串,说明部分 TTS 能力对接云端 Azure 语音合成(与端侧 TTS 模型并存)。

---

## 九、常驻核心小程序(清单外,框架级)

`local_packages.json` 列的是 36 个"业务/系统预置包",但 `/proc/295/maps` 揭示还有两个**框架级常驻小程序**,它们是整个 UI 的骨架,不出现在应用列表里:

| 小程序 | appid | 角色 |
|--------|-------|------|
| **桌面主页 dictpen_home** | 8080222437664451 | 设备主界面/桌面 launcher,开机常驻 |
| **查词引擎 lookup** | 8080252464522508 | 划词/扫描查词的核心结果页,被各功能调起 |

这两个 + 下拉菜单 + 输入法,共同构成"始终在线"的系统外壳。dictpen_home 是用户开机看到的桌面,lookup 是词典笔最核心的"哪里都能查词"能力承载页,二者以 miniapp 形式实现,再次印证**整机 UI 全量 miniapp 化**。

---

## 十、结论

有道词典笔采用 **"native 宿主 + QuickJS 小程序"** 架构,把整机功能拆成 40+ 个可独立热更新的小程序:36 个固件预置(含设置/输入法/下拉菜单等系统级,以及 Hi Echo 口语、小P老师答疑、各科同步学等业务),用户另从应用商店装了网易云音乐、有道云笔记、百度网盘等 5 个,再加上 dictpen_home 桌面与 lookup 查词引擎两个框架级常驻小程序,构成整机 UI 全量 miniapp 化。

技术底座上,前端基于阿里 **HaaS UI** 定制(QuickJS 引擎 + Vue 语法),JS 编译为 `.js.bin` 字节码分发、md5 校验完整性、A/B 槽热更新,版本独立于固件。JS 与原生之间通过 **JSAPI 桥**(约 32 个 `*Proxy` 代理类,分布在 libjsapi_export.so 硬件桥与 libjsapi_export_core.so 系统桥)打通摄像头、笔头扫描拼行、TTS、Wi-Fi/蓝牙/LTE、支付、SSE 大模型流等原生能力。更关键的是采用**"字节码 + 逐应用原生库对"双重架构**:每个小程序除 JS 外还附带 `libbusiness_<app>.so`(业务实现)与 `libjsapi_<app>.so`(专属桥),把性能敏感与需防逆向的逻辑下沉到编译好的 `.so`,底层再经 libydhal HAL 层、libydubus IPC、GStreamer/FFmpeg 媒体栈与 librknnrt NPU 运行时落到 RK3562 硬件。这套 miniapp 框架为全系列词典笔(coco/almond/hermes/y02-1/y09p 等)通用,是有道词典笔产品线的核心软件平台。

