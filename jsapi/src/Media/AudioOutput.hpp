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

#include <string>

/**
 * ALSA 输出设备的选择逻辑（**纯字符串解析**，不做任何系统调用）。
 *
 * 要解决的问题：
 *   蓝牙音箱 / 耳机连上之后，固件会把板载扬声器通路关掉，声音必须走系统的蓝牙通路。
 *   而我们的播放链路是 `ffmpeg | aplay`，aplay 不带 `-D` 就只用 ALSA 的 `default`
 *   （板载 rk817），于是连上蓝牙后**连机身扬声器都不响了**。
 *   系统自带播放器能正常走蓝牙，所以这里要从系统信息里把蓝牙 PCM 找出来交给 aplay。
 *
 * 为什么单独拆成纯函数：
 *   可以用真实命令输出样本在开发机上直接单测（见 .tools_tmp/audio-output-test.cpp），
 *   不必为了测几行解析去跑 fork/exec/ALSA。
 */
namespace AudioOutput
{
    /**
     * 从 `aplay -L` 的输出里取出所有 PCM 名。
     * `aplay -L` 的格式是「顶格一行是设备名，缩进行是描述」，只取顶格行。
     */
    std::string parsePcmNames(const std::string &aplayListOutput);

    /**
     * 从 PCM 名列表里挑最像蓝牙输出的那个（bluealsa / bluetooth / bluez / a2dp）。
     * 优先精确等于 `bluealsa`，其次名字里含上述关键字。挑不到返回空串。
     */
    std::string pickBluetoothPcm(const std::string &pcmNames);

    /** 精确匹配一个 PCM 名（用于最后退而求其次地找 `pulse`）。 */
    std::string pickNamedPcm(const std::string &pcmNames, const std::string &name);

    /**
     * 从 `/proc/asound/cards` 的文本里挑出蓝牙声卡，返回 `plughw:<序号>,0`。
     * 有些固件不给 BlueALSA 的 PCM，而是单独注册一张蓝牙声卡，这里兜住那种情况。
     */
    std::string pickBluetoothCard(const std::string &cardsText);

    /**
     * 从 `dbus-send ... org.bluealsa.Manager1.GetPCMs` 的原始输出里取出设备 MAC。
     *
     * BlueALSA 的 D-Bus 回复里是对象路径，形如：
     *   object path "/org/bluealsa/hci0/dev_AA_BB_CC_DD_EE_FF/a2dpsrc/sink"
     * 这里把它解析成 `AA:BB:CC:DD:EE:FF`。优先返回路径里带 `a2dp` 的那个
     * （a2dpsrc = 本机作为发送端，正是放音乐要用的）。
     *
     * **注意：故意在 C++ 里解析，不走 `grep -o`。**
     * PulseBox 用的是 `... | grep -o 'dev_[0-9A-F_]*' | sed ...`，
     * 但本机固件的 busybox grep 不支持 `-o`（当初时长一直读成 0 就是这个原因）。
     *
     * @return 大写的 `AA:BB:CC:DD:EE:FF`；解析不出来返回空串。
     */
    std::string parseBluealsaMac(const std::string &dbusSendOutput);

    /**
     * 从 `dbus-send ... org.freedesktop.DBus.ObjectManager.GetManagedObjects`
     * 的输出里判断「当前是否真有蓝牙设备连着」。
     *
     * 这是**权威且实时**的信号：BlueZ 的 Device1 里有 `Connected` 属性。
     * 相比 BlueALSA 的 GetPCMs（断开后可能残留 PCM 对象）和 bluetoothctl（很多固件没装），
     * 这条最可靠 —— 而且本机确实有 dbus-send（蓝牙能出声就是靠它取到 MAC 的）。
     *
     * 判据：出现 `"Connected"` 之后紧跟 `boolean true`（`false` 不算）。
     */
    bool hasConnectedDevice(const std::string &managedObjectsOutput);

    /** 拼出 BlueALSA 的精确 PCM 名：`bluealsa:DEV=<MAC>,PROFILE=a2dp`。 */
    std::string bluealsaDeviceName(const std::string &mac);

    /**
     * 这个 PCM 名是不是蓝牙（BlueALSA / BlueZ）。
     * 蓝牙通路要强制 44.1k/双声道/S16_LE 裸流，普通声卡照旧走 WAV。
     */
    bool isBluetoothDeviceName(const std::string &name);

    /**
     * 根据 `bluetoothctl devices Connected` / `hcitool con` 的输出，
     * 判断当前有没有蓝牙设备连着。
     *
     * **两个工具都不存在（输出都为空）时返回 false（保守）。**
     * 本来想返回 true 表示「无法判断，先试蓝牙再回退」，但那样有风险：
     * 万一固件里 `aplay -D bluealsa` 在蓝牙没连时是**卡住**而不是快速失败，
     * 进程会一直活着，回退逻辑就永远不触发，结果是「连没连蓝牙都没声音」——
     * 把现在本来能用的扬声器路径搞成回归。
     * 所以自动模式只在**确认**有蓝牙连接时才改走蓝牙；
     * 判断不出来时保持系统默认设备，用户可以在诊断页手动钉一个设备名。
     */
    bool looksConnected(const std::string &bluetoothctlOutput,
                        const std::string &hcitoolOutput);
}
