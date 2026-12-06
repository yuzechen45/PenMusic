// Copyright (C) 2025 Template Author
//
// This file is part of local-music-player.
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <atomic>
#include <mutex>
#include <atomic>
#include <mutex>
#include <string>
#include <thread>
#include <thread>

/**
 * 视频播放内核（GStreamer 版）。
 *
 * ## 为什么要自己写
 *
 * 视频模式的第一个版本借用了第三方随包模块 `libjsapi_better_video.so`
 * （FFmpeg 解码 + 直写 `/dev/fb0`）。它在作者的机器上工作，但：
 *   - 只有 **armv7**，本项目用户的笔是 **aarch64**，加载不了；
 *   - 更糟的是宿主遇到不认识的模块名时 `import()` 既不 resolve 也不 reject，
 *     一调用就把 JS 线程卡死（页面永远停在「正在检查播放内核」）。
 *
 * 所以改成**本工程自己的原生模块**：不再依赖任何第三方 `.so`，也不引入新的
 * 模块名 —— 挂在本工程已有的 `custom` 模块里（`custom.VideoBridge`），
 * 走的是早就验证过能加载的那条路。
 *
 * ## 为什么用 GStreamer 而不是 FFmpeg
 *
 * 这台固件自带 GStreamer 1.14 + Rockchip 硬解，厂商示例就是
 *
 *   filesrc ! qtdemux ! h264parse ! mppvideodec ! waylandsink
 *
 * 用它的好处是**控制能力齐全**：真正的 pause、seek、位置/时长查询都由
 * GStreamer 的时钟与事件机制提供，不需要我们自己算。自己用 FFmpeg 写播放器
 * 则要处理解复用、解码、缩放、A/V 同步、帧缓冲（还要算旋转/像素格式），
 * 在没有真机可测的情况下几乎不可能一次做对。
 *
 * ## 为什么所有符号都是 dlopen 拿的
 *
 * 交叉工具链（buildroot 2018.11）的 sysroot 里**没有** GStreamer 的头和库，
 * 链接时拿不到 `-lgstreamer-1.0`。而 GStreamer 1.x 的全部类型都是不透明指针、
 * 全部函数都是 C 符号，ABI 在整个 1.x 系列里稳定 —— 所以运行时 `dlopen`
 * 固件里的 `libgstreamer-1.0.so.0` + `libglib-2.0.so.0`、逐个 `dlsym` 是
 * 最稳的做法（也正好和那个第三方模块 dlopen FFmpeg 的思路一致）。
 *
 * 代价：只能用手写声明，函数签名必须**逐字**对得上；新增能力要先确认
 * 目标固件的 GStreamer 版本里有这个符号（1.14 为基线），否则用 `optional()`
 * 拿，拿不到就降级。
 */

/** 起播参数（与 JS 侧 `custom.VideoBridge.play(JSON)` 一一对应） */
struct VideoOptions
{
    std::string path;
    int screenW = 800;
    int screenH = 254;
    int rectX = 0;
    int rectY = 0;
    int rectW = 800;
    int rectH = 254;
    /**
     * 控制栏是否可见。
     *
     * 这是**界面唯一的几何输入**：画面矩形由内核按视频比例自己算（见
     * `fitRect`），控制栏可见时给它留出底部一条，隐藏时铺满整屏。
     * 同时它也决定「推不推位置事件」—— 控制栏看不到的时候一次 JS 都不碰，
     * 因为 Falcon UI 每重绘一次就会把视频帧盖掉（详见 video.vue 文件头）。
     */
    bool controls = true;
    /** 倍速（1.0 = 原速） */
    double rate = 1.0;
    /** 0..100（当前实现不使用，保留给以后的音量元件） */
    int volume = 70;
    /**
     * 「贴到应用自己的界面里」——CloudBrowser 那条路。
     *
     * 为真时先问宿主要 `wl_display` 与主表面（`jquick_get_wayland_display` /
     * `jquick_get_wayland_main_surface`），把 display 作为 GstContext 交给
     * `waylandsink`，再把主表面当 overlay 句柄传下去 —— waylandsink 会在
     * 它上面挂一个子表面，画面就落在应用窗口里，而不是另开一个 gst 窗口。
     *
     * 拿不到钩子、或没装 `waylandsink`、或没有 `libgstvideo` 时**自动退回**
     * 原来的行为（waylandsink 自建窗口 / kmssink / fakesink），不会因此放不出来。
     */
    bool hostSurface = false;
    /**
     * 显示后端（界面在设置里选，默认 0 自动）：
     *
     *   0 = 自动：先试「贴宿主主表面」，不行退 KMS 平面，都不行就报错
     *   1 = 贴宿主主表面：只走 waylandsink + GstContext + GstVideoOverlay
     *   2 = KMS 平面：只走 kmssink（画面由 DRM 平面直接扫描出去，不经过任何合成器）
     *   3 = 独立窗口：waylandsink 自己开窗口 —— 这不是「应用内播放」，
     *       只在确认前两种在这台机器上都不成立时，由用户显式选择
     *
     * 为什么把「选哪条路」交给用户而不是自动嗅探：这三条路的失败方式完全不同
     * （无画面 / 盖住 UI / 多一个窗口），内核猜错一次就是一轮 9 分钟的编译验证。
     * 明确的选择 + 明确的一句话结论，比「聪明」的自动降级更容易定位。
     */
    int sinkMode = 0;
    std::string audioDevice;
    int alignmentY = 0;
};

/** 一次状态快照 */
struct VideoStatus
{
    bool ok = false;
    bool playing = false;
    bool paused = false;
    bool eos = false;
    /** 解码出来的画面尺寸（拿不到 caps 时退回播放矩形） */
    int videoW = 0;
    int videoH = 0;
    /** 秒 */
    double position = 0;
    double duration = 0;
    /** explicit-h264 / explicit-hevc / explicit-generic（贴宿主表面时带 @host） */
    std::string backend;
    std::string error;
    /** 当前画面矩形（内核算的，界面只用来画控制栏 / 排错，不参与播放） */
    int rectX = 0;
    int rectY = 0;
    int rectW = 0;
    int rectH = 0;
    /** 显示层的一句话结论：接没接到宿主主表面、为什么没接上 */
    std::string hostNote;
    /** 屏幕与「控制栏是否可见」—— 界面据此排版，不用自己记 */
    int screenW = 0;
    int screenH = 0;
    bool controls = true;
};

/**
 * 事件出口 —— 原生线程 → JS 的那条单向通道。
 *
 * 视频页以前每 500ms 调两次 JSAPI（`position()` + `status()`）来刷进度条，
 * 一次往返就是一次 Promise + 一次 Bson 编解码；在词典笔这种单核 A35 上，
 * 这点开销会直接吃掉解码线程的时间片（画面一顿一顿的）。
 *
 * 现在反过来：内核自己有一个 4 Hz 的取样线程，只在**需要的时候**（控制栏
 * 可见）调 `publishJSON` 把一行 JSON 推给 JS，JS 侧一次轮询都不用做。
 * `JQ_PUBLISH_TYPE_ASYNC` 保证跨线程投递是安全的。
 */
class VideoEventSink
{
public:
    virtual ~VideoEventSink() = default;
    virtual void emitVideoEvent(const std::string &topic, const std::string &json) = 0;
};

/**
 * 播放器（进程内单例）。
 *
 * 线程约定：所有公开方法都可能被 JSAPI 的异步线程调用，内部用互斥量串行化；
 * `play()` 会阻塞到 preroll 完成（最多 3 秒），只能从异步接口调。
 */
class VideoBridge
{
public:
    static VideoBridge &instance();

    /** 起播（阻塞到 preroll 或失败）；返回 false 时 `out->error` 有原因 */
    bool play(const VideoOptions &options, VideoStatus *out);

    bool pause();
    bool resume();
    bool stop();

    /** 跳转（秒）—— 这是自研之后**新拿回来**的能力：gst-launch 没有 seek */
    bool seek(double seconds);
    bool setRate(double rate);
    bool setView(int x, int y, int w, int h);
    bool setViewport(double zoom, double x, double y);
    bool setAlignment(int y);

    /** 轻量快照（位置/时长要现查，别的都是缓存） */
    VideoStatus status();

    double position();
    double duration();

    /** 当前是否有活跃管道 */
    bool active();

    /**
     * 内核能力一行字：`gst=1.14.4 elements=mppvideodec+,waylandsink-…`
     *
     * 诊断用。加载失败时返回失败原因（不会抛）。
     */
    std::string capabilities();

    /**
     * 事件出口（传 nullptr 表示不推）。
     *
     * 内核的节拍线程只认这个接口，不认识 QuickJS —— 投递到 JS 线程是
     * 实现方（`JSVideoBridge`）的事，见 `VideoEventSink` 的注释。
     */
    void setEventSink(VideoEventSink *sink);

    /**
     * 控制栏显示 / 隐藏。
     *
     * 这是「视频播放器」那套做法的关窍：**画面矩形与事件推送都由这一个开关
     * 决定**，JS 只负责画控制栏，既不参与布局、也不轮询位置。
     *   隐藏 → 画面铺满整屏，内核一个字节都不推（JS 线程彻底空闲）；
     *   显示 → 画面缩到上方，按 4 Hz 推 `onPosition`。
     */
    bool setControls(bool visible);

    /**
     * 按比例把 `videoW×videoH` 装进 `screenW×screenH`（contain，居中）。
     *
     * `bar` 为真时底部留出控制栏的高度（屏高的 26%，最少 24px）。
     * 画面尺寸未知（0）时直接返回整块可用区域。
     */
    static void fitRect(int screenW, int screenH, int videoW, int videoH, bool bar,
                        int *x, int *y, int *w, int *h);

    /** 「贴到宿主主表面」的结果（诊断用；没试过时为空） */
    std::string hostNote();

private:
    VideoBridge() = default;
    ~VideoBridge();
    VideoBridge(const VideoBridge &) = delete;
    VideoBridge &operator=(const VideoBridge &) = delete;

    bool ensureLoaded();
    void *launchPipeline(const std::string &text, const char **errorOut);
    void teardownLocked();
    void *currentStateLocked();
    int queryInt(void *element, bool wantPosition);
    void refreshGeometryLocked();
    /**
     * 组装「当前状态」——**调用方必须已持锁**。
     *
     * 单独拆出来是为了修一个真机上必然会挂的死锁：`play()` 全程持锁，而它
     * 结尾要回填一份状态；如果直接调公开的 `status()`，那就是同一线程对同一把
     * 非递归互斥量再 lock 一次 —— 行为未定义，实机上表现为「点了播放，页面一直
     * 停在『正在起播…』、画面没有、也不报错」。同理的还有 `setRate()`。
     */
    VideoStatus statusLocked();
    /** 变速——调用方必须已持锁（`setRate()` 是它的加锁外壳） */
    bool setRateLocked(double rate);
    std::string buildPipeline(const std::string &path, int variant,
                              const std::string &sink, const std::string &audioSink);
    /** 把宿主的 wl_display / wl_surface 接到 sink 上（返回是否接成功） */
    bool attachHostSurface(void *sink, const VideoOptions &options);

    /** 落地一个渲染矩形（窗口尺寸 + 子表面位置），调用方必须已持锁 */
    bool applyRectLocked(int x, int y, int w, int h);
    bool applyViewportLocked();
    void configureOutputLocked();
    /** 起 / 停取样线程。**不要在持锁时调用**（join 会和线程抢同一把锁） */
    void startTicker();
    void stopTicker();
    void tickerLoop();
    void publishEvent(const std::string &topic, const std::string &json);

    void *pipeline_ = nullptr;
    int state_ = 0; /* 0 未知；1=NULL 2=READY 3=PAUSED 4=PLAYING */
    bool eos_ = false;
    /**
     * 当前用的哪种 sink：0 = 窗口型（waylandsink，认 window-width/height），
     * 1 = KMS 平面（kmssink，认 render-rectangle），2 = fakesink（只出声）。
     *
     * 这个区别是必须的：两种 sink 改矩形的**属性名和类型都不一样**，
     * 拿 waylandsink 的属性去设 kmssink，GLib 只会打一条警告然后什么都不做 ——
     * 表现就是「控制栏唤出后画面不收缩，被 UI 盖掉」。
     */
    int sinkKind_ = 0;
    std::string backend_;
    std::string error_;
    int videoW_ = 0;
    int videoH_ = 0;
    double zoom_ = 1;
    double panX_ = 0;
    double panY_ = 0;
    int displayRotation_ = 0;
    int displayX_ = 0;
    int displayY_ = 0;
    int displayW_ = 0;
    int displayH_ = 0;
    int alignmentY_ = 0;
    int screenDirection_ = 0;
    int screenOffsetX_ = -1;
    int screenOffsetY_ = -1;
    bool cropAvailable_ = false;
    bool panelFlipAvailable_ = false;
    bool panelScalerAvailable_ = false;
    int outputBufferW_ = 0;
    int outputBufferH_ = 0;
    int cropLeft_ = 0;
    int cropRight_ = 0;
    int cropTop_ = 0;
    int cropBottom_ = 0;
    /** 上一次「贴到宿主表面」这件小事的结果（诊断用，不影响播放） */
    std::string hostNote_;
    VideoOptions last_;

    /* ---------------- 事件推送（native → JS） ---------------- */
    /** 事件出口；用 sinkGuard_ 保护，销毁时先清空再停线程 */
    VideoEventSink *sink_ = nullptr;
    std::recursive_mutex sinkGuard_;
    std::thread ticker_;
    std::atomic<bool> tickerStop_{true};
    /** 控制栏可见性：false 时节拍线程直接空转，不碰 GStreamer、不碰 JS */
    std::atomic<bool> controlsVisible_{true};
    /** 上一次推出去的位置（毫秒）；-1 表示还没推过 */
    std::atomic<int> lastPubMs_{-1};
    /** 结束事件只推一次 */
    std::atomic<bool> completed_{false};
    /** 画面尺寸已知后是否已经按比例摆过位置（只摆一次，避免每帧都写属性） */
    std::atomic<bool> rectFitted_{false};
};
