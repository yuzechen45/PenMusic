// Copyright (C) 2025 Template Author
//
// This file is part of local-music-player.
//
// local-music-player is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// local-music-player is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with local-music-player.  If not, see <https://www.gnu.org/licenses/>.

// POSIX 扩展（本文件本身不需要，但保持一致，便于后续扩展）
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "Media/JSAudioBridge.hpp"

#include <cstdlib>
#include <string>

#include "Exceptions/AssertFailed.hpp"

namespace
{
    /** 取第 index 个字符串参数，缺省时返回 fallback。 */
    std::string argString(const JQAsyncInfo &info, int index, const std::string &fallback)
    {
        if (info.Length() <= index)
            return fallback;
        if (!info[index].is_string())
            return fallback;
        return info[index].string_value();
    }

    double argNumber(const JQAsyncInfo &info, int index, double fallback)
    {
        std::string text = argString(info, index, "");
        if (text.empty())
            return fallback;
        return std::atof(text.c_str());
    }
}

JSAudioBridge::JSAudioBridge() : BridgeObject(std::make_unique<AudioBridge>()) {}
JSAudioBridge::~JSAudioBridge() { MediaKeys.stop(); }

void JSAudioBridge::OnGCCollect()
{
    std::lock_guard<std::mutex> lock(MediaKeyLifecycle);
    MediaKeysAllowed = false;
    MediaKeys.stop();
}

void JSAudioBridge::startMediaKeys(JQAsyncInfo &info)
{
    std::lock_guard<std::mutex> lock(MediaKeyLifecycle);
    if (!MediaKeysAllowed) { info.post(false); return; }
    info.post(MediaKeys.start([this](const MediaKeyEvent &event) {
        const Bson value = Bson::object{
            {"command", event.command}, {"device", event.device},
            {"code", static_cast<int>(event.code)}};
        // publishJSON queues to the JS thread and retains this bridge until delivery.
        publishJSON("mediaKey", value.dump());
    }));
}

void JSAudioBridge::stopMediaKeys(JQAsyncInfo &info)
{
    std::lock_guard<std::mutex> lock(MediaKeyLifecycle);
    MediaKeys.stop();
    info.post(true);
}

void JSAudioBridge::getMediaKeyState(JQAsyncInfo &info)
{
    const auto state = MediaKeys.status();
    Bson::array names;
    for (const auto &name : state.names) names.push_back(name);
    info.post(Bson::object{
        {"supported", true}, {"backend", "evdev"}, {"running", state.running},
        {"devices", state.devices}, {"denied", state.denied},
        {"events", static_cast<double>(state.events)}, {"names", names},
        {"error", state.error}, {"lastCommand", state.lastCommand},
        {"lastDevice", state.lastDevice}});
}

void JSAudioBridge::play(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());
        std::string path = info[0].string_value();
        double start = argNumber(info, 1, 0.0);
        double rate = argNumber(info, 2, 1.0);

        info.post(BridgeObject->play(path, start, rate));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::pause(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        BridgeObject->pause();
        info.post(true);
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::resume(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        BridgeObject->resume();
        info.post(BridgeObject->isPlaying());
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::stop(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        BridgeObject->stop();
        info.post(true);
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::seek(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        ASSERT(info.Length() >= 1);
        double seconds = argNumber(info, 0, 0.0);
        info.post(BridgeObject->seek(seconds));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::setRate(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        ASSERT(info.Length() >= 1);
        double rate = argNumber(info, 0, 1.0);
        info.post(BridgeObject->setRate(rate));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::setOutputDevice(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        std::string device = argString(info, 0, "");
        BridgeObject->setOutputDevice(device);
        info.post(BridgeObject->currentOutputDevice());
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::getState(JQAsyncInfo &info)
{
    try
    {
        ASSERT(BridgeObject != nullptr);
        info.post(Bson::object{
            {"playing", BridgeObject->isPlaying()},
            {"paused", BridgeObject->isPaused()},
            {"position", BridgeObject->position()},
            {"duration", BridgeObject->duration()},
            {"rate", BridgeObject->currentRate()},
            {"rateMode", BridgeObject->currentRateMode()},
            {"path", BridgeObject->currentPath()},
            {"error", BridgeObject->lastError()},
            {"output", BridgeObject->currentOutputDevice()},
            {"endReason", BridgeObject->currentEndReason()},
            {"endOutput", BridgeObject->currentEndOutput()},
            {"endWasBluetooth", BridgeObject->currentEndWasBluetooth()},
            {"command", BridgeObject->currentCommand()}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSAudioBridge::readTags(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());
        std::string path = info[0].string_value();
        std::string coverDir = argString(info, 1, "");

        TagResult result = AudioBridge::readTags(path, coverDir);
        info.post(Bson::object{
            {"title", result.title},
            {"artist", result.artist},
            {"album", result.album},
            {"coverPath", result.coverPath},
            {"source", result.source},
            {"error", result.error},
            {"duration", result.duration}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

JSValue createAudioBridge(JQModuleEnv *env)
{
    JQFunctionTemplateRef tpl = JQFunctionTemplate::New(env, "AudioBridge");
    tpl->InstanceTemplate()->setObjectCreator([]()
                                              { return new JSAudioBridge(); });

    tpl->SetProtoMethodPromise("play", &JSAudioBridge::play);
    tpl->SetProtoMethodPromise("pause", &JSAudioBridge::pause);
    tpl->SetProtoMethodPromise("resume", &JSAudioBridge::resume);
    tpl->SetProtoMethodPromise("stop", &JSAudioBridge::stop);
    tpl->SetProtoMethodPromise("seek", &JSAudioBridge::seek);
    tpl->SetProtoMethodPromise("setRate", &JSAudioBridge::setRate);
    tpl->SetProtoMethodPromise("setOutputDevice", &JSAudioBridge::setOutputDevice);
    tpl->SetProtoMethodPromise("getState", &JSAudioBridge::getState);
    tpl->SetProtoMethodPromise("readTags", &JSAudioBridge::readTags);
    tpl->SetProtoMethodPromise("startMediaKeys", &JSAudioBridge::startMediaKeys);
    tpl->SetProtoMethodPromise("stopMediaKeys", &JSAudioBridge::stopMediaKeys);
    tpl->SetProtoMethodPromise("getMediaKeyState", &JSAudioBridge::getMediaKeyState);

    JSAudioBridge::InitTpl(tpl);
    return tpl->CallConstructor();
}
