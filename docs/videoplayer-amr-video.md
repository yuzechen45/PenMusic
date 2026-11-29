# 视频播放器 v1.4.0（appid 8001661999525016）的视频实现分析

> 结论先行：**这个 App 自己不解码、不画帧，也不碰 GStreamer。**
> 真正的播放器在**固件**里（`libyddal_common_videoplayer.so`，有道设备抽象层 YDAL），
> 通过 ubus 消息总线驱动；App 里的两个 `.so` 只是一层
> 「JS ⇄ YDAL」的桥，而且桥的代码量比我们想象的还要薄
> —— 它只向固件要了 5 个符号。
>
> 这也解释了它为什么「在应用内播放」：**画面是固件画在 UI 层下面的硬件视频层上的**，
> App 的界面（控件、进度条）画在上面一层。App 从来没有自己的播放器窗口。

分析对象：`视频播放器_v1.4.0_8001661999525016.amr`（225,182 字节 / 51 条目）。
本文所有事实都来自这个包里的文件，逐条可复核（复现命令见 §9）。
**未验证**：手边没有真机，也没有它依赖的固件库，所以「固件里到底有没有这套东西」
只能靠真机探测（§8 给了命令）。

---

## 1. 包的结构

```
manifest.json                              appName=视频播放器  appid=8001661999525016
app.js.bin                                 QuickJS 字节码（注册两个 service/provider）
index.js.bin                               QuickJS 字节码（播放页，79,919 字节）
page.js.bin / Constant-f532ed37.js.bin     字节码
services/video-service.js.bin              provider：video-service
providers/video-player.js.bin              provider：video-player（button tap 转发）
libs/libjsapi_videoplayer_177035910.so     303,824  字节  ← JS 侧的桥
libs/libbusiness_videoplayer_177035910.so   78,552  字节  ← 桥的实现层
images/*.png                               44 张（控件图标）
```

两个 `.so` 都是 **ELF64 / aarch64**、stripped、**编译于 Buildroot GCC 9.3.0**。
`quickjs.version = 20200705`（与我们的 App 完全一致）。

有个细节值得记一笔：`manifest.json` 的 `cert` 段里登记的是

```
libs/arm64-cherry3566/libbusiness_videoplayer.so     39,280 字节
libs/arm64-cherry3566/libjsapi_videoplayer.so       159,472 字节
```

而包里实际躺着的是 `libs/lib*_177035910.so`（78,552 / 303,824 字节，md5 也不同）。

- `arm64-cherry3566` 说明目标机型是 **RK3566**（cherry 是主板名），
  平台的库是按 `<arch>-<board>` 分目录放的；
- 实际文件是**另一套构建**（GCC 9.3.0、体积翻倍），
  也就是说这个包被人换过库 —— 大概率是给另一台 SoC 或另一版固件用的。

> **对我们的意义**：这套 `.so` 不是「通用二进制」，它和特定固件的
> `libyddal_*.so` 版本强绑定。想抄它的思路可以，想原样塞进我们的包不行。

---

## 2. 它依赖固件到什么程度：61 个 DT_NEEDED

`readelf -d` 数出来 **62 条 NEEDED**（`libjsapi_*.so`）／**61 条**（`libbusiness_*.so`），
这是一条把整个平台 SDK 都链上的「大而全」链接线。按功能分组：

| 分组 | 库 | 说明 |
|---|---|---|
| **播放器本体** | **libyddal_common_videoplayer.so** | YDAL 的视频播放器 |
| | **libyoudao_player_lim.so** | 有道自家的播放内核（`lim` = 抽象层） |
| **媒体基础** | libavcodec/format/util/filter/device **.so.58**、libswresample.so.3 | **FFmpeg 4.1**（`so.58` 就是 4.1 的 ABI 号） |
| | libFLAC.so.8、libspeex.so.1 | 无损/语音编解码 |
| **YDAL 业务层** | libyddal_business / adapter / base / base_ipc / base_log / base_controls / base_dict / base_nmt / db / common_resourcemanager / common_soundplayer / common_soundrecord | 模块生命周期、IPC、资源、声音 |
| **YDHAL 硬件层** | libydhal_base / comm / devices / logging / ota | 设备抽象（含 OTA） |
| **消息总线** | libydubus_center / libydubus_sender、libubus、libubox、libblobmsg_json | ubus + JSON 序列化 |
| **网络** | libcpr（C++ HTTP 客户端）、libcurl、libssl/libcrypto 1.1 | |
| **本地 AI** | libmini-nmt（翻译）、libyasr2（语音识别）、libyocr（OCR）、libopencc、libfuzzy_search、libbf（bloom filter） | |
| 其它 | libmagic、libgomp（OpenMP）、libdbus-1、libuuid、libpcre32、libiconv、libev、libjsapi_proxy、libwpa_client、libgetdevicename | |

关键的三条：

1. **`libyddal_common_videoplayer.so`** —— 真正干活的那个（名字直白）；
2. **`libyoudao_player_lim.so`** —— 有道自己的播放内核，很可能就是它对接
   `libavcodec` 做解封装/解码；
3. **`libubus` + `libblobmsg_json`** —— 这两个名字决定了架构：
   **这是「客户端 ⇄ 系统服务」的 IPC 模型，不是进程内播放。**

注意 `libavcodec.so.58` 这个版本号：**FFmpeg 4.1**。
我们自己 App 在真机上探到的也是 `/usr/lib/libavcodec.so.58.35.100`（4.1.3），
**说明两条线跑在同一个平台 SDK 上** —— 我们机器上大概率也有这一整套 YDAL 库。
这条线索比什么都值钱，§8 的路线 A 因此是可行的，而不是空想。


---

## 3. 桥薄到什么程度：它只向固件要了 5 个符号

`readelf -sW` 里所有指向 YDAL 的未定义符号（其余全是 libc/libstdc++/JQuick）：

```
_ZN13YDALCOMMONAPI12YVideoPlayerC1Ev        YDALCOMMONAPI::YVideoPlayer::YVideoPlayer()
_ZN13YDALCOMMONAPI12YVideoPlayerD1Ev        YDALCOMMONAPI::YVideoPlayer::~YVideoPlayer()
_ZN7YDALAPI18YVideoPlayerModuleC1Ev         YDALAPI::YVideoPlayerModule::YVideoPlayerModule()
_ZN7YDALAPI18YVideoPlayerModuleD1Ev         YDALAPI::YVideoPlayerModule::~YVideoPlayerModule()
_ZN7YDALAPI18YVideoPlayerModule12initObserverEv   YDALAPI::YVideoPlayerModule::initObserver()
```

只有构造、析构和 `initObserver()`。**没有一个 play / seek / setUrl 的符号**

—— 说明 `YVideoPlayer` 的方法全是**虚函数**（走 vtable）或定义在固件库内部，
插件根本不直接调用。插件做的事只有三件：

1. `new` 一个 `YVideoPlayer`（`YDALCOMMONAPI` 单例：`YSingleton<YVideoPlayer>::instance()`）；
2. `new` 一个 `YVideoPlayerModule` 并 `initObserver()`（把固件的事件回调接到自己的观察者）；
3. 把 JS 的调用翻成固件的调用、把固件的事件翻成 JS 的回调。

**结论**：这套 API 的语义（URL 怎么给、矩形怎么给、状态码是什么）
**只存在于固件库内部**，不在这个包里。想复刻必须拿到 `libyddal_common_videoplayer.so`
（或者它的头文件），否则只能逆向。

---

## 4. JS 侧暴露了什么（`custom_init_jsapis`）

这个 `.so` 是一个 **JQ 宿主模块**，入口 `custom_init_jsapis`，注册两个模块：

### 4.1 `videoplayer` → 单例对象 `videoPlayer`

用 `setObjectCreator` 创建（日志 `videoplayer_module_init setObjectCreator cppObj:%x`），
所以 JS 拿到的是**一个对象**，不是类：

```js
const { videoPlayer } = await import('videoplayer')   // 具体导入名见 §7 的保留意见
videoPlayer.requestVideoPlayer(JSON.stringify({ /* 见下 */ }))
videoPlayer.onPlayEvent    = (position) => {}
videoPlayer.onStopEvent    = (position) => {}
videoPlayer.onPauseEvent   = (position) => {}
videoPlayer.onSeekEvent    = (position) => {}
videoPlayer.onSetRateEvent = (rate) => {}
videoPlayer.onStateChanged = (state) => {}
videoPlayer.onInfoChanged  = (a, b, c) => {}      // 日志：duration:%d duration:%d duration:%d
videoPlayer.onPositionChanged = (position) => {}
videoPlayer.onCompleteEvent   = () => {}
videoPlayer.onVideoPlayerAudioTypeChanged = (type, macAddress) => {}
videoPlayer.onVideoPlayerRequestInfo      = (paramJson) => {}
```

- **唯一的方法 `requestVideoPlayer(paramJson: string)`**（`paramJson should be string`），
  一个 JSON 字符串就是全部入参 —— 播放地址、以及可能的其它选项都在这串 JSON 里。
  **注意：没有矩形 / 没有窗口句柄 / 没有 surface。** 这是全文最重要的一个否定证据。
- 方法名与事件名都能从 `.rodata` 直接读到，顺序也对得上
  （`requestVideoPlayer` 之后紧跟 11 个事件名）。
- 事件都是 JQSignal（`JQObjectTemplate3Set<JSVideoPlayerProxy, …>` 的几种模板实例）：
  `(void)`、`(uint)`、`(float)`、`(uint,uint,uint)`、`(int,string)`、`(string)`。
- 固件缺这个模块时，日志只有一行 `videoplayer_module_init_jsapis:register videoplayer module`。

### 4.2 `cvplayer` → 类 `CVPlayer`

```js
const { CVPlayer } = await import('cvplayer')
const p = new CVPlayer()
p.play(url)      // 日志 JSCVPlayerProxy::play url: %s  ；url should be string
p.pause()        // JSCVPlayerProxy::pause
p.resume()       // JSCVPlayerProxy::resume
p.stop()         // JSCVPlayerProxy::stop
p.seek(pos)      // JSCVPlayerProxy::seek %d      ；pos should be number
p.setRate(rate)  // JSCVPlayerProxy::rate %f      ；rate should be number
```

`CVPlayer` 的方法全部**同步**（`SetProtoMethod`），参数校验在 C++ 里做，
类型不对只打日志不抛异常。它只有 URL，没有几何参数 —— 同样是「全屏层」的用法。

> `CV` 大概是 "CVPlayer"（固件内部播放器名）的缩写。它和 `videoPlayer` 是同一套固件的
> 两个入口：一个面向「我要播这个地址」，一个面向「我要一个带进度的播放会话」。

---

## 5. 应用层（JS 字节码）是怎么用的

`index.js.bin` 的字符串表还原出来的调用链：

1. 页面 `connect` 到 `falcon://8001661999525016/video-service`
   （`video: connecting...` / `video: onConnected!!!` / `video: onDisconnected!!!`）；
2. 连接前先查 `installed`（`video: package installed!!!`）—— 说明它在**探测对端 App 是否安装**；
3. 命令：`startVideoPlayer` / `stopVideoPlayer` / `controlVideo` / `sendCommand`，
   参数叫 `informations` / `actions`；
4. 播放状态回传：`videoState`、`onState`、`onInfo`、`onError`、`onBufferPercent`、
   `onPosition`、`onComplete`、`onAudioDeviceTypeChanged`、`onSetRateFailed`、`onResumed`；
5. 页面自己维护的字段：`videoPath`、`enterTime`、`videoFrom`、`screenOnKeeping`、
   `isFirstPlay`、`completionThreshold`、`rateArray [0.75,1.0,1.25,1.5]`、
   `video_player_playtime`、`video_player_playbackrate`；
6. 控件全是 DOM：`video-container`、`control-container`、`control-mask`、`play-button`、
   `duration-text`、`seekbar`、`handle`、`rate-select`、`back-button`，
   还有**双指缩放**的触摸处理（`isPinching` / `startScale` / `currentPos`）；
7. 这页里**没有任何 `<video>` 标签、没有 rect、没有 canvas**。

`services/video-service.js`（provider）反过来是**给别人用的**：

```
onCommand(action, params)
  startVideoPlayer → navTo('falcon://…/index') + params.informations
  actions          → …
  onVideoPlayerAudioTypeChanged → sendMessage 转发给对端
```

`providers/video-player.js` 则更简单：`connect` 到 `falcon://$appid/video`，
处理 `getCurrentAudio / getNextAudio / getPreviousAudio`（硬件按键 → 播放控制）。

**所以这个 App 的定位是**：它既是「被别的 App 调起的播放器 App」，
自己也是一个用固件层播放的页面。别人调它时是 `navTo` 过去（换 App），
**不是把视频嵌进别人的页面**。

---

## 6. 显示模型：为什么它能「在应用内」

把三条证据拼起来：

1. `requestVideoPlayer(paramJson)` **没有几何参数**；
2. 整个 `.so` 里没有任何 `wayland` / `fb0` / `kms` / `drm` / `plane` / `surface` 字符串
   （`/dev/` 一个都没有）；
3. 但页面上的控件（进度条、播放键）是**正常的 DOM**，并且有 touch 缩放。

唯一自洽的解释：**画面不在 UI 层里，在 UI 层下面。**

```
┌──────────────────────────────────────┐
│  Falcon UI 层（App 的 DOM：控件、进度条）│  ← 只有控件区不透明
├──────────────────────────────────────┤
│  硬件视频层（固件 YDAL 在画）           │  ← 全屏或指定区域，App 碰不到
└──────────────────────────────────────┘
```

这正是这平台「在应用内播放」的标准做法，也解释了为什么
**它的 JS API 不需要 rect**：几何由固件按屏幕/视频层决定，
App 只负责「开始播 / 暂停 / seek / 倍速 / 收事件」。

对照三种已知做法：

| 做法 | 画在哪 | 控件能不能盖上去 | 代表 |
|---|---|---|---|
| **固件视频层（本文）** | UI 层**下面**的硬件层 | 能（UI 透明区露出画面） | 视频播放器 1.4.0 |
| 直写 `/dev/fb0` | 整个屏幕 | 不能（一重绘就盖掉） | douyin 的 `libjsapi_better_video.so` |
| `waylandsink` 自建窗口 | 自己的顶层窗口 | 不能（是另一个窗口，就是我们现在这样） | 我们现在的 `VideoBridge` |

---

## 7. 一个保留意见：JS 到底怎么 import

`.rodata` 里的模块名是 `videoplayer` 和 `cvplayer`，但 `index.js.bin` 的原子表里
**找不到这两个字符串**，也找不到 `requestVideoPlayer`。能找到的是：

```
$service_proxy, logmanager, soundPlayer, buttonEvent, headSetInfo, custom, env, …
```

也就是说：**这个 App 的页面并不直接 import 这两个模块**

—— 它走的是 `$service_proxy` + `falcon://…/video-service` 的服务调用。
那两个模块是给**别的调用方**（或别的页面/版本）准备的，本包里没有直接使用者。

这也意味着：这两个模块**有没有在固件里常驻，本包无法证明**
（它们是随包带的 `.so`，随 App 一起被宿主 `dlopen` 的）。
真要确认，只能上真机看（§8）。

---

## 8. 落到我们（PenMusic）身上：三条路

我们现在的处境是 `waylandsink` 自己开了个窗口。按收益/风险排序：

### 路线 A：借固件的同一套（如果它在我们机上存在）

```sh
# 真机上跑这三条，一次就能定性
ls -l /usr/lib/libyddal_common_videoplayer.so /usr/lib/libyddal_business.so 2>&1
ls /etc/miniapp/jsapis/ 2>&1                       # 看有没有常驻的 jsapi 模块
ubus list 2>/dev/null | grep -iE 'video|media|play'  # 看总线上的服务名
```

- 三个都有 → 我们可以直接 `dlopen("libyddal_common_videoplayer.so")`，
  但**还缺头文件**（类的方法走 vtable，符号里看不出来）。要么找厂商要头/文档，
  要么逆向。**这是唯一能真正做到「和系统播放器一模一样」的路。**
- 只有 jsapi 模块在 `/etc/miniapp/jsapis/` → 最省事：
  我们 `await import('videoplayer')` 就能用，一行原生代码都不用写。
- 都没有 → 这条路对我们不成立（这个包是给 RK3566 那台机器编译的）。

### 路线 B：KMS 视频平面（`kmssink`）

固件是 Rockchip（`mppvideodec` 就是 RK 的硬解），`kmssink` 能直接把帧送到
**DRM 平面**上 —— 平面在 UI 层下面，和路线 A 的层次关系一样。
参数是 `plane-id` / `connector-id` / `render-rectangle=<x,y,w,h>`，
不需要任何宿主钩子。

- 前提：固件里有 `kmssink` 插件（1.3.2 的能力自检会直接告诉我们）、
  并且我们有权限打开 `/dev/dri/card0`。
- 代价：控制栏必须留在平面之外（比如把平面高度设成 254−64），
  否则平面会把控件盖住（平面没有 alpha）。

### 路线 C：借宿主的 `wl_surface`（子表面）

如果宿主导出了 `jquick_get_wayland_display` / `jquick_get_wayland_main_surface`
（CloudBrowser 就是靠这两个把画面挂进 App 主表面的），
我们可以 `wl_subsurface` 把 `waylandsink` 的画面挂到我们自己的页面上。
这条路最完美，但**完全取决于宿主有没有导出** —— 一行 `nm -D` 就能验证。

### 建议的顺序

1. 先跑 §8 的三条命令 + 1.3.2 的「内核能力」那行，
   确认 `kmssink` / `waylandsink` / `mppvideodec` 到底有什么；
2. 有 `kmssink` 就先上路线 B（不依赖任何宿主配合，收益立刻可见）；
3. 同时探一下 `jquick_get_wayland_*` 是否存在（路线 C，一行 dlsym）；
4. 路线 A 只在确认固件带 YDAL 播放器、且拿得到头文件时才考虑。

---

## 9. 复现命令

```bash
# 列条目
node .tools_tmp/vp-extract.js

# 解出关键文件到 .tools_tmp/videoplayer/
node .tools_tmp/vp-extract.js manifest.json \
  libs/libjsapi_videoplayer_177035910.so \
  libs/libbusiness_videoplayer_177035910.so \
  index.js.bin app.js.bin services/video-service.js.bin providers/video-player.js.bin

# 依赖与符号
wsl.exe --user root -e bash -lc "cd /mnt/d/dictionarypen/miniapp/musicplayer/.tools_tmp/videoplayer/libs && readelf -d *.so | grep NEEDED"
wsl.exe --user root -e bash -lc "cd /mnt/d/dictionarypen/miniapp/musicplayer/.tools_tmp/videoplayer/libs && readelf -sW *.so | awk '\$7==\"UND\"' | grep YDAL"

# 字符串（.so 与字节码原子表）
node .tools_tmp/cb-elf.js .tools_tmp/videoplayer/libs/libjsapi_videoplayer_177035910.so exports
```

`*.so.strings.txt`、`*.js.bin.str.txt` 都在 `.tools_tmp/videoplayer/` 下，
是上面结论的直接出处。
