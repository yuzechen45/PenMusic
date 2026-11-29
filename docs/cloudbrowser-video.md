# CloudBrowser 的视频播放是怎么做的（对 `CloudBrowser_v0.2.273_8001792669600001.amr` 的静态分析）

> 结论先行：**它播的不是「本地文件」，而是云端 Chromium 的画面——一路 H.264 流。**
> 解码一律交给 Rockchip 硬解（`mppvideodec`），显示有两条路：
> **贴进 Falcon 主表面的 Wayland 子表面**（`waylandsink`，进程内）或
> **直接扫到 KMS 平面**（`kmssink`，带 `render-rectangle`）。
> 云端串流那一半跑在**独立子进程**里，配一份**随包自带的 GStreamer 1.22 运行时**。
>
> 全文基于二进制静态取证（无真机、无运行日志）。取证脚本见文末「复现」。

---

## 1. 包里的东西

| 项 | 值 |
|---|---|
| 安装包 | `CloudBrowser_v0.2.273_8001792669600001.amr`，44,275,659 字节，82 个条目（zip） |
| manifest | `appid 8001792669600001`、`version 0.2.273` |
| 原生模块 | `libs/libjsapi_cloudbrowser_1611616640.so`（20,232,472 字节）、`libs/libjsapi_cloudbrowser_keyboard_1611616640.so`（5,066,392 字节） |
| ABI | **ELF64 / aarch64**（e_machine=183），`ET_DYN`，只依赖 `libc/libm/libdl/libpthread/libstdc++/libgcc_s` |
| RUNPATH | `/userdisk/miniapp/data/mini_app/pkg/8001792669600001/a/libs/` |

`.text` 只有 512,888 字节，而 `.data` 有 **18,502,832 字节** —— 里面塞了一整个 **tar 包**。

## 2. `.data` 里的内嵌 tar：一份私有媒体运行时

tar 头在偏移 `2,565,992`，**29 个成员 / 17,081,590 字节负载**：

| 成员 | 字节 | 来源（`runtime-manifest.json` 自述） |
|---|---:|---|
| `bin/cloudbrowser-moonlight-player` | 279,960 | `cloudbrowser-receiver`（0755，sha256 `4ae02b61…6502`） |
| `lib/libcloudbrowser-wayland.so` | 19,872 | `cloudbrowser-wayland-presenter` |
| `lib/libgstreamer-1.0.so.0` | 1,578,824 | `gstreamer-core-1.22.0` |
| `lib/libgstvideo` `libgstbase` `libgstrtp` `libgstapp` `libgstaudio` `libgstnet` `libgsttag` | 94K–937K | `gst-base-source-1.22.0` |
| `lib/libglib-2.0` `libgio-2.0` `libgobject` `libgmodule` `libgthread` | 8K–2.3M | `glib-2.74.6` |
| `lib/libcrypto.so.3` `libssl.so.3` | 4.7M / 733K | `openssl-3.0.20` |
| `lib/libffi.so.7` `libpcre2-8` `libz.so.1` | — | `libffi-runtime-3.3` / `pcre2-10.42` / `zlib-1.2.13` |
| `plugins/libgstcoreelements.so` `libgstrtp.so` `libgstrtpmanager.so` `libgstapp.so` | 9K–766K | `gstreamer-core` / `gst-good-source` 1.22.0 |
| `runtime-manifest.json` `audit-report.json` | — | `glibcMax: 2.17` |

**关键点**：运行时里**没有** `mppvideodec`、`kmssink`、`waylandsink` ——
它们来自**固件的插件目录**（`/usr/lib/gstreamer-1.0`）。CloudBrowser 自带的是「新核心 + 通用插件」，
硬件解码/显示仍用固件插件（GStreamer 插件 ABI 在 1.x 内向后兼容，1.14 编的插件能被 1.22 核心加载）。

---

## 3. 进程模型：一个进程内 + 一个子进程

`custom_init_jsapis` 注册的模块有 `FileDownloader` / `VideoTransport` / `LogCollector` / `NativeStorage` /
`PhotoLibrary` / `DeviceIdentity`，**只有 `VideoTransport` 与视频有关**。它有两种执行形态：

### 3.1 形态 A：进程内（网页视频 / 本地视频）

管线由 `.so` 自己用 `gst_parse_launch` 拼（用的是**固件**的 GStreamer）：

```
souphttpsrc location=<https 地址> ssl-strict=true timeout=6
  ! tsdemux name=demux latency=0
  ! queue max-size-buffers=2 leaky=downstream
  ! h264parse config-interval=-1 disable-passthrough=true
  ! mppvideodec [plane-id=…]
  ! queue max-size-time=200000000 leaky=downstream
  ! <sink>
（音频支：demux. ! aacparse ! audioconvert ! audioresample ! alsasink|fakesink）
```

入口分两种，靠校验串区分：

| 入参 | 校验失败文案 | 走哪条 |
|---|---|---|
| HTTPS 地址 | `url must be an HTTPS address`、`url contains an invalid character` | `souphttpsrc`（HLS/MPEG-TS） |
| 私有文件描述符 | `invalid private video descriptor` | `fdsrc fd=%d` |

另有 `videoCodec must be h264 or h265`、`rotation is invalid`、`uiRotation is invalid`、
`render rectangle exceeds the supported display bounds`、`video rectangle is outside the Falcon display profile`。

### 3.2 形态 B：子进程（云端串流 / Moonlight）

首次运行时把内嵌 tar 解到 `/tmp/cloudbrowser-media`，逐条校验（`truncated tar header`、
`tar checksum mismatch`、`unsafe tar path`、`unsupported tar entry`、`missing the tar terminator`），
用 `/tmp/.cloudbrowser-media.lock` 互斥，写戳 `.cloudbrowser-runtime-sha256`
（`b4f74f74d1396e8113b9d1e386bb725f3e4ee4e24b84414100fcf7b60c640142`），
`staging → 备份 → 原子替换`，最后 `chmod 755` 接收器。

然后 `posix_spawnp` 拉起 `/tmp/cloudbrowser-media/bin/cloudbrowser-moonlight-player`，环境变量：

```
LD_LIBRARY_PATH  = /tmp/cloudbrowser-media/lib[:原值]
GST_PLUGIN_PATH  = /tmp/cloudbrowser-media/plugins:/usr/lib/gstreamer-1.0
GST_REGISTRY     = /tmp/cloudbrowser-media-registry.bin
GST_REGISTRY_FORK= no
CLOUDBROWSER_MEDIA_RECEIVER = …
```

（`GST_REGISTRY` 固定是为了不每次全量扫插件，首帧更快；`GST_REGISTRY_FORK=no` 防止 fork 抢锁。）

接收器的完整用法串：

```
usage: <receiver> MOONLIGHT_URL PLANE ROTATION X Y WIDTH HEIGHT LATENCY_MS VIDEO_CODEC
                  [MUTED EPOCH SEPARATE_AUDIO SPEAKER_DISABLED CONNECTOR]
```

`--prepare` 是「预建解码管道」，之后 stdin 上发 `attach` / `attach-moonlight` / `attach-audio` /
`attach-moonlight-audio` 挂流；失败文案 `prepare requires a Moonlight receiver`、`invalid prepared session`、
`prepare-expired`、`Moonlight pipe failed: `、`Wayland video pipe failed`、`posix_spawnp failed: `。

**这一层是它对「笔上不敢在 JS 线程里跑 GStreamer」的答案**：阻塞、解码、显示全在子进程，
JS 只收 JSON 行事件（`media-stats {...}`、`input-result`、`input-state`、`audio-route`、`receiver-exit`…）。

---

## 4. 显示：两条路，都是「不写 /dev/fb0」

### 4.1 Wayland 子表面（主用，进程内）

`.so` 先向宿主要两个东西：

```
jquick_get_wayland_display        /* Falcon 宿主的 wl_display* */
jquick_get_wayland_main_surface   /* Falcon 宿主的 wl_surface*（当前页面的主表面） */
```

拿不到就 `Falcon Wayland presenter is unavailable`；配错就 `invalid Falcon display configuration`。

然后从 `/tmp/cloudbrowser-media/lib/libcloudbrowser-wayland.so` 载入 presenter，它建的管道是：

```
fdsrc fd=%d ! h264parse config-interval=-1 ! mppvideodec name=decode
             [rotation=%d / ! videoflip method=%d]
             ! queue max-size-buffers=1 max-size-bytes=0 max-size-time=0 leaky=downstream
             ! waylandsink name=video sync=false
```

（HEVC 时 `h265parse`；presenter 导出 `cb_wayland_video_open/close/pause/stats`。）

显示靠三件事：
1. `wl_compositor` + `wl_subcompositor` 在**宿主的 wl_surface 上挂一个子表面**；
2. `wl_shm` 池用 `/tmp/cloudbrowser-wayland-XXXXXX`（`mkstemp` + `ftruncate` + `write` → `wl_shm_pool` → `wl_buffer`），
   即 **shm 拷帧**，不是 dmabuf 零拷贝；
3. 把 `wl_display` 塞进 GStreamer 上下文（`GstWlDisplayHandleContextType` / `GstWaylandDisplayHandleContextType`，
   字段 `handle` / `display`），再 `gst_video_overlay_set_window_handle` + `gst_video_overlay_set_render_rectangle`。

意义：**视频画在应用自己的 Wayland 子表面里**，Falcon UI 照常刷新，控制栏、弹层都不用让位，
也不需要每帧重绘 —— 这是它敢做「视频上叠 UI」的根本原因。

### 4.2 KMS 平面（备路 / 云端串流）

`kmssink(driver-name=rockchip, connector-id=%d, plane-id=%d, render-rectangle=<x,y,w,h>, rotation=%d)`，
日志串直接暴露挑平面的过程：

```
kms-selected driver=rockchip connector=%d plane=%d rectangle=%d,%d,%d,%d rotation=%d
```

失败分支说明它**自己枚举 DRM、自己挑平面**，并有「别乱抢」的策略：

```
KMS discovery failed: 
no configured Rockchip KMS display
multiple Rockchip displays require an explicit connector policy
multiple Rockchip cards require an explicit DRM device policy
required %s hardware decode element is unavailable
```

解码器不存在就**硬失败**，不悄悄软解。

### 4.3 三路数据来源

| 来源 | 管道头 | 用途 |
|---|---|---|
| Moonlight（RTP） | `rtph264depay` / `rtph265depay` → `h264parse`/`h265parse` → `appsrc` | 云端画面主流，自带 FEC/抖动缓冲 |
| HLS / MPEG-TS | `souphttpsrc … ! tsdemux … ! h264parse disable-passthrough=true` | 网页 `<video>` / 直播 |
| 本地文件描述符 | `fdsrc fd=%d` | 已下载/已缓存，**传 fd 不传路径** |

音频：`aacparse → audioconvert → audioresample → alsasink`（`fakesink` 用于只看画面）；
Moonlight 下是 Opus（`Opus stream connected using %s audio`）；
蓝牙输出会改缓冲（`Bluetooth output buffer %d ms, period %d ms (%s audio)`，扬声器是
`speaker output buffer 80 ms, period 20 ms (TCP audio)`），拿不到蓝牙就
`Bluetooth audio is not ready; using local audio` —— **音频出问题绝不拖垮画面**。

---

## 5. 暴露给 JS 的面

| 方法 | 参数 | 作用 |
|---|---|---|
| `prepare(obj)` | 配置对象 | 预建解码会话（`autoPlane`/`videoCodec`/`latencyMs`/`moonlight`/`separateAudio`…） |
| `start(obj)` | 同上 | 真正起播 |
| `setVideoPaused(bool)` | 布尔 | 暂停/继续 |
| `setVideoWidth(num)` | 数字 | 通知渲染宽度 |
| `setOverlayRects(arr)` | 矩形数组 | 控制栏出现时把画面缩到上/下一条 |
| `setMuted(bool)` / `setSpeakerDisabled(bool)` | 布尔 | 音频 |
| `sendInput(obj)` | 事件对象 | 触摸/按键转给云端（`focus` / `moveSeq` / `controlSeq`） |
| `setStreamQuality(…)` | 质量档 | 动态码率 |
| `getBackgroundStatus` / `enterBackground` / `leaveBackground` / `enableBackground` | — | 后台续播（`/tmp/mp3playing`、`background-audio 1/0`） |

配置键（从校验串逆推）：`videoCodec`、`autoPlane`、`latencyMs`、`startupEpoch`、`speakerDisabled`、
`separateAudio`、`moonlight`、`audioMuted`、`streamQuality`、`epoch`。

设备档案（`DeviceIdentity.readDeviceProfile()`）直接给出显示几何：
`logicalWidth/Height`、`physicalWidth/Height`、`rotation`、`uiRotation`、`xOffset/yOffset`、
`kmsX/kmsY/kmsWidth/kmsHeight`、`planeId`、`autoPlane`、
`kmsInfo{driver, connectorId, crtcId, uiPlaneId, modeWidth, modeHeight}`、
**`videoOutput ∈ {moonlightVideo, wayland}`**、`maxVideoFrameRate`、`viewPortWidth`、`webrtcLatencyMs`。
—— 那两个枚举值就是第 4 节的主路/备路，**由原生侧探测完再告诉 JS**。

统计是自描述 JSON：

```json
media-stats {"startupEpoch":…,"browserPresentedFrames":…,"processId":…,"decodedFrames":…,
 "presentedFrames":…,"droppedFrames":…,"queueDepth":…,"jitterBufferMs":…,"sampleTimeMs":…,
 "videoBytes":…,"audioBytes":…,…}
```

---

## 6. 这套做法对我们（PenMusic）意味着什么

| 它的做法 | 我们的现状 | 可移植性 |
|---|---|---|
| 借宿主 `jquick_get_wayland_display` / `jquick_get_wayland_main_surface`，在**应用自己的主表面上挂子表面**，`waylandsink` 画进去 | 我们用 `waylandsink` 但自己造窗口（`window-width/height`），没有子表面，也没接宿主 | ★★★ **最值得抄**：画在自家表面里，UI 与视频天然共存 |
| `kmssink` 直出平面 + `render-rectangle` | douyin 是写 `/dev/fb0` | ★★★ 备路；不占 fb0 就不和 Falcon 抢画面 |
| `fdsrc fd=%d` 传描述符 | 我们传路径（`filesrc location="…"`） | ★★★ 立刻能改：免转义、免空格/引号 |
| 云端串流整条链放**子进程**，JS 只收 JSON | 我们在 `JQAsyncInfo` 异步线程里直接跑 `gst_parse_launch` | ★★☆ 异步线程不阻塞 JS，但一次 `play` 失败会拖住整条链 |
| 自带 GStreamer 1.22 + 插件（17 MB） | 依赖固件 1.14.4 + 固件插件 | ★★☆ 能抄但 +17 MB，且要先确认固件有我们要的元件 |
| `GST_REGISTRY` 固定、`queue leaky=downstream`、`config-interval=-1` | 部分没有 | ★★☆ 细节可对齐 |
| 元素缺失硬失败并报清原因 | 我们候选链重试 | ★☆☆ 各有取舍 |

**风险与前提（都必须真机验证）**：

1. **宿主钩子是否存在**：`jquick_get_wayland_display` / `jquick_get_wayland_main_surface` 是 Falon 宿主导出的
   C 符号。我们同一套宿主大概率也有，但要 `dlsym(RTLD_DEFAULT, …)` 实测。
2. **固件有没有 `waylandsink` / `kmssink`**：runtime 里没有这两个插件 → 来自 `/usr/lib/gstreamer-1.0`。
   这是「这批笔固件里有」的强证据，我们仍要 `gst-inspect-1.0 waylandsink` / `kmssink` 核实。
3. **架构**：CloudBrowser 只出 aarch64、`glibc ≤ 2.17`。我们两套架构都要出，arm32 自带运行时要自己编 32 位 GStreamer。
4. **体积**：+17 MB，安装包 1.07 MB → ~18 MB。

---

## 7. 复现（我用的取证脚本）

```bash
# 1) 从 .amr（zip）里挑条目解出
node .tools_tmp/cb-extract.js libs/libjsapi_cloudbrowser_1611616640.so manifest.json

# 2) 从 .so 的 .data 里把内嵌 tar 解出来（29 个成员）
node .tools_tmp/cb-tar.js

# 3) ELF 头 / NEEDED / 导出符号 / 可打印字符串
node .tools_tmp/cb-elf.js .tools_tmp/cloudbrowser/libs__libjsapi_cloudbrowser_1611616640.so exports
```

解出的接收器 sha256 = `4ae02b61d57bc050e804b1e43e92dbc84d0ae964c12564c63fe466803a086502`，
与 `runtime-manifest.json` 自述一致 → 抽取无损。

**未验证**：本机无笔、无 DRM 设备。以上全部来自二进制静态分析（字符串、符号、ELF 结构、内嵌 tar），
没有一条来自运行日志。
