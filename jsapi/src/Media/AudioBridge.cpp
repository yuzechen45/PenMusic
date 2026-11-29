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

// POSIX 扩展：fork / execl / waitpid / kill
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "Media/AudioBridge.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fstream>
#include <iomanip>
#include <signal.h>
#include <sstream>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "Media/AudioOutput.hpp"
#include "Media/TagReader.hpp"

namespace
{
    const double MIN_RATE = 0.5;
    const double MAX_RATE = 2.0;

    /** ffmpeg 的 atempo 滤镜在 4.x 上支持 0.5 ~ 100，这里收窄到音乐合理的范围。 */
    double clampRate(double rate)
    {
        if (!(rate > 0.0))
            return 1.0;
        return std::max(MIN_RATE, std::min(MAX_RATE, rate));
    }
}

AudioBridge::AudioBridge()
    : pid_(-1), baseOffset_(0.0), rate_(1.0), duration_(0.0), sampleRate_(0),
      rateMode_("none"), paused_(false), startedAtMs_(0), endWasBluetooth_(false),
      deviceProbedAtMs_(0), preferDefaultOnce_(false)
{
}

AudioBridge::~AudioBridge()
{
    std::lock_guard<std::mutex> guard(mutex_);
    killChildLocked();
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

long long AudioBridge::nowMs()
{
    struct timespec ts;
    if (::clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
        return 0;
    return static_cast<long long>(ts.tv_sec) * 1000LL + ts.tv_nsec / 1000000LL;
}

std::string AudioBridge::shellQuote(const std::string &value)
{
    std::string out = "'";
    for (std::size_t i = 0; i < value.size(); i++)
    {
        if (value[i] == '\'')
            out += "'\\''";
        else
            out += value[i];
    }
    out += "'";
    return out;
}

std::string AudioBridge::numberToText(double value)
{
    std::ostringstream stream;
    stream << std::fixed << std::setprecision(3) << value;
    return stream.str();
}

std::string AudioBridge::buildCommand(const std::string &path, double offset, double rate)
{
    // -ss 放在 -i 之前是「输入定位」，比输出定位快得多；
    // -loglevel error 让 ffmpeg 安静；末尾统一丢弃输出，避免污染小程序日志。
    std::string command = "ffmpeg -hide_banner -loglevel error";
    if (offset > 0.05)
        command += " -ss " + numberToText(offset);
    command += " -i " + shellQuote(path);

    if (rate > 0.0 && rate != 1.0)
    {
        if (atempoSupported())
        {
            // 首选：atempo 保持音调不变
            command += " -af atempo=" + numberToText(rate);
            rateMode_ = "atempo";
        }
        else if (sampleRate_ > 0)
        {
            // 降级：改采样率再重采样。不需要 atempo，但会同时改变音调（"磁带变速"效果）
            command += " -af asetrate=" + numberToText(sampleRate_ * rate) +
                       ",aresample=" + numberToText(sampleRate_);
            rateMode_ = "asetrate";
        }
        else
        {
            rateMode_ = "none";
        }
    }
    else
    {
        rateMode_ = "none";
    }

    /*
     * 输出侧分两种：
     *
     * 蓝牙（BlueALSA）：强制 48k / 双声道 / S16_LE 的**裸流**。
     *   A2DP 走 SBC，bluealsa 的 PCM 基本不接受任意格式协商，喂 WAV 很可能直接被拒。
     *   **48k 是照 `icon/bt.sh` 对齐的**（那份脚本是先在设备上验证通的）：
     *     ffmpeg -i ... -f s16le -ar 48000 -ac 2 -acodec pcm_s16le - | ... 48000 ...
     *   两边都写 48000 是必须的：`-ar` 决定 ffmpeg 吐什么，`aplay -r` 决定它按什么
     *   解释这段裸流 —— 只改一个，bluealsa 收到的就是被解释错速率的音频（音调不对）。
     *   注意这里**不能用 sampleRate_**：那是源文件的采样率（TagReader 探出来的），
     *   拿它当输出速率会在不同歌曲之间来回变，蓝牙侧反而更容易卡。
     *
     * 板载声卡：照旧走 WAV，aplay 自己解析头（WAV 头里有真实速率，不用写死）。
     */
    if (AudioOutput::isBluetoothDeviceName(device_))
    {
        command += " -ar 48000 -ac 2 -f s16le - 2>/dev/null | aplay -q -r 48000 -c 2 -f S16_LE";
    }
    else
    {
        command += " -f wav - 2>/dev/null | aplay -q";
    }

    // 不指定设备时 aplay 只用 ALSA 的 default（板载声卡），
    // 而蓝牙连上后固件会关掉板载扬声器通路，结果就是「一点声音都没有」。
    if (!device_.empty())
        command += " -D " + shellQuote(device_);
    command += " - >/dev/null 2>&1";
    return command;
}

/* ------------------------------------------------------------------ */
/* 输出设备（蓝牙）                                                     */
/* ------------------------------------------------------------------ */

std::string AudioBridge::runCommand(const char *command)
{
    std::string out;
    FILE *pipe = ::popen(command, "r");
    if (pipe == nullptr)
        return out;

    char buffer[512];
    while (::fgets(buffer, sizeof(buffer), pipe) != nullptr)
    {
        out += buffer;
        // 防御：输出异常大时别把内存吃光
        if (out.size() > 16384)
            break;
    }
    ::pclose(pipe);
    return out;
}

bool AudioBridge::bluetoothStackRunning()
{
    // 与 PulseBox 一致：ps 里有 bluetoothd 才算这台机器有蓝牙栈。
    // 比 bluetoothctl / hcitool 靠谱 —— 那两个工具很多固件根本不装。
    std::string text = runCommand("ps 2>/dev/null | grep -i bluetoothd | grep -v grep");
    if (text.find("bluetoothd") != std::string::npos)
        return true;

    /*
     * ps 看不到不代表没有蓝牙栈 —— 这是真机上「连了蓝牙却完全没反应」的
     * 头号嫌疑：有些固件的 ps 裁得很干净（只列部分进程），或者守护进程换了名字。
     * 补两条更硬的证据：
     *   1) bluealsa 进程在跑 —— 没有蓝牙协议栈它根本起不来；
     *   2) 系统总线上答得出 org.bluez —— BlueZ 自己还在。
     * 两条任意一条成立就算有栈。JS 侧（services/bluetooth.js 的 detect）用的是
     * 同一套判据，两边不能有一边更严，否则会出现「界面说有蓝牙、引擎说没有」。
     */
    std::string alsa = runCommand("ps 2>/dev/null | grep -i bluealsa | grep -v grep");
    if (alsa.find("bluealsa") != std::string::npos)
        return true;

    std::string managed = runCommand("dbus-send --system --print-reply --dest=org.bluez / "
                                     "org.freedesktop.DBus.ObjectManager.GetManagedObjects 2>/dev/null");
    return managed.find("org.bluez") != std::string::npos;
}

bool AudioBridge::bluealsaRunning()
{
    std::string text = runCommand("ps 2>/dev/null | grep -i bluealsa | grep -v grep");
    return text.find("bluealsa") != std::string::npos;
}

/**
 * 确保 bluealsa 在跑 —— 这是本机蓝牙出声的**前提**。
 *
 * PulseBox 的做法（从它的 .so 里挖出来的原文）：
 *   ps | grep bluealsa | grep -v grep >/dev/null || \
 *   (/usr/bin/bluealsa --profile=a2dp-source --sbc-quality=0 >/tmp/pulsebox-bluealsa.log 2>&1 &)
 * 也就是说：固件里**装了** bluealsa，但**默认不启动**，要应用自己拉起来。
 * 我们之前只做了「挑设备名 -> aplay -D」，没管守护进程，这很可能就是
 * 「连上蓝牙后一点声音都没有」的真正原因。
 */
bool AudioBridge::ensureBluealsaRunning()
{
    if (bluealsaRunning())
        return true;

    // 没有这个程序就别折腾了
    std::string path = runCommand("ls /usr/bin/bluealsa /usr/sbin/bluealsa 2>/dev/null");
    if (path.find("bluealsa") == std::string::npos)
        return false;

    // 后台拉起：stdout/stderr 都要重定向到文件，否则 popen 的管道不会关闭、
    // pclose 会一直等 bluealsa 退出。
    runCommand("/usr/bin/bluealsa --profile=a2dp-source --sbc-quality=0 "
               ">/tmp/mlp-bluealsa.log 2>&1 &");

    // 给它一点时间把 D-Bus 名字注册上（只有真的要现启动时才会走到这里）
    ::usleep(500000);
    return bluealsaRunning();
}

std::string AudioBridge::discoverBluetoothMac()
{
    /*
     * 与 PulseBox 同一条 D-Bus 查询，但**去掉了 grep -o 管道**：
     *   dbus-send --system --dest=org.bluealsa --print-reply /org/bluealsa \
     *     org.bluealsa.Manager1.GetPCMs
     * 本机 busybox 的 grep 不支持 -o（当初时长读成 0 就是这个坑），
     * 所以直接读原始输出、在 C++ 里解析（AudioOutput::parseBluealsaMac）。
     */
    std::string text = runCommand("dbus-send --system --dest=org.bluealsa --print-reply "
                                  "/org/bluealsa org.bluealsa.Manager1.GetPCMs 2>/dev/null");
    return AudioOutput::parseBluealsaMac(text);
}

bool AudioBridge::bluetoothConnected()
{
    // 先问最权威的 BlueZ 5 客户端，老固件上再退到 hcitool。
    std::string byCtl = runCommand("bluetoothctl devices Connected 2>/dev/null");
    std::string byHci = runCommand("hcitool con 2>/dev/null");
    return AudioOutput::looksConnected(byCtl, byHci);
}

/**
 * 当前是否真有蓝牙设备连着 —— 实时、权威，**不带缓存**。
 *
 * 为什么需要它（踩过的坑）：
 *   上一版只在「退化路径」上做了保守判断，结果蓝牙一断/一关，
 *   仍然会挑中某个 bluealsa 设备（BlueALSA 的 PCM 对象可能残留、或设置里钉着旧设备），
 *   `aplay -D bluealsa...` 打开了却不出声，机身扬声器也跟着哑了 —— 比修之前更糟。
 *   所以现在把「有没有设备连着」提到前面当**闸门**：过不了这道门就老老实实用默认设备。
 *
 * 以 BlueZ 的 GetManagedObjects 为准：只要 dbus-send 能跑出东西，就以它的答案为准，
 * 不再去问 bluetoothctl / hcitool（那两个工具在不少固件上根本没有）。
 */
bool AudioBridge::bluetoothAudioReady()
{
    std::string managed = runCommand("dbus-send --system --print-reply --dest=org.bluez / "
                                     "org.freedesktop.DBus.ObjectManager.GetManagedObjects 2>/dev/null");
    if (managed.find("org.bluez") != std::string::npos)
    {
        if (AudioOutput::hasConnectedDevice(managed))
            return true;

        /*
         * BlueZ 在骂人（能答得出对象树）但没报「Connected = true」时，别急着否决。
         * BlueALSA 只在**真正有设备连着**时才登记 PCM 对象，所以它那儿的设备路径
         * 是一条独立的证据：GetPCMs 里有东西，就说明确实连着一台。
         * 之前的写法直接 return false，真机上表现为「手动切到蓝牙没反应，
         * 引擎悄悄退回扬声器」—— 用户看到的就是「点了没用」。
         */
        std::string mac = discoverBluetoothMac();
        if (!mac.empty())
            return true;
    }

    return bluetoothConnected();
}

std::string AudioBridge::detectOutputDevice()
{
    /*
     * 闸门：没有蓝牙栈、或者当前没有设备连着，就一律不碰蓝牙。
     * 这两条都在 ensureBluealsaRunning 之前 —— 没设备连着时连守护进程都不该起。
     */
    if (!bluetoothStackRunning())
        return std::string();

    /*
     * 先把 bluealsa 拉起来，再判断「有没有设备连着」。
     * 顺序不能反：GetPCMs 只有守护进程在跑时才答得出来，而它是 BlueZ 解析
     * 没认出设备时的第三条证据（见 bluetoothAudioReady）。代价是没设备连着时
     * 也会起一个后台进程 —— 它本来就是本机蓝牙出声的前提，常驻无害。
     */
    ensureBluealsaRunning();

    if (!bluetoothAudioReady())
        return std::string();

    // 1) 最准：BlueALSA 的 D-Bus 报出来的具体设备，带 MAC
    std::string name = AudioOutput::bluealsaDeviceName(discoverBluetoothMac());
    if (!name.empty())
        return name;

    // 2) 拿不到 MAC（没装 dbus-send，或守护进程刚起来还没连上）：
    //    退回裸 bluealsa PCM，BlueALSA 的插件会自己挑当前连接的设备。
    std::string pcms = AudioOutput::parsePcmNames(runCommand("aplay -L 2>/dev/null"));
    std::string pcm = AudioOutput::pickBluetoothPcm(pcms);
    if (!pcm.empty())
        return pcm;

    // 3) 单独注册了一张蓝牙声卡的情况
    std::string card = AudioOutput::pickBluetoothCard(runCommand("cat /proc/asound/cards 2>/dev/null"));
    if (!card.empty())
        return card;

    // 4) 最后退而求其次：PulseAudio 会跟随系统当前输出，蓝牙连上时它就在蓝牙上
    return AudioOutput::pickNamedPcm(pcms, "pulse");
}

void AudioBridge::resolveDeviceLocked()
{
    /*
     * 一次性「优先默认设备」。
     * 上一次播放是**半路中断**的（多半是蓝牙刚断），说明刚才那条通路刚死，
     * 而断开瞬间的信号可能还没更新、仍会挑中 bluealsa —— 那条路是
     * 「打开成功但不出声」，回退逻辑救不回来。
     * 所以这一次直接走系统默认设备（板载扬声器），并且把缓存作废；
     * 用完就清标记，下下次再正常探测蓝牙。
     */
    if (preferDefaultOnce_)
    {
        preferDefaultOnce_ = false;
        autoDevice_.clear();
        device_.clear();
        deviceProbedAtMs_ = 0;
        return;
    }

    /*
     * 手动指定的设备优先，但**钉的是蓝牙设备时不盲从**：
     * 蓝牙断开 / 关掉之后，如果还照用那个 bluealsa 名，aplay 打开了却不出声，
     * 机身扬声器也跟着哑掉（这就是上一版最要命的回归）。
     * 这里只是「这次不用它」，设置本身保留 —— 蓝牙回来照样生效。
     */
    if (!outputDevice_.empty())
    {
        if (!AudioOutput::isBluetoothDeviceName(outputDevice_) || bluetoothAudioReady())
        {
            device_ = outputDevice_;
            return;
        }
    }

    /*
     * 自动探测要走 popen 起好几个进程（上百毫秒），不能每次播放都做，所以缓存 10 秒。
     * 但**缓存的如果是蓝牙设备，每次都要重新过一遍「现在还有没有蓝牙连着」**：
     *   位置换来的是「普通扬声器路径零额外开销」——
     *   缓存里是空串（默认设备）时连一次 popen 都不多花。
     */
    const long long DEVICE_TTL_MS = 10000;
    long long now = nowMs();
    bool cacheValid = (deviceProbedAtMs_ != 0) && ((now - deviceProbedAtMs_) < DEVICE_TTL_MS);

    if (cacheValid && !AudioOutput::isBluetoothDeviceName(autoDevice_))
    {
        device_ = autoDevice_;
        return;
    }

    if (cacheValid && !bluetoothAudioReady())
    {
        // 缓存的是蓝牙设备、而蓝牙已经没了：立刻作废，这次就走默认设备
        autoDevice_.clear();
        device_.clear();
        deviceProbedAtMs_ = now;
        return;
    }

    if (cacheValid)
    {
        // 蓝牙还在，设备名可以继续用缓存
        device_ = autoDevice_;
        return;
    }

    autoDevice_ = detectOutputDevice();
    deviceProbedAtMs_ = now;
    device_ = autoDevice_;
}

void AudioBridge::setOutputDevice(const std::string &device)
{
    std::lock_guard<std::mutex> guard(mutex_);
    outputDevice_ = device;
    // 立刻按新设置重启，让改动即时生效
    autoDevice_.clear();
    deviceProbedAtMs_ = 0;
    device_.clear();

    if (path_.empty() || paused_ || pid_ <= 0)
        return;

    double current = positionLocked();
    killChildLocked();
    launchVerified(current);
}

std::string AudioBridge::currentOutputDevice()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return device_;
}

std::string AudioBridge::currentEndReason()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return endReason_;
}

std::string AudioBridge::currentEndOutput()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return endOutput_;
}

bool AudioBridge::currentEndWasBluetooth()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return endWasBluetooth_;
}

/**
 * 探测 ffmpeg 是否支持 atempo 滤镜。
 * 之前是靠"启动失败再回退"来猜，导致失败时界面上既没有生效也没有原因，
 * 这里直接跑一次最小用例问清楚，并且只问一次。
 */
bool AudioBridge::atempoSupported()
{
    static int cached = -1;
    if (cached >= 0)
        return cached == 1;

    std::string command = "ffmpeg -hide_banner -loglevel error -f lavfi -i "
                          "\"sine=frequency=440:duration=0.1\" -af atempo=1.5 -f null - "
                          ">/dev/null 2>&1";
    int status = std::system(command.c_str());
    cached = (status == 0) ? 1 : 0;
    return cached == 1;
}

/**
 * 用 ffmpeg 读出时长。
 * `ffmpeg -i <file>`（不给输出）会打印元信息后报错退出，这是最常见的取时长技巧。
 *
 * 注意：这里**不在 shell 里用 grep** —— busybox 的 grep 不一定支持 -o，
 * 之前那版失败后时长恒为 0，直接导致「进度条不动 + 拖动失效」。
 * 现在整段输出读回来在 C++ 里解析。
 */
double AudioBridge::probeDurationViaFfmpeg(const std::string &path, int &sampleRate)
{
    sampleRate = 0;

    std::string command = "ffmpeg -hide_banner -i " + shellQuote(path) + " 2>&1";
    FILE *pipe = ::popen(command.c_str(), "r");
    if (pipe == nullptr)
        return 0.0;

    std::string output;
    char buffer[1024];
    std::size_t readBytes = 0;
    while ((readBytes = ::fread(buffer, 1, sizeof(buffer), pipe)) > 0)
        output.append(buffer, readBytes);
    ::pclose(pipe);

    // 采样率：找 "44100 Hz" 这类片段
    std::size_t hzPos = output.find(" Hz");
    if (hzPos != std::string::npos)
    {
        std::size_t end = hzPos;
        std::size_t start = end;
        while (start > 0 && output[start - 1] >= '0' && output[start - 1] <= '9')
            start--;
        if (start < end)
            sampleRate = std::atoi(output.substr(start, end - start).c_str());
    }

    std::size_t pos = output.find("Duration: ");
    if (pos == std::string::npos)
        return 0.0;

    std::string stamp = output.substr(pos + 10, 11); // HH:MM:SS.mmm
    int hours = 0;
    int minutes = 0;
    double seconds = 0.0;
    if (std::sscanf(stamp.c_str(), "%d:%d:%lf", &hours, &minutes, &seconds) != 3)
        return 0.0;
    return hours * 3600.0 + minutes * 60.0 + seconds;
}

/** 先问 ffmpeg（同时拿到采样率），失败再按 MP3 帧头估算。 */
void AudioBridge::probeStreamInfo(const std::string &path, double &duration, int &sampleRate)
{
    duration = probeDurationViaFfmpeg(path, sampleRate);
    if (duration <= 0.0)
    {
        duration = TagReader::estimateDuration(path);
        sampleRate = 0;
    }
}

/* ------------------------------------------------------------------ */
/* 标签与内嵌封面                                                       */
/* ------------------------------------------------------------------ */

namespace
{
    /** FNV-1a，用来给封面文件取一个稳定的名字。 */
    std::string hashText(const std::string &text)
    {
        unsigned long long hash = 1469598103934665603ULL;
        for (std::size_t i = 0; i < text.size(); i++)
        {
            hash ^= static_cast<unsigned char>(text[i]);
            hash *= 1099511628211ULL;
        }
        char buffer[32];
        std::snprintf(buffer, sizeof(buffer), "%016llx", hash);
        return std::string(buffer);
    }

    std::string extensionForMime(const std::string &mime)
    {
        if (mime.find("png") != std::string::npos)
            return ".png";
        if (mime.find("webp") != std::string::npos)
            return ".webp";
        if (mime.find("gif") != std::string::npos)
            return ".gif";
        if (mime.find("bmp") != std::string::npos)
            return ".bmp";
        return ".jpg";
    }

    void ensureDirectory(const std::string &path)
    {
        if (path.empty())
            return;
        std::string current;
        for (std::size_t i = 0; i < path.size(); i++)
        {
            current += path[i];
            if (path[i] == '/' && current.size() > 1)
                ::mkdir(current.c_str(), 0755);
        }
        ::mkdir(path.c_str(), 0755);
    }
}

TagResult AudioBridge::readTags(const std::string &path, const std::string &coverDir)
{
    TagResult result;
    result.source = "none";

    if (path.empty())
    {
        result.error = "路径为空";
        return result;
    }

    AudioTags tags = TagReader::read(path);
    result.title = tags.title;
    result.artist = tags.artist;
    result.album = tags.album;
    result.source = tags.source;
    result.duration = tags.duration;

    if (tags.hasCover && !coverDir.empty())
    {
        ensureDirectory(coverDir);
        std::string target = coverDir + "/" + hashText(path) + extensionForMime(tags.coverMime);
        std::ofstream out(target.c_str(), std::ios::out | std::ios::binary | std::ios::trunc);
        if (out.is_open())
        {
            out.write(tags.coverData.data(), static_cast<std::streamsize>(tags.coverData.size()));
            out.close();
            result.coverPath = target;
        }
        else
        {
            result.error = "封面写入失败: " + target;
        }
    }

    return result;
}

/* ------------------------------------------------------------------ */
/* 进程管理                                                            */
/* ------------------------------------------------------------------ */

void AudioBridge::reapLocked()
{
    if (pid_ <= 0)
        return;

    int status = 0;
    pid_t result = ::waitpid(pid_, &status, WNOHANG);
    if (result != pid_ && result != -1)
        return;

    if (!paused_)
    {
        double end = positionLocked();

        /*
         * 先「抄证据」，再动 device_。
         *
         * 下面的 aborted 分支为了「下一次别再撞同一条死掉的通路」会把
         * device_ / autoDevice_ 全部清空；而 JS 恰好是靠
         * 「中断前走的到底是不是蓝牙」来决定「停在本首」还是「切下一首」。
         * 顺序一旦反过来（先清后读），JS 轮询上来读到的永远是空串
         * —— 空串 = 系统默认 = 不是蓝牙 —— 于是蓝牙断开照样静静地跳下一首，
         * 表现就是「既没暂停、还跳歌」。这就是那个 bug 的根因。
         * 所以在这一刻就把设备名和「是不是蓝牙」固定下来，直到下一次播放才清。
         */
        endOutput_ = device_;
        endWasBluetooth_ = AudioOutput::isBluetoothDeviceName(device_);

        /*
         * 区分「正常播完」和「半路退出」。
         *
         * 以前这里无条件把位置推到结尾（原注释是「避免进度条回跳」），
         * 于是任何一次子进程异常退出都被当成「播完了」，JS 侧顺势切下一首 ——
         * 表现就是**蓝牙一断开就自动跳歌**（蓝牙断了，aplay 进程被杀）。
         *
         * 现在：真的到结尾才算播完（endReason = eos）；
         * 半路退出则停在当前位置并置为暂停态（endReason = aborted），
         * 由 JS 决定是停在本首还是继续切歌 —— 这样才谈得上「蓝牙断开自动暂停」。
         */
        bool reachedEnd = (duration_ > 0.0) && (end >= duration_ - 0.5);
        if (reachedEnd)
        {
            baseOffset_ = duration_;
            endReason_ = "eos";
        }
        else
        {
            baseOffset_ = end;
            paused_ = true;
            endReason_ = "aborted";
            /*
             * 半路中断往往意味着「当前这条输出通路刚断了」（最典型就是蓝牙断开）。
             * 此时**不能再信任缓存的设备**：断开瞬间 BlueZ/BlueALSA 可能还在报「已连接」，
             * 于是 aplay 仍被指向 bluealsa —— 而它是「打开成功却一个字节都不送」，
             * 进程一直活着，launchVerified 的启动失败回退永远不触发，
             * 表现就是「在播放、但一点声音都没有」。
             *
             * 所以这里立一个一次性标记：下一次启动**先走系统默认设备**（板载扬声器），
             * 并把缓存作废，等下下次再重新探测蓝牙。
             */
            preferDefaultOnce_ = true;
            autoDevice_.clear();
            device_.clear();
            deviceProbedAtMs_ = 0;
            // 注意：endOutput_ / endWasBluetooth_ 已在上面进入本分支前抄好，
            // 这里清 device_ 不会再把证据带走。
            lastError_ = "播放进程意外退出，已在本首当前位置暂停";
        }
    }
    pid_ = -1;
}

void AudioBridge::killChildLocked()
{
    if (pid_ <= 0)
        return;

    // 关键：命令形如 `sh -c "ffmpeg | aplay"`，只杀 sh 会留下
    // ffmpeg / aplay 两个孤儿进程继续出声（表现为「暂停后声音不停，
    // 恢复时两条音频叠加」）。所以子进程启动时用 setpgid 自成进程组，
    // 这里杀整个进程组。
    ::kill(-pid_, SIGKILL);
    ::kill(pid_, SIGKILL); // 兜底：万一 setpgid 没生效，至少杀掉 sh 本身

    int status = 0;
    ::waitpid(pid_, &status, 0);
    pid_ = -1;

    // 给 ALSA 一点时间释放设备，避免紧接着的新 aplay 报 Device busy
    ::usleep(80000);
}

void AudioBridge::launchLocked(double offset)
{
    std::string command = buildCommand(path_, offset, rate_);
    lastCommand_ = command;

    pid_t child = ::fork();
    if (child < 0)
    {
        lastError_ = "fork 失败，无法启动播放进程";
        pid_ = -1;
        return;
    }

    if (child == 0)
    {
        // 子进程：fork 之后只能调用异步信号安全的函数。
        // setpgid 让 sh 及它派生的 ffmpeg / aplay 同属一个进程组，
        // 这样父进程可以用 kill(-pid) 一次性全部终止。
        ::setpgid(0, 0);
        ::execl("/bin/sh", "sh", "-c", command.c_str(), static_cast<char *>(nullptr));
        ::_exit(127);
    }

    // 父进程也设置一次，避免「子进程还没来得及 setpgid 就被 kill」的竞态
    ::setpgid(child, child);

    pid_ = child;
    baseOffset_ = offset;
    startedAtMs_ = nowMs();
    paused_ = false;
    // 新的一次播放开始，上一次的退出原因（连同中断快照）作废
    endReason_.clear();
    endOutput_.clear();
    endWasBluetooth_ = false;
}

/**
 * 启动 + 180ms 存活确认，**不做任何回退**。
 *
 * ffmpeg / aplay 出问题时（路径不存在、atempo 不支持、输出设备不可用等）
 * 子进程会立刻退出，而「启动成功」只是 fork 成功，所以必须隔一小段时间确认。
 */
bool AudioBridge::tryLaunchLocked(double offset)
{
    launchLocked(offset);
    if (pid_ <= 0)
        return false;

    ::usleep(180000);
    int status = 0;
    if (::waitpid(pid_, &status, WNOHANG) == pid_)
        pid_ = -1; // 启动即退出
    return pid_ > 0;
}

/**
 * 启动播放进程，失败时按顺序回退。
 *
 * 之前只有「atempo 不支持 -> 退回原速」一条回退；加了蓝牙输出设备之后
 * 又多了一种启动失败（蓝牙没连着、PCM 名猜错），所以统一在这里兜：
 * 任何一条设备起不来，最后都会退回系统默认设备，保证「至少还有声音」。
 */
bool AudioBridge::launchVerified(double offset)
{
    resolveDeviceLocked();

    if (tryLaunchLocked(offset))
        return true;

    // 回退 1：atempo 不被支持 -> 退回原速
    if (rate_ != 1.0)
    {
        rate_ = 1.0;
        lastError_ = "当前 ffmpeg 不支持 atempo 变速，已退回原速";
        if (tryLaunchLocked(offset))
            return true;
    }

    // 回退 2：输出设备不可用 -> 退回系统默认设备
    if (!device_.empty())
    {
        std::string failed = device_;
        device_.clear();
        autoDevice_.clear();
        deviceProbedAtMs_ = 0; // 下次重新探测（用户可能刚连/刚断蓝牙）
        lastError_ = "输出设备 " + failed + " 用不了，已退回系统默认设备";
        if (tryLaunchLocked(offset))
            return true;
    }

    lastError_ = "播放进程启动失败（ffmpeg / aplay 不可用？）";
    return false;
}

double AudioBridge::positionLocked(){
    if (paused_)
        return baseOffset_;
    if (pid_ <= 0)
        return baseOffset_;

    long long elapsed = nowMs() - startedAtMs_;
    if (elapsed < 0)
        elapsed = 0;

    double seconds = baseOffset_ + (static_cast<double>(elapsed) / 1000.0) * rate_;
    if (duration_ > 0.0 && seconds > duration_)
        seconds = duration_;
    return seconds;
}

/* ------------------------------------------------------------------ */
/* 对外接口                                                            */
/* ------------------------------------------------------------------ */

bool AudioBridge::play(const std::string &path, double startSeconds, double rate)
{
    std::lock_guard<std::mutex> guard(mutex_);

    if (path.empty())
    {
        lastError_ = "播放路径为空";
        return false;
    }

    killChildLocked();

    path_ = path;
    rate_ = clampRate(rate);
    probeStreamInfo(path, duration_, sampleRate_);
    lastError_ = "";
    rateMode_ = "none";

    double offset = startSeconds > 0.0 ? startSeconds : 0.0;
    if (duration_ > 0.0 && offset >= duration_)
        offset = 0.0;

    return launchVerified(offset);
}

void AudioBridge::pause()
{
    std::lock_guard<std::mutex> guard(mutex_);
    if (pid_ <= 0 || paused_)
        return;

    double current = positionLocked();
    killChildLocked();
    baseOffset_ = current;
    paused_ = true;
}

void AudioBridge::resume()
{
    std::lock_guard<std::mutex> guard(mutex_);
    if (path_.empty())
        return;

    if (pid_ > 0 && !paused_)
        return;

    launchVerified(baseOffset_);
}

void AudioBridge::stop()
{
    std::lock_guard<std::mutex> guard(mutex_);
    killChildLocked();
    baseOffset_ = 0.0;
    paused_ = false;
    // 用户主动停止，不是「意外中断」
    endReason_.clear();
    endOutput_.clear();
    endWasBluetooth_ = false;
}

bool AudioBridge::seek(double seconds)
{
    std::lock_guard<std::mutex> guard(mutex_);
    if (path_.empty())
    {
        lastError_ = "尚未选择曲目";
        return false;
    }

    bool wasPaused = paused_;
    double target = seconds > 0.0 ? seconds : 0.0;
    if (duration_ > 0.0 && target > duration_)
        target = duration_;

    killChildLocked();

    if (wasPaused)
    {
        // 暂停状态下只记录目标位置，等 resume 时再启动
        baseOffset_ = target;
        paused_ = true;
        return true;
    }

    launchVerified(target);
    return pid_ > 0;
}

bool AudioBridge::setRate(double rate)
{
    std::lock_guard<std::mutex> guard(mutex_);
    double next = clampRate(rate);

    // 非原速时先确认有没有实现手段。
    // 之前只靠"启动失败再回退"来猜，结果界面显示「请求 1.5x / 实际 1x」却给不出原因。
    if (next != 1.0 && !atempoSupported() && sampleRate_ <= 0)
    {
        rate_ = 1.0;
        rateMode_ = "none";
        lastError_ = "这台设备的 ffmpeg 既没有 atempo 滤镜、也拿不到采样率，无法变速";
        return false;
    }

    if (next == rate_)
    {
        lastError_ = "";
        return true;
    }

    if (path_.empty())
    {
        rate_ = next;
        lastError_ = "";
        return true;
    }

    double current = positionLocked();
    bool wasPaused = paused_;
    killChildLocked();

    rate_ = next;
    baseOffset_ = current;
    lastError_ = "";

    if (wasPaused)
    {
        paused_ = true;
        return true;
    }

    launchVerified(current);
    return pid_ > 0;
}

double AudioBridge::position()
{
    std::lock_guard<std::mutex> guard(mutex_);
    reapLocked();
    return positionLocked();
}

double AudioBridge::duration()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return duration_;
}

bool AudioBridge::isPlaying()
{
    std::lock_guard<std::mutex> guard(mutex_);
    reapLocked();
    return pid_ > 0 && !paused_;
}

bool AudioBridge::isPaused()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return paused_;
}

std::string AudioBridge::currentPath()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return path_;
}

double AudioBridge::currentRate()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return rate_;
}

std::string AudioBridge::currentRateMode()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return rateMode_;
}

std::string AudioBridge::lastError()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return lastError_;
}

std::string AudioBridge::currentCommand()
{
    std::lock_guard<std::mutex> guard(mutex_);
    return lastCommand_;
}
