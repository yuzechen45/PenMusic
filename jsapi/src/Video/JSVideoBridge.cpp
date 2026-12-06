// Copyright (C) 2025 Template Author
//
// This file is part of local-music-player.
// SPDX-License-Identifier: GPL-3.0-or-later

#include "Video/JSVideoBridge.hpp"

#include <cstdlib>
#include <string>

namespace
{
    /** 取第 index 个参数当字符串；缺省返回 fallback */
    std::string argString(const JQAsyncInfo &info, int index, const std::string &fallback)
    {
        if (info.Length() <= index)
            return fallback;
        if (info[index].is_string())
            return info[index].string_value();
        return fallback;
    }

    double argNumber(const JQAsyncInfo &info, int index, double fallback)
    {
        const std::string text = argString(info, index, "");
        if (text.empty())
            return fallback;
        return std::atof(text.c_str());
    }

    int argInt(const JQAsyncInfo &info, int index, int fallback)
    {
        const double value = argNumber(info, index, static_cast<double>(fallback));
        return static_cast<int>(value);
    }
}

void JSVideoBridge::OnGCCollect() {}

JSVideoBridge::JSVideoBridge() : Bridge(VideoBridge::instance())
{
    /* 内核线程从这里把事件推回 JS。注册在构造里、注销在析构里：
       页面重复挂载时后一个实例接管，前一个析构时不能把新的顺手注销掉，
       所以析构里只在「还是我」的时候清空（见 emitVideoEvent 的注释）。 */
    Bridge.setEventSink(this);
}

JSVideoBridge::~JSVideoBridge()
{
    Bridge.setEventSink(nullptr);
    Bridge.stop();
}

void JSVideoBridge::emitVideoEvent(const std::string &topic, const std::string &json)
{
    /* 可能在取样线程里被调用：publishJSON 只把 topic + json 入队，
       真正的回调在 JS 线程执行 —— 这里绝不能碰 QuickJS 的堆。 */
    publishJSON(topic, json, JQ_PUBLISH_TYPE_ASYNC);
}

void JSVideoBridge::play(JQAsyncInfo &info)
{
    try
    {
        VideoOptions options;
        options.path = argString(info, 0, "");
        options.screenW = argInt(info, 1, 800);
        options.screenH = argInt(info, 2, 254);
        options.rectX = argInt(info, 3, 0);
        options.rectY = argInt(info, 4, 0);
        options.rectW = argInt(info, 5, options.screenW);
        options.rectH = argInt(info, 6, options.screenH);
        options.rate = argNumber(info, 7, 1.0);
        options.volume = argInt(info, 8, 70);
        /* 第 10 个参数：是否把画面贴到宿主主表面（"1" / "0"） */
        options.hostSurface = argInt(info, 9, 0) != 0;
        /* 第 11 个参数：控制栏是否可见（决定画面矩形，也决定推不推事件） */
        options.controls = argInt(info, 10, 1) != 0;
        /* 第 12 个参数：显示后端 0 自动 / 1 贴宿主表面 / 2 KMS 平面 / 3 独立窗口 */
        options.sinkMode = argInt(info, 11, 0);
        options.audioDevice = argString(info, 12, "");
        options.alignmentY = argInt(info, 13, 0);

        VideoStatus status;
        const bool ok = Bridge.play(options, &status);
        info.post(Bson::object{
            {"ok", ok},
            {"error", status.error},
            {"videoW", status.videoW},
            {"videoH", status.videoH},
            /* 时长统一给毫秒（和 getPosition/getDuration 的 {ms} 口径一致） */
            {"durationMs", static_cast<double>(status.duration * 1000.0)},
            {"backend", status.backend},
            /* 画面落在哪、有没有贴上宿主表面：界面起播后立刻就能显示，不用再问一次 */
            {"rectX", status.rectX},
            {"rectY", status.rectY},
            {"rectW", status.rectW},
            {"rectH", status.rectH},
            {"hostNote", status.hostNote}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSVideoBridge::pause(JQAsyncInfo &info)
{
    info.post(Bridge.pause());
}

void JSVideoBridge::resume(JQAsyncInfo &info)
{
    info.post(Bridge.resume());
}

void JSVideoBridge::stop(JQAsyncInfo &info)
{
    info.post(Bridge.stop());
}

void JSVideoBridge::seek(JQAsyncInfo &info)
{
    const double seconds = argNumber(info, 0, 0.0);
    info.post(Bridge.seek(seconds));
}

void JSVideoBridge::setRate(JQAsyncInfo &info)
{
    info.post(Bridge.setRate(argNumber(info, 0, 1.0)));
}

void JSVideoBridge::setView(JQAsyncInfo &info)
{
    const int x = argInt(info, 0, 0);
    const int y = argInt(info, 1, 0);
    const int w = argInt(info, 2, 800);
    const int h = argInt(info, 3, 254);
    info.post(Bridge.setView(x, y, w, h));
}

void JSVideoBridge::setViewport(JQAsyncInfo &info)
{
    info.post(Bridge.setViewport(argNumber(info, 0, 1), argNumber(info, 1, 0), argNumber(info, 2, 0)));
}

void JSVideoBridge::setAlignment(JQAsyncInfo &info)
{
    info.post(Bridge.setAlignment(argInt(info, 0, 0)));
}

void JSVideoBridge::getStatus(JQAsyncInfo &info)
{
    const VideoStatus status = Bridge.status();
    info.post(Bson::object{
        {"ok", status.ok},
        {"playing", status.playing},
        {"paused", status.paused},
        {"eos", status.eos},
        {"videoW", status.videoW},
        {"videoH", status.videoH},
        {"positionMs", static_cast<double>(status.position * 1000.0)},
        {"durationMs", static_cast<double>(status.duration * 1000.0)},
        {"backend", status.backend},
        {"error", status.error}});
}

void JSVideoBridge::setControls(JQAsyncInfo &info)
{
    const bool visible = argInt(info, 0, 1) != 0;
    info.post(Bridge.setControls(visible));
}

void JSVideoBridge::getInfo(JQAsyncInfo &info)
{
    /* 一次调用把「显示层现状 + 播放现状」全带回去：界面只发一次跨线程请求 */
    const VideoStatus status = Bridge.status();
    info.post(Bson::object{
        {"ok", status.ok},
        {"screenW", status.screenW},
        {"screenH", status.screenH},
        {"controls", status.controls},
        {"rectX", status.rectX},
        {"rectY", status.rectY},
        {"rectW", status.rectW},
        {"rectH", status.rectH},
        {"videoW", status.videoW},
        {"videoH", status.videoH},
        {"backend", status.backend},
        {"hostNote", status.hostNote},
        {"playing", status.playing},
        {"paused", status.paused},
        {"eos", status.eos},
        {"positionMs", static_cast<double>(status.position * 1000.0)},
        {"durationMs", static_cast<double>(status.duration * 1000.0)},
        {"error", status.error}});
}

void JSVideoBridge::getPosition(JQAsyncInfo &info)
{
    const double seconds = Bridge.position();
    info.post(Bson::object{{"ms", static_cast<double>(seconds * 1000.0)}});
}

void JSVideoBridge::getDuration(JQAsyncInfo &info)
{
    const double seconds = Bridge.duration();
    info.post(Bson::object{{"ms", static_cast<double>(seconds * 1000.0)}});
}

void JSVideoBridge::getCapabilities(JQAsyncInfo &info)
{
    /* 只读探测，绝不改播放状态；诊断页与失败提示都用它 */
    info.post(Bson::object{{"text", Bridge.capabilities()}});
}

JSValue createVideoBridge(JQModuleEnv *env)
{
    JQFunctionTemplateRef tpl = JQFunctionTemplate::New(env, "VideoBridge");
    tpl->InstanceTemplate()->setObjectCreator([]()
                                              { return new JSVideoBridge(); });

    tpl->SetProtoMethodPromise("play", &JSVideoBridge::play);
    tpl->SetProtoMethodPromise("pause", &JSVideoBridge::pause);
    tpl->SetProtoMethodPromise("resume", &JSVideoBridge::resume);
    tpl->SetProtoMethodPromise("stop", &JSVideoBridge::stop);
    tpl->SetProtoMethodPromise("seek", &JSVideoBridge::seek);
    tpl->SetProtoMethodPromise("setRate", &JSVideoBridge::setRate);
    tpl->SetProtoMethodPromise("setView", &JSVideoBridge::setView);
    tpl->SetProtoMethodPromise("setViewport", &JSVideoBridge::setViewport);
    tpl->SetProtoMethodPromise("setAlignment", &JSVideoBridge::setAlignment);
    tpl->SetProtoMethodPromise("setControls", &JSVideoBridge::setControls);
    tpl->SetProtoMethodPromise("getInfo", &JSVideoBridge::getInfo);
    tpl->SetProtoMethodPromise("getStatus", &JSVideoBridge::getStatus);
    tpl->SetProtoMethodPromise("getPosition", &JSVideoBridge::getPosition);
    tpl->SetProtoMethodPromise("getDuration", &JSVideoBridge::getDuration);
    tpl->SetProtoMethodPromise("getCapabilities", &JSVideoBridge::getCapabilities);

    JSVideoBridge::InitTpl(tpl);
    return tpl->CallConstructor();
}
