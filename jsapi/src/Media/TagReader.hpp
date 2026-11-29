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
 * 音频标签（ID3）读取。
 *
 * 解决两个问题：
 *   1. 之前标题是从文件名猜的，遇到「歌名 - 歌手.mp3」这种命名会把歌手当成标题；
 *   2. 内嵌封面（ID3v2 的 APIC 帧）没有被解析，列表里永远只有占位图。
 *
 * 支持：
 *   - ID3v2.2 / v2.3 / v2.4（TIT2 / TPE1 / TALB / APIC）
 *   - ID3v1 / ID3v1.1 兜底
 *   - 文本编码：ISO-8859-1（按 GBK 尝试）/ UTF-16(BOM) / UTF-16BE / UTF-8
 *   - MP3 时长估算（CBR，作为 ffmpeg 探测失败时的兜底）
 */
struct AudioTags
{
    std::string title;
    std::string artist;
    std::string album;

    bool hasCover = false;
    std::string coverMime;   // image/jpeg、image/png ...
    std::string coverData;   // 原始图片字节

    double duration = 0.0;   // 秒；0 表示未知
    int sampleRate = 0;      // 采样率；0 表示未知
    std::string source;      // id3v2 / id3v1 / flac / estimate / none
};

class TagReader
{
public:
    /** 读取标签；失败返回的 AudioTags 各字段为空、source 为 none。 */
    static AudioTags read(const std::string &path);

    /** 只估算时长（ffmpeg 探测失败时的兜底）。0 表示无法估算。 */
    static double estimateDuration(const std::string &path);

private:
    static bool readId3v2(const std::string &path, AudioTags &tags);
    static bool readId3v1(const std::string &path, AudioTags &tags);
    /** FLAC：VORBIS_COMMENT（标题/歌手/专辑）+ PICTURE（内嵌封面）。 */
    static bool readFlac(const std::string &path, AudioTags &tags);

    /** 把「编码字节 + 编码类型」解码成 UTF-8。 */
    static std::string decodeText(const std::string &raw, unsigned char encoding);

    /** GBK -> UTF-8（glibc 自带 iconv；不可用时原样返回）。 */
    static std::string gbkToUtf8(const std::string &raw);

    static std::string trimNull(const std::string &value);
    static unsigned int readSynchSafe(const unsigned char *data);
    static unsigned int readBE32(const unsigned char *data);
    static unsigned int readLE32(const unsigned char *data);
};
