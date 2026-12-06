// Copyright (C) 2025 Template Author
//
// This file is part of local-music-player.
// SPDX-License-Identifier: GPL-3.0-or-later

#pragma once

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <jqutil_v2/jqutil.h>

#include <string>

#include "Video/VideoBridge.hpp"

using namespace JQUTIL_NS;

/**
 * 视频内核的 JSAPI 出口 —— 挂在**本工程自己的** `custom` 模块里：
 *
 *   import { VideoBridge } from 'custom'
 *   await VideoBridge.play(path, '800', '254', '0', '0', '800', '190', '1')
 *   await VideoBridge.getStatus()   // { ok, playing, paused, eos, videoW, videoH, position, duration }
 *   await VideoBridge.seek('12.5')  // 秒
 *
 * 为什么不另起一个 `libjsapi_video.so`：
 *   - 另起一个 .so 要引入一个新的模块名，而宿主遇到不认识的模块名时
 *     `import()` 既不 resolve 也不 reject（实测把 JS 线程卡死）；`custom` 是
 *     本工程早就验证过能加载的那条路，风险为零；
 *   - 模块边界只是文件边界，崩了都在同一个进程里，分 .so 并没有隔离收益。
 *
 * 数值参数一律以**字符串**传入（沿用 AudioBridge 的约定，规避不同固件
 * Bson 数值类型的差异）；返回值里的数字是真数字。
 */
class JSVideoBridge : public JQPublishObject, public VideoEventSink
{
private:
    VideoBridge &Bridge;

protected:
    void OnGCCollect() override;

public:
    JSVideoBridge();
    ~JSVideoBridge() override;

    /**
     * 内核把事件推到这里（可能来自取样线程）。
     *
     * 只做一件事：`publishJSON(topic, json, JQ_PUBLISH_TYPE_ASYNC)` —— 队列化投递
     * 到 JS 线程，**绝不在内核线程里碰 QuickJS**。JS 侧用
     * `VideoBridge.on('onPosition', cb)` 收（`InitTpl` 注册的 on/off）。
     */
    void emitVideoEvent(const std::string &topic, const std::string &json) override;

    /**
     * play(path, screenW, screenH, rectX, rectY, rectW, rectH, rate?, volume?)
     *   -> { ok, error?, videoW, videoH, duration, backend }
     *
     * 会**阻塞到 preroll 完成**（最多 3 秒），所以必须是异步方法。
     */
    void play(JQAsyncInfo &info);

    void pause(JQAsyncInfo &info);
    void resume(JQAsyncInfo &info);
    void stop(JQAsyncInfo &info);

    /** seek(secondsText) -> Boolean */
    void seek(JQAsyncInfo &info);

    /** setRate(rateText) -> Boolean */
    void setRate(JQAsyncInfo &info);

    /** setView(x, y, w, h) -> Boolean */
    void setView(JQAsyncInfo &info);
    void setViewport(JQAsyncInfo &info);
    void setAlignment(JQAsyncInfo &info);

    /**
     * setControls("1" | "0") -> Boolean
     *
     * 界面唯一需要告诉内核的东西。内核据此算画面矩形（控制栏可见时底部留
     * 26%，隐藏时铺满），并决定**推不推位置事件**：隐藏时不推，JS 线程
     * 完全空闲 —— 这就是「不再卡钝」的那一半。
     */
    void setControls(JQAsyncInfo &info);

    /**
     * getInfo() -> { ok, screenW, screenH, controls, rectX, rectY, rectW, rectH,
     *                videoW, videoH, backend, hostNote, playing, paused, eos,
     *                positionMs, durationMs }
     *
     * 一次调用拿全「显示层到底落在哪、画面占了多大、为什么没贴上」，
     * 界面不需要自己算几何，也不用连续两次跨线程调用。
     */
    void getInfo(JQAsyncInfo &info);

    /** getStatus() -> { ok, playing, paused, eos, videoW, videoH, position, duration, backend, error } */
    void getStatus(JQAsyncInfo &info);

    /** getPosition() -> { ms } */
    void getPosition(JQAsyncInfo &info);

    /** getDuration() -> { ms } */
    void getDuration(JQAsyncInfo &info);

    /**
     * getCapabilities() -> { text }
     *
     * `gst=1.14.4 elements=mppvideodec+,waylandsink-…`；加载失败时 text 就是原因。
     */
    void getCapabilities(JQAsyncInfo &info);
};

extern JSValue createVideoBridge(JQModuleEnv *env);
