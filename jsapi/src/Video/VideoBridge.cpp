// Copyright (C) 2025 Template Author
//
// This file is part of local-music-player.
// SPDX-License-Identifier: GPL-3.0-or-later

#include "Video/VideoBridge.hpp"
#include "Video/VideoGeometry.hpp"
#include "Media/AudioOutput.hpp"
#include "nlohmann/json.hpp"

#include <dlfcn.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <mutex>
#include <vector>

namespace
{
    /* ---------------- GStreamer / GLib 的手写声明 ----------------
     *
     * 全部类型都是不透明指针（GstElement* / GstPad* / GstCaps* …），
     * 所以只要**签名**对得上就行，不需要任何头文件。数值常量取自
     * GStreamer 1.x 的公开枚举（1.0 起没变过）。
     */
    constexpr int GST_STATE_NULL_ = 1;
    constexpr int GST_STATE_READY_ = 2;
    constexpr int GST_STATE_PAUSED_ = 3;
    constexpr int GST_STATE_PLAYING_ = 4;

    constexpr int GST_FORMAT_TIME_ = 3;

    constexpr int GST_SEEK_FLAG_FLUSH_ = 1 << 0;
    constexpr int GST_SEEK_FLAG_ACCURATE_ = 1 << 1;

    constexpr int GST_SEEK_TYPE_NONE_ = 0;

    constexpr int GST_STATE_CHANGE_FAILURE_ = 0;
    constexpr int GST_STATE_CHANGE_SUCCESS_ = 1;
    constexpr int GST_STATE_CHANGE_ASYNC_ = 2;
    constexpr int GST_STATE_CHANGE_NO_PREROLL_ = 3;

    /* GLib 基本类型 id：G_TYPE_POINTER = 68（4 + 4*16）。只能写数字 ——
       交叉工具链的 sysroot 里没有 glib 的头文件，这个值在 GLib 2.x 里是稳定的。 */
    constexpr unsigned long G_TYPE_POINTER_VALUE = 68;

    using GstInit = void (*)(int *, char ***);
    using GstParseLaunch = void *(*)(const char *, void **);
    using GstSetState = int (*)(void *, int);
    using GstGetState = int (*)(void *, int *, int *, unsigned long long);
    using GstQueryInt = int (*)(void *, int, long long *);
    using GstSeekSimple = int (*)(void *, int, int, long long);
    using GstSeekRate = int (*)(void *, double, int, int, int, long long, int, long long);
    using GstUnref = void (*)(void *);
    using GstBinGetByName = void *(*)(void *, const char *);
    using GstGetStaticPad = void *(*)(void *, const char *);
    using GstPadGetCaps = void *(*)(void *);
    using GstCapsGetStructure = void *(*)(const void *, unsigned int);
    using GstStructureGetInt = int (*)(const void *, const char *, int *);
    using GstCapsUnref = void (*)(void *);
    using GstCapsFromString = void *(*)(const char *);
    /* 元件能力探测：factory_find 找到就说明插件在，metadata 拿长名字，unref 归还 */
    using GstFactoryFind = void *(*)(const char *);
    using GstFactoryMetadata = const char *(*)(void *, const char *);
    using GstVersionString = const char *(*)(void);
    using GObjectSet = void (*)(void *, const char *, ...);
    using GObjectGet = void (*)(void *, const char *, ...);
    using GFree = void (*)(void *);
    /* —— CloudBrowser 那条路要用的额外符号（全部可选） —— */
    using GstContextNew = void *(*)(const char *, int);
    using GstContextStructure = void *(*)(void *);
    using GstStructureSet = void (*)(void *, const char *, ...);
    using GstElementSetContext = void (*)(void *, void *);
    using GstContextUnref = void (*)(void *);
    using GstVideoOverlaySetWindowHandle = void (*)(void *, unsigned long);
    using GstVideoOverlaySetRect = int (*)(void *, int, int, int, int);
    using GstVideoOverlayPrepare = void (*)(void *);
    /* 按「属性字符串」赋值的通用入口。
       kmssink 的 render-rectangle 是 GstValueArray，`g_object_set` 只能按类型传，
       而我们不想在没头文件的情况下手拼 GValue —— 用它的字符串形式最省事：
       `gst_util_set_object_arg(sink, "render-rectangle", "0,0,800,190")`。 */
    using GstUtilSetObjectArg = void (*)(void *, const char *, const char *);
    /** 宿主导出的 Wayland 钩子：`void *jquick_get_wayland_display(void)` */
    using JqWaylandHook = void *(*)(void);

    /* `gst_util_set_object_arg`：按「属性字符串」赋值 —— 这是唯一能给
       GstValueArray 类型的属性（kmssink 的 `render-rectangle`）设值的通用入口。
       `g_object_set` 只认具体类型，硬塞 int 会把进程搞崩。缺了就退回旧行为。 */
    typedef void (*GstUtilSetObjectArg)(void *object, const char *name, const char *value);

    struct GstApi
    {
        bool ready = false;
        bool failed = false;
        std::string error;
        /** 读「真实画面尺寸」那一组符号是否齐（缺了就退回渲染矩形，不影响播放） */
        bool capsReady = false;

        GstInit init = nullptr;
        GstParseLaunch parseLaunch = nullptr;
        GstSetState setState = nullptr;
        GstGetState getState = nullptr;
        GstQueryInt queryPosition = nullptr;
        GstQueryInt queryDuration = nullptr;
        GstSeekSimple seekSimple = nullptr;
        GstSeekRate seek = nullptr;
        GstUnref unref = nullptr;
        GstBinGetByName binGetByName = nullptr;
        GstGetStaticPad getStaticPad = nullptr;
        GstPadGetCaps padGetCaps = nullptr;
        GstCapsGetStructure capsGetStructure = nullptr;
        GstStructureGetInt structureGetInt = nullptr;
        GstCapsUnref capsUnref = nullptr;
        GstCapsFromString capsFromString = nullptr;
        GstFactoryFind factoryFind = nullptr;
        GstFactoryMetadata factoryMetadata = nullptr;
        GstVersionString versionString = nullptr;
        GObjectSet objectSet = nullptr;
        GObjectGet objectGet = nullptr;
        GFree errorFree = nullptr;
        /* 给 GstValueArray 属性赋值用（kmssink 的 render-rectangle） */
        GstUtilSetObjectArg utilSetObjectArg = nullptr;

        /* GstContext：把宿主的 wl_display 交给 waylandsink（1.14 起有，缺了就退） */
        GstContextNew contextNew = nullptr;
        GstContextStructure contextStructure = nullptr;
        GstStructureSet structureSet = nullptr;
        GstElementSetContext elementSetContext = nullptr;
        GstContextUnref contextUnref = nullptr;
        /* GstVideoOverlay：拿主表面当窗口句柄 + 摆位置（libgstvideo 里的） */
        GstVideoOverlaySetWindowHandle overlaySetWindow = nullptr;
        GstVideoOverlaySetRect overlaySetRect = nullptr;
        GstVideoOverlayPrepare overlayPrepare = nullptr;
        GstVideoOverlayPrepare overlayExpose = nullptr;
    };

    GstApi &api()
    {
        static GstApi instance;
        return instance;
    }

    template <typename T>
    bool resolve(void *handle, const char *name, T *slot, bool required, std::string *error)
    {
        void *symbol = dlsym(handle, name);
        if (symbol == nullptr)
        {
            if (required && error != nullptr)
            {
                if (!error->empty())
                    *error += "、";
                *error += name;
            }
            return symbol != nullptr;
        }
        *slot = reinterpret_cast<T>(symbol);
        return true;
    }

    /** 惰性加载；失败会记住原因，避免每帧重复 dlopen */
    bool loadApi(std::string *error)
    {
        GstApi &a = api();
        if (a.ready)
            return true;
        if (a.failed)
        {
            if (error != nullptr)
                *error = a.error;
            return false;
        }

        void *gst = dlopen("libgstreamer-1.0.so.0", RTLD_NOW | RTLD_GLOBAL);
        if (gst == nullptr)
        {
            a.failed = true;
            const char *detail = dlerror();
            a.error = std::string("dlopen libgstreamer-1.0.so.0 失败: ") +
                      (detail != nullptr ? detail : "unknown");
            if (error != nullptr)
                *error = a.error;
            return false;
        }
        void *glib = dlopen("libglib-2.0.so.0", RTLD_NOW | RTLD_GLOBAL);
        void *gobj = dlopen("libgobject-2.0.so.0", RTLD_NOW | RTLD_GLOBAL);

        std::string why;
        bool ok = true;
        ok = resolve(gst, "gst_init", &a.init, true, &why) && ok;
        ok = resolve(gst, "gst_parse_launch", &a.parseLaunch, true, &why) && ok;
        ok = resolve(gst, "gst_element_set_state", &a.setState, true, &why) && ok;
        ok = resolve(gst, "gst_element_get_state", &a.getState, true, &why) && ok;
        ok = resolve(gst, "gst_element_query_position", &a.queryPosition, true, &why) && ok;
        ok = resolve(gst, "gst_element_query_duration", &a.queryDuration, true, &why) && ok;
        ok = resolve(gst, "gst_element_seek_simple", &a.seekSimple, true, &why) && ok;
        ok = resolve(gst, "gst_element_seek", &a.seek, true, &why) && ok;
        ok = resolve(gst, "gst_object_unref", &a.unref, true, &why) && ok;
        ok = resolve(gst, "gst_bin_get_by_name", &a.binGetByName, true, &why) && ok;

        /* 读「真实画面尺寸」这一组全是可选：GStreamer 1.x 的 gst_caps_unref 是宏
           （真正导出的是 gst_mini_object_unref），按函数名 dlsym 一定找不到。
           以前把它当硬依赖，于是整台机器报「符号不全」直接放不出来 ——
           现在缺任何一个就整组跳过，退回按渲染矩形报尺寸。 */
        bool capsOk = true;
        capsOk = resolve(gst, "gst_element_get_static_pad", &a.getStaticPad, false, nullptr) && capsOk;
        capsOk = resolve(gst, "gst_pad_get_current_caps", &a.padGetCaps, false, nullptr) && capsOk;
        capsOk = resolve(gst, "gst_caps_get_structure", &a.capsGetStructure, false, nullptr) && capsOk;
        capsOk = resolve(gst, "gst_structure_get_int", &a.structureGetInt, false, nullptr) && capsOk;
        resolve(gst, "gst_mini_object_unref", &a.capsUnref, false, nullptr);
        if (a.capsUnref == nullptr)
            resolve(gst, "gst_caps_unref", &a.capsUnref, false, nullptr);
        capsOk = (a.capsUnref != nullptr) && capsOk;
        a.capsReady = capsOk;
        resolve(gst, "gst_caps_from_string", &a.capsFromString, false, nullptr);

        /* 几何属性是「有就设、没有就算」——不是硬依赖 */
        resolve(gobj, "g_object_set", &a.objectSet, false, nullptr);
        resolve(gobj, "g_object_get", &a.objectGet, false, nullptr);
        ok = resolve(glib, "g_error_free", &a.errorFree, true, &why) && ok;

        /* CloudBrowser 那条路：把宿主的 wl_display 作为 GstContext 交给 waylandsink，
           再用 GstVideoOverlay 把宿主主表面当窗口句柄递给它。三个环节全是可选的，
           任何一件缺失就退回「waylandsink 自建窗口」。 */
        resolve(gst, "gst_context_new", &a.contextNew, false, nullptr);
        resolve(gst, "gst_context_writable_structure", &a.contextStructure, false, nullptr);
        resolve(gst, "gst_structure_set", &a.structureSet, false, nullptr);
        resolve(gst, "gst_element_set_context", &a.elementSetContext, false, nullptr);
        resolve(gst, "gst_context_unref", &a.contextUnref, false, nullptr);
        /* KMS 平面那条路：kmssink 的 render-rectangle 是数组属性，只能按字符串设 */
        resolve(gst, "gst_util_set_object_arg", &a.utilSetObjectArg, false, nullptr);
        void *gstvideo = dlopen("libgstvideo-1.0.so.0", RTLD_NOW | RTLD_GLOBAL);
        if (gstvideo != nullptr)
        {
            resolve(gstvideo, "gst_video_overlay_set_window_handle", &a.overlaySetWindow, false, nullptr);
            resolve(gstvideo, "gst_video_overlay_set_render_rectangle", &a.overlaySetRect, false, nullptr);
            resolve(gstvideo, "gst_video_overlay_expose", &a.overlayExpose, false, nullptr);
            resolve(gstvideo, "gst_video_overlay_prepare_window_handle", &a.overlayPrepare, false, nullptr);
        }

        /* 能力探测三件套：有就报「内核里到底有没有 mppvideodec / waylandsink」，
           没有不影响播放（只是诊断信息少一行） */
        resolve(gst, "gst_element_factory_find", &a.factoryFind, false, nullptr);
        resolve(gst, "gst_element_factory_get_metadata", &a.factoryMetadata, false, nullptr);
        resolve(gst, "gst_version_string", &a.versionString, false, nullptr);

        if (!ok)
        {
            a.failed = true;
            a.error = "GStreamer 符号不全：缺少 " + why;
            if (error != nullptr)
                *error = a.error;
            return false;
        }

        int argc = 0;
        char **argv = nullptr;
        a.init(&argc, &argv);
        a.ready = true;
        return true;
    }

    /**
     * 全局互斥量。
     *
     * **必须是递归的**：`play()` 持锁期间会回填状态、会应用倍速，那些辅助
     * 函数里只要再 lock 一次，非递归互斥量就是未定义行为（实机表现是「点了
     * 播放没反应、一直停在正在起播」）。拆 `*Locked()` 变体是正解，递归锁是
     * 兜底 —— 两层都留着：谁也保不住下一处改动会不会又绕回来。
     */
    std::recursive_mutex &guard()
    {
        static std::recursive_mutex instance;
        return instance;
    }

    /** GStreamer 的管道描述里用双引号包路径，并转义引号与反斜杠 */
    std::string quote(const std::string &text)
    {
        std::string out = "\"";
        for (size_t i = 0; i < text.size(); i++)
        {
            const char c = text[i];
            if (c == '"' || c == '\\')
                out += '\\';
            out += c;
        }
        out += '"';
        return out;
    }

    std::string num(int value)
    {
        char buffer[32];
        std::snprintf(buffer, sizeof(buffer), "%d", value);
        return std::string(buffer);
    }

    /** 这个元件在不在（插件是否装了）。探测能力拿不到时一律返回 false，调用方要能区分 */
    bool hasElement(const char *name)
    {
        GstApi &a = api();
        if (a.factoryFind == nullptr)
            return false;
        void *factory = a.factoryFind(name);
        if (factory == nullptr)
            return false;
        if (a.unref != nullptr)
            a.unref(factory);
        return true;
    }

    /**
     * 宿主借出来的 Wayland 连接与主表面。
     *
     * 这两个钩子不是 GStreamer 的，是**宿主小程序框架**导出的（`RTLD_DEFAULT`
     * 里查得到就说明当前进程被框架 dlopen 过）。CloudBrowser 用的正是这两个
     * 名字；这里多试几个别名，是因为不同固件版本起名不完全一样。
     */
    struct HostWayland
    {
        bool probed = false;
        JqWaylandHook display = nullptr;
        JqWaylandHook surface = nullptr;
    };

    HostWayland &hostHooks()
    {
        static HostWayland hooks;
        if (hooks.probed)
            return hooks;
        hooks.probed = true;

        static const char *displayNames[] = {
            "jquick_get_wayland_display", "jquick_get_wl_display", "jquick_get_display"};
        static const char *surfaceNames[] = {
            "jquick_get_wayland_main_surface", "jquick_get_wayland_surface",
            "jquick_get_main_surface", "jquick_get_surface"};

        for (size_t i = 0; i < sizeof(displayNames) / sizeof(displayNames[0]); i++)
        {
            void *symbol = dlsym(RTLD_DEFAULT, displayNames[i]);
            if (symbol != nullptr)
            {
                hooks.display = reinterpret_cast<JqWaylandHook>(symbol);
                break;
            }
        }
        for (size_t i = 0; i < sizeof(surfaceNames) / sizeof(surfaceNames[0]); i++)
        {
            void *symbol = dlsym(RTLD_DEFAULT, surfaceNames[i]);
            if (symbol != nullptr)
            {
                hooks.surface = reinterpret_cast<JqWaylandHook>(symbol);
                break;
            }
        }
        return hooks;
    }

    /** 现问一次宿主（页面切换时表面会变，所以不缓存指针，只缓存符号） */
    bool readHostSurface(void **display, void **surface, std::string *note)
    {
        HostWayland &hooks = hostHooks();
        if (hooks.display == nullptr || hooks.surface == nullptr)
        {
            if (note != nullptr)
                *note = "宿主导出里没有 jquick_get_wayland_display / main_surface";
            return false;
        }
        void *d = hooks.display();
        void *s = hooks.surface();
        if (d == nullptr || s == nullptr)
        {
            if (note != nullptr)
                *note = "宿主钩子在，但此刻还没交出 wl_display / wl_surface";
            return false;
        }
        if (display != nullptr)
            *display = d;
        if (surface != nullptr)
            *surface = s;
        return true;
    }
}

VideoBridge &VideoBridge::instance()
{
    static VideoBridge bridge;
    return bridge;
}

VideoBridge::~VideoBridge()
{
    /* 先停节拍线程再拆管道：反过来的话线程可能正卡在 guard() 上等我们 */
    stopTicker();
    stop();
}

void VideoBridge::setEventSink(VideoEventSink *sink)
{
    std::lock_guard<std::recursive_mutex> lock(sinkGuard_);
    sink_ = sink;
}

void VideoBridge::publishEvent(const std::string &topic, const std::string &json)
{
    VideoEventSink *sink = nullptr;
    {
        std::lock_guard<std::recursive_mutex> lock(sinkGuard_);
        sink = sink_;
    }
    if (sink == nullptr)
        return;
    sink->emitVideoEvent(topic, json);
}

std::string VideoBridge::hostNote()
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return hostNote_;
}

void VideoBridge::fitRect(int screenW, int screenH, int videoW, int videoH, bool bar,
                          int *x, int *y, int *w, int *h)
{
    const int screen = screenW > 0 ? screenW : 800;
    const int sh = screenH > 0 ? screenH : 254;
    /* 控制栏高度沿用 JS 侧老的 RECT_WITHBAR 口径：屏高的 26%，最少 24px */
    const int barH = (sh * (bar ? 26 : 10) + 50) / 100;
    const int areaW = screen;
    const int areaH = std::max(24, sh - barH);

    int outW = areaW;
    int outH = areaH;
    if (videoW > 0 && videoH > 0)
    {
        /* contain：取两个方向里更小的缩放比 —— 画面完整、比例不变、不留白边失真 */
        const double scale = std::min(static_cast<double>(areaW) / static_cast<double>(videoW),
                                      static_cast<double>(areaH) / static_cast<double>(videoH));
        outW = static_cast<int>(static_cast<double>(videoW) * scale + 0.5);
        outH = static_cast<int>(static_cast<double>(videoH) * scale + 0.5);
        if (outW < 2)
            outW = 2;
        if (outH < 2)
            outH = 2;
    }
    if (x != nullptr)
        *x = (areaW - outW) / 2;
    if (y != nullptr)
        *y = (areaH - outH) / 2;
    if (w != nullptr)
        *w = outW;
    if (h != nullptr)
        *h = outH;
}

bool VideoBridge::applyRectLocked(int x, int y, int w, int h)
{
    last_.rectX = x;
    last_.rectY = y;
    if (w > 0)
        last_.rectW = w;
    if (h > 0)
        last_.rectH = h;
    GstApi &a = api();
    /* 注意：这里**不能**要求 `objectSet` 存在 —— KMS 平面用的是
       `utilSetObjectArg`，两者只要有一个就够。 */
    if (pipeline_ == nullptr || !a.ready || a.binGetByName == nullptr)
        return false;
    void *sink = a.binGetByName(pipeline_, "videosink");
    if (sink == nullptr)
        return false;
    if (sinkKind_ == 1)
    {
        auto rect = VideoGeometry::outputRect({x, y + alignmentY_, last_.rectW, last_.rectH},
            last_.screenW, last_.screenH, displayRotation_, displayX_, displayY_);
        rect.x &= ~1;
        rect.y &= ~1;
        rect.w = std::max(2, rect.w & ~1);
        rect.h = std::max(2, rect.h & ~1);
        if (displayW_ >= rect.w) rect.x = std::max(0, std::min(rect.x, (displayW_ - rect.w) & ~1));
        if (displayH_ >= rect.h) rect.y = std::max(0, std::min(rect.y, (displayH_ - rect.h) & ~1));
        if (panelScalerAvailable_ && a.objectGet != nullptr)
        {
            int canScale = 1;
            a.objectGet(sink, "can-scale", &canScale, nullptr);
            const int width = std::max(2, rect.w & ~1);
            const int height = std::max(2, rect.h & ~1);
            const bool rotated = displayRotation_ == 90 || displayRotation_ == 270;
            const bool x3sViewport = last_.screenW == 800 && last_.screenH == 254;
            const bool bufferMustFit = rotated ? panelFlipAvailable_ : !canScale || x3sViewport;
            if (bufferMustFit && (width != outputBufferW_ || height != outputBufferH_))
            {
                void *filter = a.binGetByName(pipeline_, "viewportsize");
                if (filter != nullptr)
                {
                    const auto spec = "video/x-raw,width=" + num(width) + ",height=" + num(height);
                    void *caps = a.capsFromString(spec.c_str());
                    if (caps != nullptr)
                    {
                        a.objectSet(filter, "caps", caps, nullptr);
                        a.capsUnref(caps);
                        outputBufferW_ = width;
                        outputBufferH_ = height;
                    }
                    a.unref(filter);
                }
            }
        }
        bool applied = false;
        if (a.overlaySetRect != nullptr)
            applied = a.overlaySetRect(sink, rect.x, rect.y, rect.w, rect.h) != 0;
        if (!applied && a.utilSetObjectArg != nullptr)
        {
            const std::string value = "<" + num(rect.x) + "," + num(rect.y) + "," +
                                      num(rect.w) + "," + num(rect.h) + ">";
            a.utilSetObjectArg(sink, "render-rectangle", value.c_str());
            applied = true;
        }
        if (applied && state_ == GST_STATE_PAUSED_ && a.overlayExpose != nullptr)
            a.overlayExpose(sink);
        a.unref(sink);
        return applied;
    }
    bool applied = false;
    if (last_.hostSurface && a.overlaySetRect != nullptr)
        applied = a.overlaySetRect(sink, x, y + alignmentY_, last_.rectW, last_.rectH) != 0;
    else if (a.objectSet != nullptr)
    {
        a.objectSet(sink, "window-width", last_.rectW, "window-height", last_.rectH, nullptr);
        applied = true;
    }
    if (applied && last_.hostSurface && state_ == GST_STATE_PAUSED_ && a.overlayExpose != nullptr)
        a.overlayExpose(sink);
    a.unref(sink);
    return applied;
}

void VideoBridge::configureOutputLocked()
{
    GstApi &a = api();
    if (sinkKind_ != 1 || a.objectGet == nullptr) return;
    void *sink = a.binGetByName(pipeline_, "videosink");
    if (sink == nullptr) return;
    int width = 0, height = 0;
    a.objectGet(sink, "display-width", &width, "display-height", &height, nullptr);
    a.unref(sink);
    if (width <= 0 || height <= 0) return;
    displayW_ = width;
    displayH_ = height;

    // DRM reports physical axes. Wayland uses coordinates relative to its parent surface.
    const bool portrait = width < height && last_.screenW > last_.screenH;
    displayRotation_ = portrait ? (screenDirection_ == 90 ? 90 : 270) :
                       (screenDirection_ == 180 ? 180 : 0);
    const int extraX = std::max(0, width - (portrait ? last_.screenH : last_.screenW));
    const int extraY = std::max(0, height - (portrait ? last_.screenW : last_.screenH));
    const int x = portrait ? screenOffsetY_ : screenOffsetX_;
    const int y = portrait ? screenOffsetX_ : screenOffsetY_;
    displayX_ = x >= 0 ? std::min(x, extraX) : extraX / 2;
    displayY_ = y >= 0 ? std::min(y, extraY) : extraY / 2;
    if (panelFlipAvailable_ && displayRotation_ != 0)
    {
        void *flip = a.binGetByName(pipeline_, "panelrotate");
        if (flip != nullptr)
        {
            const char *method = displayRotation_ == 270 ? "counterclockwise" :
                                 displayRotation_ == 90 ? "clockwise" : "rotate-180";
            a.utilSetObjectArg(flip, "method", method);
            a.unref(flip);
        }
    }
}

bool VideoBridge::applyViewportLocked()
{
    int x, y, w, h;
    fitRect(last_.screenW, last_.screenH, 0, 0, last_.controls, &x, &y, &w, &h);
    if (videoW_ <= 0 || videoH_ <= 0)
        return applyRectLocked(x, y, w, h);
    const auto view = VideoGeometry::fit(w, h, videoW_, videoH_, zoom_, panX_, panY_);
    GstApi &a = api();
    if (cropAvailable_ && (view.left != cropLeft_ || view.right != cropRight_ ||
                           view.top != cropTop_ || view.bottom != cropBottom_))
    {
        void *crop = a.binGetByName(pipeline_, "viewportcrop");
        if (crop == nullptr) return false;
        a.objectSet(crop, "left", view.left, "right", view.right, "top", view.top, "bottom", view.bottom, nullptr);
        a.unref(crop);
        cropLeft_ = view.left;
        cropRight_ = view.right;
        cropTop_ = view.top;
        cropBottom_ = view.bottom;
    }
    return applyRectLocked(view.target.x, view.target.y, view.target.w, view.target.h);
}

bool VideoBridge::setViewport(double zoom, double x, double y)
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    if (pipeline_ == nullptr || !cropAvailable_ || (sinkKind_ != 1 && !last_.hostSurface) ||
        videoW_ <= 0 || videoH_ <= 0 || !std::isfinite(zoom) || !std::isfinite(x) || !std::isfinite(y))
        return false;
    zoom_ = std::max(1.0, std::min(4.0, zoom));
    panX_ = std::max(-4.0, std::min(4.0, x));
    panY_ = std::max(-4.0, std::min(4.0, y));
    return applyViewportLocked();
}

bool VideoBridge::setAlignment(int y)
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    alignmentY_ = std::max(-127, std::min(127, y));
    return pipeline_ != nullptr && applyViewportLocked();
}

bool VideoBridge::setView(int x, int y, int w, int h)
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return applyRectLocked(x, y, w > 0 ? w : last_.rectW, h > 0 ? h : last_.rectH);
}

bool VideoBridge::setControls(bool visible)
{
    bool ok = false;
    int x = 0;
    int y = 0;
    int w = 0;
    int h = 0;
    {
        std::lock_guard<std::recursive_mutex> lock(guard());
        controlsVisible_.store(visible);
        last_.controls = visible;
        if (pipeline_ != nullptr)
        {
            ok = applyViewportLocked();
            x = last_.rectX; y = last_.rectY; w = last_.rectW; h = last_.rectH;
        }
        /* 下一拍立刻推一次位置，界面不用等满 250ms */
        lastPubMs_ = -1;
        if (visible)
            completed_ = false;
    }
    publishEvent("onView", std::string("{\"x\":") + num(x) + ",\"y\":" + num(y) +
                              ",\"w\":" + num(w) + ",\"h\":" + num(h) +
                              ",\"controls\":" + (visible ? "true" : "false") + "}");
    return ok;
}

void VideoBridge::startTicker()
{
    stopTicker();
    tickerStop_.store(false);
    ticker_ = std::thread([this]() { tickerLoop(); });
}

void VideoBridge::stopTicker()
{
    tickerStop_.store(true);
    if (ticker_.joinable() && std::this_thread::get_id() != ticker_.get_id())
        ticker_.join();
}

/**
 * 取样线程：4 Hz 查一次位置，**只在控制栏可见时**推给 JS。
 *
 * 为什么不是让 JS 轮询：每拍一次 JSAPI 调用就是一次 Promise + 一次 Bson
 * 编解码，在单核 A35 上直接抢走解码线程的时间片；而控制栏隐藏时这些数据
 * 根本没人看。所以隐藏期这里 continue，一个字节都不出。
 */
void VideoBridge::tickerLoop()
{
    while (!tickerStop_.load())
    {
        /* 250ms 一拍切成五段睡：析构时最多 50ms 就能退出 */
        for (int i = 0; i < 5 && !tickerStop_.load(); i++)
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        if (tickerStop_.load())
            break;
        if (!controlsVisible_.load())
            continue;

        const VideoStatus st = status();
        if (!st.ok)
            continue;

        /* 第一帧之后才知道真实画面尺寸 —— 这时候才按比例摆一次位置 */
        if (!rectFitted_.load() && st.videoW > 0 && st.videoH > 0)
        {
            int x = 0;
            int y = 0;
            int w = 0;
            int h = 0;
            bool fitted = false;
            {
                std::lock_guard<std::recursive_mutex> lock(guard());
                if (!rectFitted_.load() && pipeline_ != nullptr)
                {
                    applyViewportLocked();
                    x = last_.rectX; y = last_.rectY; w = last_.rectW; h = last_.rectH;
                    rectFitted_.store(true);
                    fitted = true;
                }
            }
            if (fitted)
                publishEvent("onView", std::string("{\"x\":") + num(x) + ",\"y\":" + num(y) +
                                          ",\"w\":" + num(w) + ",\"h\":" + num(h) +
                                          ",\"controls\":" + (controlsVisible_.load() ? "true" : "false") + "}");
        }

        const int ms = static_cast<int>(st.position * 1000.0);
        if (st.eos && !completed_.load())
        {
            completed_.store(true);
            publishEvent("onComplete", "{\"ms\":" + num(ms) + "}");
        }
        else if (st.playing && (lastPubMs_.load() < 0 || std::abs(ms - lastPubMs_.load()) >= 150))
        {
            lastPubMs_.store(ms);
            publishEvent("onPosition", std::string("{\"ms\":") + num(ms) + ",\"durMs\":" +
                                          num(static_cast<int>(st.duration * 1000.0)) +
                                          ",\"playing\":true}");
        }
    }
}

bool VideoBridge::ensureLoaded()
{
    std::string error;
    if (loadApi(&error))
        return true;
    error_ = error;
    return false;
}

/**
 * 内核能力：`gst=1.14.4 mppvideodec=1 waylandsink=0 kmssink=1 …`
 *
 * 这一行让「放不出来」变得可核对 —— 以前只能靠猜是硬解缺失还是显示元件缺失。
 */
std::string VideoBridge::capabilities()
{
    std::string error;
    if (!loadApi(&error))
        return error;
    GstApi &a = api();

    const char *version = a.versionString != nullptr ? a.versionString() : nullptr;
    std::string out = std::string("gst=") + (version != nullptr ? version : "?");
    if (a.factoryFind == nullptr)
    {
        out += " elements=?";
        return out;
    }

    static const char *elements[] = {
        "mppvideodec", "h264parse", "h265parse", "decodebin", "qtdemux",
        "waylandsink", "kmssink", "fakesink", "autoaudiosink", "alsasink"};
    out += " elements=";
    for (size_t i = 0; i < sizeof(elements) / sizeof(elements[0]); i++)
    {
        if (i > 0)
            out += ",";
        out += elements[i];
        out += hasElement(elements[i]) ? "+" : "-";
    }

    /* 能不能贴到应用自己的界面里：libgstvideo（GstVideoOverlay）+ GstContext
       + 宿主导出的两个 Wayland 钩子，三样全齐才谈得上「不另开窗口」。 */
    const HostWayland &hooks = hostHooks();
    out += " surface=";
    out += a.overlaySetWindow != nullptr ? "gstvideo+" : "gstvideo-";
    out += a.contextNew != nullptr ? "ctx+" : "ctx-";
    out += (hooks.display != nullptr && hooks.surface != nullptr) ? "host+" : "host-";
    return out;
}

/**
 * 拼管道。
 *
 * variant 0/1/2 = h264 / hevc / 通用（decodebin 自适应）：
 *   - 0、1 是厂商示例的形态（`mppvideodec` 硬解），**能出画面的概率最高**；
 *   - 2 用 `decodebin` 兜底，容器/编码不匹配时还有机会。
 *
 * 画面区永远是**同一个名字** `videosink`，这样 `setView()` 能靠
 * `gst_bin_get_by_name()` 找到它改窗口尺寸。
 */
std::string VideoBridge::buildPipeline(const std::string &path, int variant,
                                       const std::string &sink, const std::string &audioSink)
{
    const std::string file = quote(path);
    std::string output;
    // videobox writes a new frame. The Rockchip sink can misread videocrop's
    // crop metadata/stride, which turns a zoomed NV12 picture red.
    if (cropAvailable_) output += "video/x-raw,format=I420 ! videobox name=viewportcrop ! ";
    if (panelFlipAvailable_) output += "videoflip name=panelrotate ! ";
    if (panelScalerAvailable_) output += "videoscale ! capsfilter name=viewportsize ! ";
    if (cropAvailable_) output += "videoconvert ! video/x-raw,format=NV12 ! ";
    output += sink;
    std::string video;
    if (variant == 0)
    {
        video = "d. ! queue ! h264parse ! mppvideodec ! videoconvert ! " + output;
    }
    else if (variant == 1)
    {
        video = "d. ! queue ! h265parse ! mppvideodec ! videoconvert ! " + output;
    }
    else
    {
        video = "d. ! queue ! videoconvert ! " + output;
    }

    /* 音频分支：qtdemux 有音轨时才有数据，没有也不影响视频 */
    const std::string audio =
        "d. ! queue ! decodebin ! audioconvert ! audioresample ! " + audioSink;

    if (variant <= 1)
    {
        return "filesrc location=" + file + " ! qtdemux name=d " + video + " " + audio;
    }
    /* 通用形态：一个 decodebin 同时出音频和视频两条分支 */
    return "filesrc location=" + file + " ! decodebin name=d " + video + " " + audio;
}

/**
 * 把宿主的 wl_display 与主表面接到 sink 上（CloudBrowser 的做法）。
 *
 * 两步：
 *   1. 造一个 GstContext，类型 `gst.wl.display.handle`，字段 `handle` = wl_display
 *      指针，交给 waylandsink —— 这样它**不会自己 wl_display_connect**，而是复用
 *      宿主那条连接（跨连接的 wl_surface 是非法的，这是关键）；
 *   2. 把宿主主表面当 `GstVideoOverlay` 的窗口句柄递下去 —— waylandsink 会在它
 *      上面挂一个子表面，画面就落在应用窗口里，而不是另开一个 gst 窗口。
 *
 * 任何一步的符号缺失都返回 false，调用方保持原来的窗口模式。
 */
bool VideoBridge::attachHostSurface(void *sink, const VideoOptions &options)
{
    GstApi &a = api();
    if (sink == nullptr || a.overlaySetWindow == nullptr)
        return false;

    void *display = nullptr;
    void *surface = nullptr;
    std::string note;
    if (!readHostSurface(&display, &surface, &note))
    {
        hostNote_ = note;
        return false;
    }

    bool sharedDisplay = false;
    if (a.contextNew != nullptr && a.contextStructure != nullptr &&
        a.structureSet != nullptr && a.elementSetContext != nullptr)
    {
        /* 1.14 只认 "gst.wl.display.handle"，1.18 之后同时认 "gst.wayland.display.handle"。
           两串都喂一遍：不认它的那个只是多一次 set_context，没有副作用。 */
        static const char *types[] = {"gst.wl.display.handle", "gst.wayland.display.handle"};
        for (size_t i = 0; i < sizeof(types) / sizeof(types[0]); i++)
        {
            void *context = a.contextNew(types[i], 0);
            if (context == nullptr)
                continue;
            void *structure = a.contextStructure(context);
            if (structure != nullptr)
            {
                a.structureSet(structure, "handle", static_cast<unsigned long>(G_TYPE_POINTER_VALUE),
                               display, nullptr);
                a.elementSetContext(sink, context);
                sharedDisplay = true;
            }
            if (a.contextUnref != nullptr)
                a.contextUnref(context);
            else if (a.capsUnref != nullptr)
                a.capsUnref(context);
        }
    }

    if (!sharedDisplay) return false;
    a.overlaySetWindow(sink, reinterpret_cast<unsigned long>(surface));
    if (a.overlaySetRect != nullptr)
        a.overlaySetRect(sink, options.rectX, options.rectY,
                         options.rectW > 0 ? options.rectW : options.screenW,
                         options.rectH > 0 ? options.rectH : options.screenH);
    if (a.overlayPrepare != nullptr)
        a.overlayPrepare(sink);

    hostNote_ = "已接到宿主主表面";
    return true;
}

void VideoBridge::teardownLocked()
{
    GstApi &a = api();
    if (pipeline_ != nullptr)
    {
        if (a.setState != nullptr && a.unref != nullptr)
        {
            a.setState(pipeline_, GST_STATE_NULL_);
            a.unref(pipeline_);
        }
        pipeline_ = nullptr;
    }
    /* 管道没了，sink 的类型结论也一起作废，免得下一轮按旧类型设错属性 */
    sinkKind_ = 0;
    state_ = 0;
    eos_ = false;
    videoW_ = 0;
    videoH_ = 0;
    backend_.clear();
}

void *VideoBridge::currentStateLocked()
{
    return pipeline_;
}

bool VideoBridge::play(const VideoOptions &options, VideoStatus *out)
{
    /* 上一轮的取样线程必须先停：它可能正卡在 guard() 上等我们，而 join 会一直等
       那把锁 —— 只能在**拿锁之前**停（stopTicker 自己会 join） */
    stopTicker();
    std::lock_guard<std::recursive_mutex> lock(guard());
    if (out != nullptr)
        *out = VideoStatus();
    if (options.path.empty())
    {
        error_ = "视频路径为空";
        if (out != nullptr)
            out->error = error_;
        return false;
    }
    if (!ensureLoaded())
    {
        if (out != nullptr)
            out->error = error_;
        return false;
    }

    teardownLocked();
    last_ = options;
    alignmentY_ = std::max(-127, std::min(127, options.alignmentY));
    zoom_ = 1;
    panX_ = panY_ = 0;
    cropLeft_ = cropRight_ = cropTop_ = cropBottom_ = 0;
    outputBufferW_ = outputBufferH_ = 0;
    displayRotation_ = displayX_ = displayY_ = screenDirection_ = 0;
    displayW_ = displayH_ = 0;
    screenOffsetX_ = screenOffsetY_ = -1;

    std::ifstream config("/etc/miniapp/resources/cfg.json", std::ios::binary);
    if (config)
    {
        const auto root = nlohmann::json::parse(config, nullptr, false);
        if (root.is_object() && root.contains("screen") && root["screen"].is_object())
        {
            const auto &screen = root["screen"];
            const auto read = [&screen](const char *key, int fallback) {
                return screen.contains(key) && screen[key].is_number_integer()
                     ? screen[key].get<int>() : fallback;
            };
            const int rawWidth = read("width", 0), rawHeight = read("height", 0);
            const int width = std::max(rawWidth, rawHeight), height = std::min(rawWidth, rawHeight);
            if (height >= 100 && width >= height * 2 && width <= 4096)
            {
                last_.screenW = width;
                last_.screenH = height;
                fitRect(width, height, 0, 0, options.controls,
                        &last_.rectX, &last_.rectY, &last_.rectW, &last_.rectH);
            }
            screenDirection_ = read("direction", 0);
            screenOffsetX_ = read("xoffset", -1);
            screenOffsetY_ = read("yoffset", -1);
        }
    }

    GstApi &a = api();
    cropAvailable_ = a.objectSet != nullptr && a.factoryFind != nullptr && hasElement("videobox");
    static const char *names[3] = {"explicit-h264", "explicit-hevc", "explicit-generic"};
    std::string lastError = "三种管道都没起来";

    /* ---------------- 显示层策略 ----------------
     *
     * 「视频播放器」那种形态的关窍：画面不是我们开的窗口，而是贴到系统已有的
     * 合成层上 —— 只有这样才算「应用内播放」，而不是另起一个 gst 窗口盖住整个
     * 界面。三条路各自的代价与失败方式完全不同，所以**由界面显式选择**
     * （`sinkMode`），而不是内核偷偷降级 —— 猜错一次就是一轮九分钟的编译验证。
     *
     *   0 自动：贴宿主主表面 → KMS 平面 → 报错（绝不自建窗口）
     *   1 贴宿主主表面：waylandsink + GstContext + GstVideoOverlay
     *   2 KMS 平面：kmssink，硬件平面直接扫描出去，UI 走自己的合成层
     *   3 独立窗口：waylandsink 自建窗口（用户明说要「先看到画面」时才选）
     */
    int mode = options.sinkMode;
    if (mode < 0 || mode > 3)
        mode = 0;
    /* 兼容老调用方：只传了 hostSurface 布尔，就当作「自动」 */
    if (mode == 0 && options.hostSurface)
        mode = 1;

    bool hostMode = false;
    hostNote_.clear();
    sinkKind_ = 0;
    std::string sink;

    if (mode == 3)
    {
        /* 独立窗口：明确不是「应用内」，只作为「先让用户看到画面」的兜底 */
        if (hasElement("waylandsink"))
            sink = "waylandsink name=videosink sync=false";
        else
        {
            error_ = "独立窗口需要 waylandsink，当前固件未提供";
            if (out != nullptr)
                out->error = error_;
            return false;
        }
        hostNote_ = "独立窗口模式（画面不在应用界面里）";
    }
    else if (mode == 2)
    {
        if (!hasElement("kmssink"))
        {
            error_ = "这台机器的 GStreamer 没有 kmssink，KMS 平面用不了（" + capabilities() + "）";
            if (out != nullptr)
                out->error = error_;
            return false;
        }
        sink = "kmssink name=videosink";
        sinkKind_ = 1;
        hostNote_ = "KMS 平面模式（画面由硬件平面直接输出）";
    }
    else
    {
        /* 自动 / 贴宿主主表面：先试宿主主表面 */
        void *hostDisplay = nullptr;
        void *hostSurface = nullptr;
        if (a.overlaySetWindow == nullptr)
            hostNote_ = "没有 libgstvideo（拿不到 GstVideoOverlay）";
        else if (!hasElement("waylandsink"))
            hostNote_ = "内核里没有 waylandsink";
        else if (!readHostSurface(&hostDisplay, &hostSurface, &hostNote_))
            ; /* readHostSurface 已经写好原因 */
        else
            hostMode = true;

        if (hostMode)
        {
            sink = "waylandsink name=videosink sync=false";
            sinkKind_ = 0;
        }
        else if (mode == 1)
        {
            /* 用户指名要「贴进界面」，做不到就如实报错，不换成别的形态 */
            error_ = std::string("这台机器没法把画面贴进界面：") +
                     (hostNote_.empty() ? "宿主没有借出 Wayland 主表面" : hostNote_);
            if (out != nullptr)
                out->error = error_;
            return false;
        }
        else if (hasElement("kmssink"))
        {
            sink = "kmssink name=videosink";
            sinkKind_ = 1;
            hostNote_ += "；改用 KMS 平面";
        }
        else
        {
            error_ = std::string("这台机器没法把画面贴进界面：") +
                     (hostNote_.empty() ? "宿主没有借出 Wayland 主表面" : hostNote_);
            if (out != nullptr)
                out->error = error_;
            return false;
        }
    }

    panelFlipAvailable_ = sinkKind_ == 1 && a.utilSetObjectArg != nullptr &&
                          a.factoryFind != nullptr && hasElement("videoflip");
    panelScalerAvailable_ = sinkKind_ == 1 && a.objectSet != nullptr &&
                            a.capsFromString != nullptr && a.capsUnref != nullptr &&
                            a.factoryFind != nullptr && hasElement("videoscale") && hasElement("capsfilter");

    std::vector<int> variants;
    if (a.factoryFind == nullptr)
    {
        /* 探测不到能力就三条都试，保持老行为 */
        variants.push_back(0);
        variants.push_back(1);
        variants.push_back(2);
    }
    else
    {
        const bool decoder = hasElement("mppvideodec");
        if (decoder && hasElement("h264parse"))
            variants.push_back(0);
        if (decoder && hasElement("h265parse"))
            variants.push_back(1);
        if (hasElement("decodebin"))
            variants.push_back(2);
        if (variants.empty())
        {
            variants.push_back(0);
            variants.push_back(1);
            variants.push_back(2);
        }
    }

    const std::string defaultAudio = a.factoryFind == nullptr || hasElement("autoaudiosink")
        ? "autoaudiosink" : hasElement("alsasink") ? "alsasink" : "fakesink";
    const auto &device = options.audioDevice;
    std::vector<std::string> audioSinks;
    if (!device.empty() && hasElement("alsasink"))
    {
        const std::string format = AudioOutput::isBluetoothDeviceName(device)
            ? "audio/x-raw,format=S16LE,rate=48000,channels=2 ! " : "";
        audioSinks.push_back(format + "alsasink device=" + quote(device));
    }
    audioSinks.push_back(defaultAudio);
    for (size_t index = 0; index < audioSinks.size() * variants.size(); index++)
    {
        const auto &audioSink = audioSinks[index / variants.size()];
        const int variant = variants[index % variants.size()];
        const std::string text = buildPipeline(options.path, variant, sink, audioSink);
        void *error = nullptr;
        void *pipeline = a.parseLaunch(text.c_str(), &error);
        if (pipeline == nullptr || error != nullptr)
        {
            // gst_parse_launch may return a partial pipeline together with GError.
            if (pipeline != nullptr) a.unref(pipeline);
            if (error != nullptr) a.errorFree(error);
            lastError = std::string(names[variant]) + ": 管道解析失败";
            continue;
        }

        /* 先把窗口尺寸设好再起播：waylandsink 是**建窗口**时读这两个属性的；
           贴宿主表面的模式下还要先把 display / surface 递下去。 */
        bool attached = false;
        if (a.binGetByName != nullptr)
        {
            void *sinkElement = a.binGetByName(pipeline, "videosink");
            if (sinkElement != nullptr)
            {
                if (hostMode)
                    attached = attachHostSurface(sinkElement, last_);
                if (sinkKind_ == 0 && !hostMode && a.objectSet != nullptr)
                {
                    /* 属性不存在时 GLib 只会打一条警告、不会崩 —— 这就是「有就设」 */
                    a.objectSet(sinkElement, "window-width",
                                options.rectW <= 0 ? options.screenW : options.rectW,
                                "window-height",
                                options.rectH <= 0 ? options.screenH : options.rectH, nullptr);
                }
                a.unref(sinkElement);
            }
        }

        if (hostMode && !attached)
        {
            lastError = "未能绑定宿主视频表面";
            a.unref(pipeline);
            continue;
        }
        a.setState(pipeline, GST_STATE_PLAYING_);
        int current = 0;
        const int changed = a.getState(pipeline, &current, nullptr, 3ULL * 1000ULL * 1000ULL * 1000ULL);
        if (changed == GST_STATE_CHANGE_FAILURE_ || current < GST_STATE_PAUSED_)
        {
            lastError = std::string(names[variant]) + ": 起播失败（状态 " + num(changed) + "）";
            a.setState(pipeline, GST_STATE_NULL_);
            a.unref(pipeline);
            continue;
        }

        pipeline_ = pipeline;
        last_.hostSurface = attached;
        state_ = GST_STATE_PLAYING_;
        configureOutputLocked();
        backend_ = names[variant];
        if (attached)
            backend_ += "@host";
        else if (sinkKind_ == 1)
            backend_ += "@kms";
        else if (sinkKind_ == 2)
            backend_ += "@none";
        else if (mode == 3)
            backend_ += "@window";
        eos_ = false;
        error_.clear();
        if (options.rate > 0.01 && (options.rate < 0.99 || options.rate > 1.01))
            setRateLocked(options.rate);
        refreshGeometryLocked();

        /* 控制栏状态与取样线程的计数全部归零，再按已知的画面尺寸摆一次位置。
           不知道尺寸也没关系：取样线程会在第一帧之后补这一次（rectFitted_）。 */
        controlsVisible_.store(options.controls);
        last_.controls = options.controls;
        lastPubMs_.store(-1);
        completed_.store(false);
        rectFitted_.store(false);
        if (videoW_ > 0 && videoH_ > 0)
        {
            applyViewportLocked();
            rectFitted_.store(true);
        }
        /* 进 play() 时已经 stopTicker() 过，ticker_ 不可 join，这里起线程不会死锁 */
        startTicker();
        publishEvent("onState", "{\"state\":\"playing\"}");
        {
            const int durMs = queryInt(pipeline_, false);
            publishEvent("onInfo", std::string("{\"durMs\":") + num(durMs) +
                                       ",\"videoW\":" + num(videoW_) +
                                       ",\"videoH\":" + num(videoH_) +
                                       ",\"rectW\":" + num(last_.rectW) +
                                       ",\"rectH\":" + num(last_.rectH) +
                                       ",\"backend\":" + quote(backend_) +
                                       ",\"host\":" + (attached ? "true" : "false") +
                                       ",\"hostNote\":" + quote(hostNote_) + "}");
        }

        if (out != nullptr)
            *out = statusLocked();
        return true;
    }

    error_ = lastError + "（" + capabilities() + "）";
    if (out != nullptr)
    {
        out->ok = false;
        out->error = error_;
    }
    return false;
}

bool VideoBridge::pause()
{
    bool ok = false;
    {
        std::lock_guard<std::recursive_mutex> lock(guard());
        GstApi &a = api();
        if (pipeline_ == nullptr || !a.ready)
            return false;
        a.setState(pipeline_, GST_STATE_PAUSED_);
        state_ = GST_STATE_PAUSED_;
        ok = true;
    }
    if (ok)
        publishEvent("onState", "{\"state\":\"paused\"}");
    return ok;
}

bool VideoBridge::resume()
{
    bool ok = false;
    {
        std::lock_guard<std::recursive_mutex> lock(guard());
        GstApi &a = api();
        if (pipeline_ == nullptr || !a.ready)
            return false;
        a.setState(pipeline_, GST_STATE_PLAYING_);
        state_ = GST_STATE_PLAYING_;
        eos_ = false;
        ok = true;
        /* 继续播放之后立刻推一次位置，界面不必等下一拍 */
        lastPubMs_.store(-1);
    }
    if (ok)
        publishEvent("onState", "{\"state\":\"playing\"}");
    return ok;
}

bool VideoBridge::stop()
{
    /* 取样线程会抢 guard()，所以必须在拿锁之前停（stop 自己会 join） */
    stopTicker();
    {
        std::lock_guard<std::recursive_mutex> lock(guard());
        if (!api().ready)
            return true;
        teardownLocked();
    }
    publishEvent("onState", "{\"state\":\"stopped\"}");
    return true;
}

bool VideoBridge::seek(double seconds)
{
    bool ok = false;
    int ms = 0;
    {
        std::lock_guard<std::recursive_mutex> lock(guard());
        GstApi &a = api();
        if (pipeline_ == nullptr || !a.ready)
            return false;
        if (seconds < 0)
            seconds = 0;
        const long long nanos = static_cast<long long>(seconds * 1000000000.0);
        const int flags = GST_SEEK_FLAG_FLUSH_ | GST_SEEK_FLAG_ACCURATE_;
        if (!a.seekSimple(pipeline_, GST_FORMAT_TIME_, flags, nanos))
            return false;
        eos_ = false;
        if (state_ == GST_STATE_PAUSED_)
            state_ = GST_STATE_PAUSED_; /* 停在原状态，seek 之后仍是暂停 */
        /* seek 之后位置可能倒退，取样线程要用新值重算，不能拿旧值比 */
        lastPubMs_.store(-1);
        ok = true;
        ms = static_cast<int>(seconds * 1000.0);
    }
    if (ok)
        publishEvent("onSeek", std::string("{\"ms\":") + num(ms) + "}");
    return ok;
}

/**
 * 变速。**调用方必须已持锁**（play() 起播后立刻按倍速 seek 一次，那里在锁里）。
 */
bool VideoBridge::setRateLocked(double rate)
{
    GstApi &a = api();
    if (pipeline_ == nullptr || !a.ready)
        return false;
    const double safe = (rate < 0.1 || rate > 4.0) ? 1.0 : rate;
    /* 变速 = 一次「速率 seek」：位置交给 NONE 表示从当前位置继续 */
    return a.seek(pipeline_, safe, GST_FORMAT_TIME_, GST_SEEK_FLAG_FLUSH_, GST_SEEK_TYPE_NONE_, 0,
                  GST_SEEK_TYPE_NONE_, 0) != 0;
}

/** 变速（加锁外壳） */
bool VideoBridge::setRate(double rate)
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return setRateLocked(rate);
}

void VideoBridge::refreshGeometryLocked()
{
    GstApi &a = api();
    if (pipeline_ == nullptr || !a.capsReady || a.binGetByName == nullptr || a.getStaticPad == nullptr)
        return;
    // Read the incoming frame size before any gesture crop.
    const char *sizeElement = cropAvailable_ ? "viewportcrop" : panelFlipAvailable_ ? "panelrotate" :
                              panelScalerAvailable_ ? "viewportsize" : "videosink";
    void *sink = a.binGetByName(pipeline_, sizeElement);
    if (sink == nullptr)
        return;
    void *pad = a.getStaticPad(sink, "sink");
    if (pad != nullptr)
    {
        void *caps = a.padGetCaps(pad);
        if (caps != nullptr)
        {
            void *structure = a.capsGetStructure(caps, 0);
            int width = 0;
            int height = 0;
            if (structure != nullptr &&
                a.structureGetInt(structure, "width", &width) &&
                a.structureGetInt(structure, "height", &height))
            {
                videoW_ = width;
                videoH_ = height;
            }
            a.capsUnref(caps);
        }
        a.unref(pad);
    }
    a.unref(sink);
}

int VideoBridge::queryInt(void *element, bool wantPosition)
{
    GstApi &a = api();
    if (element == nullptr || !a.ready)
        return 0;
    long long value = 0;
    const int ok = wantPosition ? a.queryPosition(element, GST_FORMAT_TIME_, &value)
                                : a.queryDuration(element, GST_FORMAT_TIME_, &value);
    if (!ok || value <= 0)
        return 0;
    return static_cast<int>(value / 1000000LL);
}

double VideoBridge::position()
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return queryInt(pipeline_, true) / 1000.0;
}

double VideoBridge::duration()
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return queryInt(pipeline_, false) / 1000.0;
}

bool VideoBridge::active()
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return pipeline_ != nullptr;
}

/**
 * 组装当前状态。**调用方必须已持锁**（play() 结尾要用它回填，那里已经在锁里）。
 */
VideoStatus VideoBridge::statusLocked()
{
    VideoStatus out;
    /* 矩形与显示层结论对「还没起播」同样有信息量：界面一进来就能显示
       「内核准备把画面放哪、为什么没贴进界面」，不必等 play 成功 */
    out.rectX = last_.rectX;
    out.rectY = last_.rectY;
    out.rectW = last_.rectW;
    out.rectH = last_.rectH;
    out.hostNote = hostNote_;
    out.screenW = last_.screenW;
    out.screenH = last_.screenH;
    out.controls = controlsVisible_.load();
    if (pipeline_ == nullptr)
    {
        out.error = error_;
        return out;
    }
    out.ok = true;
    out.backend = backend_;
    out.playing = state_ == GST_STATE_PLAYING_;
    out.paused = state_ == GST_STATE_PAUSED_;

    const int posMs = queryInt(pipeline_, true);
    const int durMs = queryInt(pipeline_, false);
    out.position = posMs / 1000.0;
    out.duration = durMs / 1000.0;

    if (videoW_ <= 0 || videoH_ <= 0)
        refreshGeometryLocked();
    /* 画面尺寸**不知道就报 0**：界面拿 >0 判「首帧到了」，这里若用渲染矩形
       顶替，会让界面以为画面已经出来（实测表现为「显示在播放、屏上全黑」）。
       想知道矩形请读 rectX/rectY/rectW/rectH 四个独立字段。 */
    out.videoW = videoW_;
    out.videoH = videoH_;

    /* EOS 判定：GStreamer 的 EOS 走总线消息，这里用「位置贴到时长」近似 ——
       够页面自动收尾用，不需要再拉一条消息循环线程。 */
    if (durMs > 0 && posMs >= durMs - 120)
        eos_ = true;
    out.eos = eos_;
    return out;
}

/** 状态快照（加锁外壳） */
VideoStatus VideoBridge::status()
{
    std::lock_guard<std::recursive_mutex> lock(guard());
    return statusLocked();
}
