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

#pragma once

#include <jqutil_v2/jqutil.h>
#include <memory>

#include "Media/AudioBridge.hpp"
#include "Media/MediaKeyMonitor.hpp"

using namespace JQUTIL_NS;

/**
 * AudioBridge 的 JS 桥接对象，导出为私有 jsapi 模块 `custom` 的具名导出 `AudioBridge`：
 *
 *   import { AudioBridge } from 'custom'
 *   await AudioBridge.play('/userdisk/Music/a.mp3', '0', '1')
 *
 * 数值参数一律以字符串传入（规避不同固件 Bson 数值类型差异），
 * 返回值中的位置 / 时长是数字。
 */
class JSAudioBridge : public JQPublishObject
{
private:
    std::unique_ptr<AudioBridge> BridgeObject;
    MediaKeyMonitor MediaKeys;
    std::mutex MediaKeyLifecycle;
    bool MediaKeysAllowed = true;

protected:
    void OnGCCollect() override;

public:
    JSAudioBridge();
    ~JSAudioBridge();

    /** play(path, startSecondsText?, rateText?) -> Boolean */
    void play(JQAsyncInfo &info);

    /** pause() -> Boolean */
    void pause(JQAsyncInfo &info);

    /** resume() -> Boolean */
    void resume(JQAsyncInfo &info);

    /** stop() -> Boolean */
    void stop(JQAsyncInfo &info);

    /** seek(secondsText) -> Boolean */
    void seek(JQAsyncInfo &info);

    /** setRate(rateText) -> Boolean */
    void setRate(JQAsyncInfo &info);

    /**
     * setOutputDevice(deviceText) -> String
     * 指定 ALSA 输出设备（如 `bluealsa`）；传空串 = 自动（有蓝牙就连蓝牙）。
     * 返回设置后实际生效的设备名（空串表示系统默认设备）。
     */
    void setOutputDevice(JQAsyncInfo &info);

    /** getState() -> { playing, paused, position, duration, rate, path, error, command, output } */
    void getState(JQAsyncInfo &info);

    /**
     * readTags(path, coverDir?) -> { title, artist, album, coverPath, source, duration }
     * 读取 ID3 标签并把内嵌封面写到 coverDir 下（传空则不抽封面）。
     */
    void readTags(JQAsyncInfo &info);

    /** Explicit start/stop; stays active across pause and page navigation. */
    void startMediaKeys(JQAsyncInfo &info);
    void stopMediaKeys(JQAsyncInfo &info);
    void getMediaKeyState(JQAsyncInfo &info);
};

extern JSValue createAudioBridge(JQModuleEnv *env);
