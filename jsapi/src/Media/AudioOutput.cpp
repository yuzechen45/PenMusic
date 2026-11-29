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

#include "Media/AudioOutput.hpp"

#include <cctype>
#include <cstdlib>
#include <vector>

namespace
{
    /** 去首尾空白 */
    std::string trim(const std::string &value)
    {
        size_t begin = 0;
        size_t end = value.size();
        while (begin < end && std::isspace(static_cast<unsigned char>(value[begin])))
            begin++;
        while (end > begin && std::isspace(static_cast<unsigned char>(value[end - 1])))
            end--;
        return value.substr(begin, end - begin);
    }

    std::string toLower(const std::string &value)
    {
        std::string out = value;
        for (size_t i = 0; i < out.size(); i++)
            out[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(out[i])));
        return out;
    }

    /** 按 \n 切行，去掉行尾 \r */
    std::vector<std::string> splitLines(const std::string &text)
    {
        std::vector<std::string> lines;
        size_t pos = 0;
        while (pos <= text.size())
        {
            size_t end = text.find('\n', pos);
            if (end == std::string::npos)
                end = text.size();

            std::string line = text.substr(pos, end - pos);
            while (!line.empty() && line[line.size() - 1] == '\r')
                line.erase(line.size() - 1);
            lines.push_back(line);

            if (end >= text.size())
                break;
            pos = end + 1;
        }
        return lines;
    }

    bool contains(const std::string &haystack, const char *needle)
    {
        return haystack.find(needle) != std::string::npos;
    }

    /** `AA_BB_CC_DD_EE_FF` -> `AA:BB:CC:DD:EE:FF`；不是 6 段 2 位十六进制就返回空串。 */
    std::string macFromUnderscores(const std::string &raw)
    {
        std::string mac;
        int groups = 0;
        size_t i = 0;

        while (i <= raw.size())
        {
            size_t j = raw.find('_', i);
            if (j == std::string::npos)
                j = raw.size();

            std::string part = raw.substr(i, j - i);
            if (part.size() != 2)
                return std::string();
            for (size_t k = 0; k < part.size(); k++)
            {
                if (!std::isxdigit(static_cast<unsigned char>(part[k])))
                    return std::string();
            }
            if (groups > 0)
                mac += ":";
            mac += toLower(part);
            groups++;

            if (j >= raw.size())
                break;
            i = j + 1;
        }

        if (groups != 6)
            return std::string();

        std::string upper = mac;
        for (size_t k = 0; k < upper.size(); k++)
            upper[k] = static_cast<char>(std::toupper(static_cast<unsigned char>(upper[k])));
        return upper;
    }
}

namespace AudioOutput
{
    std::string parsePcmNames(const std::string &aplayListOutput)
    {
        std::vector<std::string> lines = splitLines(aplayListOutput);
        std::string out;

        for (size_t i = 0; i < lines.size(); i++)
        {
            const std::string &line = lines[i];
            if (line.empty())
                continue;
            // 缩进行是描述，顶格行才是 PCM 名
            if (line[0] == ' ' || line[0] == '\t')
                continue;
            // 过滤掉 aplay 自己的报错行
            if (contains(line, "ALSA lib") || contains(line, "aplay:") ||
                contains(line, "No such file") || contains(line, "not found"))
                continue;

            std::string name = trim(line);
            if (name.empty())
                continue;

            if (!out.empty())
                out += "\n";
            out += name;
        }
        return out;
    }

    std::string pickNamedPcm(const std::string &pcmNames, const std::string &name)
    {
        std::vector<std::string> names = splitLines(pcmNames);
        std::string wanted = toLower(name);

        for (size_t i = 0; i < names.size(); i++)
        {
            if (toLower(trim(names[i])) == wanted)
                return trim(names[i]);
        }
        return std::string();
    }

    std::string pickBluetoothPcm(const std::string &pcmNames)
    {
        std::vector<std::string> names = splitLines(pcmNames);

        // 按优先级排列：BlueALSA 的默认 PCM 就叫 bluealsa，最常见；
        // 其余关键字覆盖厂商自己起的名字。
        static const char *needles[] = {"bluealsa", "bluetooth", "bluez", "a2dp", "bt-sco", "bt_sco"};

        // 先找精确等于 bluealsa 的
        std::string hit = pickNamedPcm(pcmNames, "bluealsa");
        if (!hit.empty())
            return hit;

        for (size_t n = 0; n < sizeof(needles) / sizeof(needles[0]); n++)
        {
            for (size_t i = 0; i < names.size(); i++)
            {
                std::string name = trim(names[i]);
                if (name.empty())
                    continue;
                if (toLower(name).find(needles[n]) != std::string::npos)
                    return name;
            }
        }
        return std::string();
    }

    std::string pickBluetoothCard(const std::string &cardsText)
    {
        /*
         * /proc/asound/cards 形如：
         *  0 [rockchiprk817  ]: rockchip-rk817 - rockchip,rk817-codec
         *                       rockchip,rk817-codec
         *  1 [A2DP           ]: simple-card - A2DP
         *                       Bluetooth Audio
         *
         * 卡片头是「序号 [短名 ]: 驱动 - 名字」，描述在后续缩进行里。
         * 所以把每张卡的所有行攒成一块再找关键字，避免漏掉写在描述里的 Bluetooth。
         */
        std::vector<std::string> lines = splitLines(cardsText);
        static const char *keywords[] = {"a2dp", "bluetooth", "bluez", "bluealsa", "hfp", "sco"};

        int currentIndex = -1;
        std::string block;

        for (size_t i = 0; i <= lines.size(); i++)
        {
            bool atEnd = (i == lines.size());
            std::string line = atEnd ? std::string() : lines[i];

            // 判断是不是新卡片的第一行： " 0 [xxx ]: ..."
            bool isHeader = false;
            int headerIndex = -1;
            if (!atEnd)
            {
                std::string t = line;
                size_t p = 0;
                while (p < t.size() && std::isspace(static_cast<unsigned char>(t[p])))
                    p++;
                size_t digits = p;
                while (digits < t.size() && std::isdigit(static_cast<unsigned char>(t[digits])))
                    digits++;
                if (digits > p)
                {
                    size_t bracket = digits;
                    while (bracket < t.size() && std::isspace(static_cast<unsigned char>(t[bracket])))
                        bracket++;
                    if (bracket < t.size() && t[bracket] == '[')
                    {
                        isHeader = true;
                        headerIndex = std::atoi(t.substr(p, digits - p).c_str());
                    }
                }
            }

            if (isHeader || atEnd)
            {
                // 结算上一张卡
                if (currentIndex >= 0)
                {
                    std::string low = toLower(block);
                    for (size_t k = 0; k < sizeof(keywords) / sizeof(keywords[0]); k++)
                    {
                        if (low.find(keywords[k]) != std::string::npos)
                        {
                            char buffer[32];
                            std::snprintf(buffer, sizeof(buffer), "plughw:%d,0", currentIndex);
                            return std::string(buffer);
                        }
                    }
                }
                if (atEnd)
                    break;
                currentIndex = headerIndex;
                block = line + "\n";
            }
            else if (currentIndex >= 0)
            {
                block += line + "\n";
            }
        }
        return std::string();
    }

    bool looksConnected(const std::string &bluetoothctlOutput,
                        const std::string &hcitoolOutput)
    {
        // BlueZ 5：`bluetoothctl devices Connected` 每行形如 "Device AA:BB:.. name"
        if (bluetoothctlOutput.find("Device ") != std::string::npos)
            return true;

        // 老工具：`hcitool con` 有连接时会出现 ACL 行
        if (hcitoolOutput.find("ACL") != std::string::npos)
            return true;

        // 两个工具都没有 => 判断不出来。这里必须返回 false（保守）：
        // 返回 true 会让我们在蓝牙没连时也去开蓝牙 PCM，
        // 万一那条路是「卡住」而不是快速失败，就再也回退不到扬声器了。
        return false;
    }

    std::string parseBluealsaMac(const std::string &dbusSendOutput)
    {
        /*
         * dbus-send 的回复长这样（对象路径数组）：
         *   method return time=... sender=:1.5 -> destination=:1.6 serial=42 reply_serial=2
         *      array [
         *         object path "/org/bluealsa/hci0/dev_AA_BB_CC_DD_EE_FF/a2dpsrc/sink"
         *      ]
         * 注意路径里是 `dev_AA_BB_CC_DD_EE_FF`，下划线分隔。
         */
        std::string firstAny;     // 第一个能解析出来的
        std::string a2dpFallback; // 带 a2dp 但不是 a2dpsrc 的次选
        size_t pos = 0;

        while ((pos = dbusSendOutput.find("dev_", pos)) != std::string::npos)
        {
            size_t start = pos + 4;
            size_t end = start;
            while (end < dbusSendOutput.size() &&
                   (std::isxdigit(static_cast<unsigned char>(dbusSendOutput[end])) ||
                    dbusSendOutput[end] == '_'))
            {
                end++;
            }

            std::string mac = macFromUnderscores(dbusSendOutput.substr(start, end - start));
            if (!mac.empty())
            {
                /*
                 * 路径尾巴决定这条 PCM 是干嘛的：
                 *   a2dpsrc = 本机作 A2DP **发送端**（把音乐送给耳机），就是要这条；
                 *   a2dpsnk = 本机作接收端（手机把音乐推过来），不是我们要的。
                 * 注意 "a2dpsnk" 里也含 "a2dp"，所以必须先匹配更长的 "a2dpsrc"，
                 * 否则第一条就把后面的正确项顶掉了。
                 */
                std::string tail = dbusSendOutput.substr(end, 32);
                if (tail.find("a2dpsrc") != std::string::npos)
                    return mac;
                if (tail.find("a2dp") != std::string::npos && a2dpFallback.empty())
                    a2dpFallback = mac;
                if (firstAny.empty())
                    firstAny = mac;
            }

            pos = (end > pos) ? end : (pos + 4);
        }

        if (!a2dpFallback.empty())
            return a2dpFallback;
        return firstAny;
    }

    std::string bluealsaDeviceName(const std::string &mac)
    {
        std::string trimmed = trim(mac);
        if (trimmed.empty())
            return std::string();
        return "bluealsa:DEV=" + trimmed + ",PROFILE=a2dp";
    }

    bool isBluetoothDeviceName(const std::string &name)
    {
        std::string low = toLower(trim(name));
        if (low.empty())
            return false;
        return low.find("bluealsa") != std::string::npos ||
               low.find("bluez") != std::string::npos ||
               low.find("a2dp") != std::string::npos;
    }

    bool hasConnectedDevice(const std::string &managedObjectsOutput)
    {
        /*
         * dbus-send 打出来的 GetManagedObjects 是缩进很深的嵌套结构：
         *   dict entry(
         *      object path "/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF"
         *      array [
         *         dict entry(
         *            string "org.bluez.Device1"
         *            array [
         *               dict entry(
         *                  string "Connected"
         *                  variant             boolean true
         *               )
         * ...
         * 只认字面量 `"Connected"`，往后一小段里找 `boolean true`。
         * 注意适配器还有 Powered / Discovering 之类的布尔属性，但它们不叫 Connected，
         * 所以不会误判。
         */
        const std::string KEY = "\"Connected\"";
        const size_t MAX_WINDOW = 200;

        size_t pos = 0;
        while ((pos = managedObjectsOutput.find(KEY, pos)) != std::string::npos)
        {
            size_t from = pos + KEY.size();

            /*
             * 边界必须卡在**下一个属性名**（下一个 `string "`）之前。
             * 否则会把后面那条属性（比如 Paired=true）的值算进来 ——
             * 「设备断开」的样本里 Connected=false 后面紧跟 Paired=true，
             * 窗口放宽就会误判成「有连接」，这是被单测抓出来的。
             */
            size_t end = managedObjectsOutput.find("string \"", from);
            if (end == std::string::npos)
                end = managedObjectsOutput.size();
            if (end - from > MAX_WINDOW)
                end = from + MAX_WINDOW;

            if (managedObjectsOutput.substr(from, end - from).find("boolean true") != std::string::npos)
                return true;

            pos = from;
        }
        return false;
    }
}
