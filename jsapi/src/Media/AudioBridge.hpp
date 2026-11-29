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

#include <mutex>
#include <string>
#include <sys/types.h>

/**
 * 标签读取结果（供 JS 侧使用）。
 */
struct TagResult
{
    std::string title;
    std::string artist;
    std::string album;
    std::string coverPath;  // 内嵌封面落盘后的路径；没有则为空
    std::string source;     // id3v2 / id3v1 / estimate / none
    std::string error;
    double duration = 0.0;
};

/**
 * 音频播放实现。
 *
 * 背景：这台固件的 JS 侧完全没有音频接口（$falcon.soundPlayer 不存在，
 * $falcon.jsapi 只有 http / modal / storage），但设备本身有完整的音频栈：
 *
 *   card 0: rockchip,rk817-codec   （/dev/snd/pcmC0D0p 播放节点）
 *   /usr/bin/ffmpeg 4.1.3          （解码：mp3 / flac / aac ...）
 *   /usr/bin/aplay                 （ALSA 输出）
 *
 * 因此这里不链接 ALSA / GStreamer，而是「启动一条 shell 管道」来播放：
 *
 *   ffmpeg -ss <起点> -i <文件> [-af atempo=<倍速>] -f wav - | aplay -q -
 *
 * 进程控制用 fork + execl（而不是 popen），这样才能拿到 pid 并随时终止。
 * 暂停 / 拖动 / 变速都通过「记录位置 -> 重启进程 -> 从该位置继续」实现，
 * 代价是每次操作有 0.1~0.3 秒的重启延迟。
 */
class AudioBridge
{
public:
    AudioBridge();
    ~AudioBridge();

    /** 开始播放；startSeconds 为起始位置，rate 为倍速（1.0 为原速）。 */
    bool play(const std::string &path, double startSeconds, double rate);

    /** 暂停：终止子进程并记住已播位置。 */
    void pause();

    /** 从暂停处继续。 */
    void resume();

    /** 停止并复位。 */
    void stop();

    /** 跳转到指定秒数（会重启进程）。 */
    bool seek(double seconds);

    /** 设置倍速（会重启进程）。 */
    bool setRate(double rate);

    /** 当前播放位置（秒）。 */
    double position();

    /** 当前曲目总时长（秒）；未知时返回 0。 */
    double duration();

    bool isPlaying();
    bool isPaused();

    std::string currentPath();
    double currentRate();
    std::string lastError();
    /** 当前变速方式：atempo（保持音调）/ asetrate（变调）/ none（原速）。 */
    std::string currentRateMode();

    /**
     * 指定 ALSA 输出设备（例如 `bluealsa`）。传空 = 自动。
     *
     * 自动模式的行为：有蓝牙连着时优先挑蓝牙 PCM，挑不到就用系统默认设备；
     * 无论自动还是手动，只要这条设备启动失败，都会自动退回系统默认设备。
     */
    void setOutputDevice(const std::string &device);
    /** 当前实际下发给 aplay 的设备名；空串表示用系统默认设备（aplay 不带 -D）。 */
    std::string currentOutputDevice();

    /**
     * 上一次子进程退出的原因：
     *   ""        还没退过（或刚启动新的一次播放）
     *   "eos"     正常播到结尾
     *   "aborted" 半路退出（蓝牙断开、设备被占用等）
     *             —— 此时已停在本首当前位置并置为暂停态，不会再「假装播完」。
     * JS 侧靠它区分「该切下一首」还是「该停住」。
     */
    std::string currentEndReason();

    /**
     * **中断发生的那一刻**实际在用的输出设备（诊断 / 判定专用，空串 = 当时走系统默认）。
     *
     * 为什么不能直接读 currentOutputDevice()：半路中断时 reapLocked() 会主动把
     * device_ / autoDevice_ 清掉（那条通路已经不可信，下一次不能再用），
     * 于是等 JS 轮询上来时读到的已经是空串 —— 「刚才走的是不是蓝牙」这个
     * **唯一的关键证据就丢了**，蓝牙断开被当成普通异常退出，照旧切下一首
     * （表现就是「蓝牙断了既没暂停、还跳歌」）。
     * 所以中断的一瞬间先把证据抄一份存下来，直到下一次播放才清。
     */
    std::string currentEndOutput();

    /**
     * 中断时那条通路是不是蓝牙。
     *
     * 和 currentEndOutput() 同源，都是**中断瞬间的快照**，不是实时状态：
     * 实时状态在「刚断开」这一刻恰恰是最不可信的（BlueZ 还在报已连接）。
     */
    bool currentEndWasBluetooth();

    /** ffmpeg 是否支持 atempo 滤镜（只探测一次并缓存）。 */
    static bool atempoSupported();

    /** 供诊断用：当前实际执行的命令行。 */
    std::string currentCommand();

    /**
     * 读取音频标签（ID3v2 / ID3v1）并抽取内嵌封面。
     * @param path      音频文件
     * @param coverDir  封面落盘目录（不存在会尝试创建）；传空则跳过封面
     */
    static TagResult readTags(const std::string &path, const std::string &coverDir);

private:
    std::mutex mutex_;
    pid_t pid_;
    std::string path_;
    std::string lastError_;
    std::string lastCommand_;
    double baseOffset_;   // 本次启动时的起始位置（秒）
    double rate_;
    double duration_;
    int sampleRate_;      // 源采样率（asetrate 降级方案需要）
    std::string rateMode_;
    bool paused_;
    long long startedAtMs_;
    /** 上一次子进程退出原因："" / "eos" / "aborted"（见 currentEndReason） */
    std::string endReason_;
    /**
     * 中断瞬间的输出设备快照 + 它是不是蓝牙（见 currentEndOutput）。
     * 必须在清 device_ **之前**抄下来，否则证据就没了。
     */
    std::string endOutput_;
    bool endWasBluetooth_;

    /* ---- 输出设备（蓝牙相关） ---- */
    std::string outputDevice_;    // 手动指定；空 = 自动
    std::string device_;          // 本次实际使用的设备；空 = aplay 默认设备
    std::string autoDevice_;      // 自动探测的结果（诊断用）
    long long deviceProbedAtMs_;  // 上次自动探测的时间（0 = 还没探过）
    /**
     * 一次性标记：下一次启动**强制用系统默认设备**。
     * 由「半路中断」置位 —— 蓝牙刚断时信号还没更新，缓存里的 bluealsa 是
     * 「打开成功却不出声」，启动失败的回退救不回来，只能主动避开。用完即清。
     */
    bool preferDefaultOnce_;

    void killChildLocked();
    void reapLocked();
    void launchLocked(double offset);
    /**
     * 启动播放进程并验证它真的活着（180ms 后仍在运行），**不做任何回退**。
     */
    bool tryLaunchLocked(double offset);
    /**
     * 启动播放进程；失败时按顺序回退：
     *   1. atempo 不被支持 -> 退回原速；
     *   2. 输出设备（蓝牙）不可用 -> 退回系统默认设备。
     */
    bool launchVerified(double offset);
    double positionLocked();

    /** 解析本次要用的输出设备（手动优先；自动结果带 10 秒缓存，避免每次播放都去探测）。 */
    void resolveDeviceLocked();
    /**
     * 走一遍系统探测，挑出蓝牙输出设备；挑不到返回空串。
     *
     * 顺序：蓝牙栈在跑 -> 确保 bluealsa 在跑 -> D-Bus 取 MAC -> 
     * `bluealsa:DEV=<MAC>,PROFILE=a2dp` -> aplay -L 里的蓝牙 PCM ->
     * /proc/asound/cards 里的蓝牙声卡 -> pulse -> 空（系统默认）。
     */
    std::string detectOutputDevice();
    /** 蓝牙栈（bluetoothd）是否在跑；不在跑就完全没有蓝牙音频可言。 */
    static bool bluetoothStackRunning();
    /**
     * **当前是否真的有蓝牙设备连着**（实时判断，不带缓存）。
     *
     * 权威来源是 BlueZ 的 `GetManagedObjects`（Device1 的 Connected 属性）；
     * 查不到（没装 dbus-send / org.bluez 不在总线上）才退到 bluetoothctl / hcitool。
     * 这条闸门决定「要不要走蓝牙」，是所有蓝牙判断里最关键的一个。
     */
    static bool bluetoothAudioReady();
    /** bluealsa 守护进程是否在跑。 */
    static bool bluealsaRunning();
    /** 确保 bluealsa 在跑：程序在、进程不在就起来（这是本机蓝牙出声的前提）。 */
    static bool ensureBluealsaRunning();
    /** 通过 BlueALSA 的 D-Bus 接口取出已连接设备的 MAC；取不到返回空串。 */
    static std::string discoverBluetoothMac();
    /** 当前有没有蓝牙设备连着（探测工具缺失时返回 true，让上层先试后回退）。 */
    static bool bluetoothConnected();
    /** 跑一条命令并读回全部输出（popen）。 */
    static std::string runCommand(const char *command);

    static long long nowMs();
    static std::string shellQuote(const std::string &value);
    static std::string numberToText(double value);
    std::string buildCommand(const std::string &path, double offset, double rate);
    static void probeStreamInfo(const std::string &path, double &duration, int &sampleRate);
    static double probeDurationViaFfmpeg(const std::string &path, int &sampleRate);
};
