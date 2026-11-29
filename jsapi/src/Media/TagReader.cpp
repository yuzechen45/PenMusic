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

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "Media/TagReader.hpp"

#include <algorithm>
#include <cctype>
#include <cstring>
#include <fstream>
#include <vector>

#if defined(__has_include)
#if __has_include(<iconv.h>)
#include <iconv.h>
#define MLP_HAVE_ICONV 1
#endif
#endif

namespace
{
    // 单帧上限：封面通常几百 KB，这里给到 8MB 防止异常文件撑爆内存
    const unsigned int MAX_FRAME_SIZE = 8 * 1024 * 1024;
    const unsigned int MAX_TEXT_SIZE = 4096;

    /** UTF-16（含 BOM 或指定大端）转 UTF-8。 */
    std::string utf16ToUtf8(const unsigned char *data, std::size_t size, bool bigEndianDefault)
    {
        std::string out;
        bool bigEndian = bigEndianDefault;
        std::size_t i = 0;

        if (size >= 2)
        {
            if (data[0] == 0xFF && data[1] == 0xFE)
            {
                bigEndian = false;
                i = 2;
            }
            else if (data[0] == 0xFE && data[1] == 0xFF)
            {
                bigEndian = true;
                i = 2;
            }
        }

        while (i + 1 < size)
        {
            unsigned int unit = bigEndian
                                    ? (static_cast<unsigned int>(data[i]) << 8) | data[i + 1]
                                    : (static_cast<unsigned int>(data[i + 1]) << 8) | data[i];
            i += 2;

            unsigned int codePoint = unit;
            if (unit >= 0xD800 && unit <= 0xDBFF && i + 1 < size)
            {
                unsigned int low = bigEndian
                                       ? (static_cast<unsigned int>(data[i]) << 8) | data[i + 1]
                                       : (static_cast<unsigned int>(data[i + 1]) << 8) | data[i];
                if (low >= 0xDC00 && low <= 0xDFFF)
                {
                    i += 2;
                    codePoint = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                }
            }

            if (codePoint == 0)
                break;

            if (codePoint < 0x80)
            {
                out += static_cast<char>(codePoint);
            }
            else if (codePoint < 0x800)
            {
                out += static_cast<char>(0xC0 | (codePoint >> 6));
                out += static_cast<char>(0x80 | (codePoint & 0x3F));
            }
            else if (codePoint < 0x10000)
            {
                out += static_cast<char>(0xE0 | (codePoint >> 12));
                out += static_cast<char>(0x80 | ((codePoint >> 6) & 0x3F));
                out += static_cast<char>(0x80 | (codePoint & 0x3F));
            }
            else
            {
                out += static_cast<char>(0xF0 | (codePoint >> 18));
                out += static_cast<char>(0x80 | ((codePoint >> 12) & 0x3F));
                out += static_cast<char>(0x80 | ((codePoint >> 6) & 0x3F));
                out += static_cast<char>(0x80 | (codePoint & 0x3F));
            }
        }
        return out;
    }

    /** MP3 比特率表（kbps），索引 0 表示 free，15 表示非法。 */
    const int MP3_BITRATES_V1_L3[] = {0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0};
    const int MP3_SAMPLERATES_V1[] = {44100, 48000, 32000, 0};
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

unsigned int TagReader::readSynchSafe(const unsigned char *data)
{
    return (static_cast<unsigned int>(data[0] & 0x7F) << 21) |
           (static_cast<unsigned int>(data[1] & 0x7F) << 14) |
           (static_cast<unsigned int>(data[2] & 0x7F) << 7) |
           static_cast<unsigned int>(data[3] & 0x7F);
}

unsigned int TagReader::readBE32(const unsigned char *data)
{
    return (static_cast<unsigned int>(data[0]) << 24) |
           (static_cast<unsigned int>(data[1]) << 16) |
           (static_cast<unsigned int>(data[2]) << 8) |
           static_cast<unsigned int>(data[3]);
}

unsigned int TagReader::readLE32(const unsigned char *data)
{
    return static_cast<unsigned int>(data[0]) |
           (static_cast<unsigned int>(data[1]) << 8) |
           (static_cast<unsigned int>(data[2]) << 16) |
           (static_cast<unsigned int>(data[3]) << 24);
}

std::string TagReader::trimNull(const std::string &value)
{
    std::size_t end = value.size();
    while (end > 0 && (value[end - 1] == '\0' || value[end - 1] == ' '))
        end--;
    // 去掉开头空白
    std::size_t start = 0;
    while (start < end && (value[start] == ' ' || value[start] == '\t'))
        start++;
    return value.substr(start, end - start);
}

std::string TagReader::gbkToUtf8(const std::string &raw)
{
#ifdef MLP_HAVE_ICONV
    iconv_t cd = ::iconv_open("UTF-8", "GBK");
    if (cd == reinterpret_cast<iconv_t>(-1))
        return raw;

    std::vector<char> buffer(raw.size() * 4 + 16);
    char *input = const_cast<char *>(raw.data());
    std::size_t inputLeft = raw.size();
    char *output = buffer.data();
    std::size_t outputLeft = buffer.size();

    std::size_t result = ::iconv(cd, &input, &inputLeft, &output, &outputLeft);
    ::iconv_close(cd);

    if (result == static_cast<std::size_t>(-1) && outputLeft == buffer.size())
        return raw;

    return std::string(buffer.data(), buffer.size() - outputLeft);
#else
    return raw;
#endif
}

std::string TagReader::decodeText(const std::string &raw, unsigned char encoding)
{
    if (raw.empty())
        return "";

    const unsigned char *data = reinterpret_cast<const unsigned char *>(raw.data());
    std::size_t size = raw.size();

    if (encoding == 0)
    {
        // ISO-8859-1；但中文文件常用 GBK，含高位字节时按 GBK 试一次
        bool highBytes = false;
        for (std::size_t i = 0; i < size; i++)
        {
            if (data[i] >= 0x80)
            {
                highBytes = true;
                break;
            }
        }
        if (highBytes)
            return trimNull(gbkToUtf8(raw));
        return trimNull(raw);
    }
    if (encoding == 1)
        return trimNull(utf16ToUtf8(data, size, false)); // 带 BOM
    if (encoding == 2)
        return trimNull(utf16ToUtf8(data, size, true)); // UTF-16BE 无 BOM

    // 3 = UTF-8
    return trimNull(raw);
}

/* ------------------------------------------------------------------ */
/* ID3v2                                                               */
/* ------------------------------------------------------------------ */

bool TagReader::readId3v2(const std::string &path, AudioTags &tags)
{
    std::ifstream stream(path.c_str(), std::ios::in | std::ios::binary);
    if (!stream.is_open())
        return false;

    unsigned char header[10];
    stream.read(reinterpret_cast<char *>(header), 10);
    if (stream.gcount() != 10)
        return false;
    if (!(header[0] == 'I' && header[1] == 'D' && header[2] == '3'))
        return false;

    const unsigned char versionMajor = header[3];
    const unsigned char flags = header[5];
    unsigned int tagSize = readSynchSafe(header + 6);
    if (tagSize == 0 || tagSize > 64u * 1024u * 1024u)
        return false;

    std::streampos frameStart = 10;
    if (flags & 0x40)
    {
        // 扩展头：v2.3 是 4 字节长度，v2.4 是 syncsafe
        unsigned char ext[6];
        stream.read(reinterpret_cast<char *>(ext), versionMajor >= 4 ? 6 : 4);
        if (versionMajor >= 4)
            frameStart += 6 + readSynchSafe(ext + 0);
        else
            frameStart += 4 + readBE32(ext);
    }

    stream.seekg(frameStart, std::ios::beg);
    std::streampos tagEnd = static_cast<std::streampos>(10 + tagSize);

    bool foundSomething = false;
    const int idSize = (versionMajor <= 2) ? 3 : 4;
    const int frameHeaderSize = (versionMajor <= 2) ? 6 : 10;

    while (stream.tellg() >= 0 && stream.tellg() + frameHeaderSize < tagEnd)
    {
        unsigned char frameHeader[10];
        stream.read(reinterpret_cast<char *>(frameHeader), frameHeaderSize);
        if (stream.gcount() != frameHeaderSize)
            break;

        if (frameHeader[0] == 0)
            break; // 进入 padding

        std::string frameId(reinterpret_cast<char *>(frameHeader), idSize);

        unsigned int frameSize;
        if (versionMajor <= 2)
            frameSize = (static_cast<unsigned int>(frameHeader[3]) << 16) |
                        (static_cast<unsigned int>(frameHeader[4]) << 8) |
                        static_cast<unsigned int>(frameHeader[5]);
        else if (versionMajor >= 4)
            frameSize = readSynchSafe(frameHeader + 4);
        else
            frameSize = readBE32(frameHeader + 4);

        if (frameSize == 0 || frameSize > MAX_FRAME_SIZE)
            break;

        std::streampos nextFrame = stream.tellg() + static_cast<std::streampos>(frameSize);

        const bool wantText = (frameId == "TIT2" || frameId == "TT2" ||
                               frameId == "TPE1" || frameId == "TP1" ||
                               frameId == "TALB" || frameId == "TAL");
        const bool wantCover = (frameId == "APIC" || frameId == "PIC");

        if (wantText || wantCover)
        {
            std::vector<char> data(frameSize);
            stream.read(data.data(), frameSize);
            if (stream.gcount() == static_cast<std::streamsize>(frameSize))
            {
                foundSomething = true;
                if (wantText)
                {
                    unsigned char encoding = static_cast<unsigned char>(data[0]);
                    std::string text = decodeText(std::string(data.data() + 1, frameSize - 1), encoding);
                    if (frameId == "TIT2" || frameId == "TT2")
                        tags.title = text;
                    else if (frameId == "TPE1" || frameId == "TP1")
                        tags.artist = text;
                    else
                        tags.album = text;
                }
                else
                {
                    // APIC: 编码(1) + MIME(以 0 结尾) + 图片类型(1) + 描述(以 0 结尾) + 数据
                    std::size_t pos = 1;
                    std::string mime;
                    if (versionMajor <= 2)
                    {
                        // v2.2 的 PIC 是 3 字节图片格式，如 "JPG"
                        if (frameSize >= 5)
                        {
                            std::string fmt(data.data() + 1, 3);
                            mime = (fmt == "PNG") ? "image/png" : "image/jpeg";
                            pos = 4;
                        }
                    }
                    else
                    {
                        while (pos < frameSize && data[pos] != '\0')
                        {
                            mime += data[pos];
                            pos++;
                        }
                        pos++; // 跳过结尾 0
                    }

                    if (pos < frameSize)
                        pos++; // 图片类型字节

                    // 描述字段：编码相关，跳过到结束符
                    unsigned char encoding = static_cast<unsigned char>(data[0]);
                    if (encoding == 1 || encoding == 2)
                    {
                        while (pos + 1 < frameSize && !(data[pos] == 0 && data[pos + 1] == 0))
                            pos += 2;
                        pos += 2;
                    }
                    else
                    {
                        while (pos < frameSize && data[pos] != '\0')
                            pos++;
                        pos++;
                    }

                    if (pos < frameSize)
                    {
                        tags.hasCover = true;
                        tags.coverMime = mime.empty() ? "image/jpeg" : mime;
                        tags.coverData.assign(data.data() + pos, frameSize - pos);
                    }
                }
            }
        }

        stream.seekg(nextFrame, std::ios::beg);
    }

    if (foundSomething)
        tags.source = "id3v2";
    return foundSomething;
}

/* ------------------------------------------------------------------ */
/* ID3v1                                                               */
/* ------------------------------------------------------------------ */

bool TagReader::readId3v1(const std::string &path, AudioTags &tags)
{
    std::ifstream stream(path.c_str(), std::ios::in | std::ios::binary);
    if (!stream.is_open())
        return false;

    stream.seekg(0, std::ios::end);
    std::streamoff size = stream.tellg();
    if (size < 128)
        return false;

    stream.seekg(size - 128, std::ios::beg);
    unsigned char buffer[128];
    stream.read(reinterpret_cast<char *>(buffer), 128);
    if (stream.gcount() != 128)
        return false;
    if (!(buffer[0] == 'T' && buffer[1] == 'A' && buffer[2] == 'G'))
        return false;

    std::string title(reinterpret_cast<char *>(buffer + 3), 30);
    std::string artist(reinterpret_cast<char *>(buffer + 33), 30);
    std::string album(reinterpret_cast<char *>(buffer + 63), 30);

    if (tags.title.empty())
        tags.title = trimNull(gbkToUtf8(title));
    if (tags.artist.empty())
        tags.artist = trimNull(gbkToUtf8(artist));
    if (tags.album.empty())
        tags.album = trimNull(gbkToUtf8(album));

    if (tags.source.empty())
        tags.source = "id3v1";
    return true;
}

/* ------------------------------------------------------------------ */
/* FLAC：VORBIS_COMMENT + PICTURE                                      */
/* ------------------------------------------------------------------ */

namespace
{
    /** 从 VORBIS_COMMENT 块里取 KEY=value（键名大小写不敏感）。 */
    void parseVorbisComment(const unsigned char *data, unsigned int length, AudioTags &tags)
    {
        unsigned int pos = 0;

        if (pos + 4 > length)
            return;
        unsigned int vendorLength = data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16) | (data[pos + 3] << 24);
        pos += 4 + vendorLength;

        if (pos + 4 > length)
            return;
        unsigned int count = data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16) | (data[pos + 3] << 24);
        pos += 4;

        for (unsigned int i = 0; i < count && pos + 4 <= length; i++)
        {
            unsigned int itemLength = data[pos] | (data[pos + 1] << 8) | (data[pos + 2] << 16) | (data[pos + 3] << 24);
            pos += 4;
            if (pos + itemLength > length)
                break;

            std::string item(reinterpret_cast<const char *>(data + pos), itemLength);
            pos += itemLength;

            std::size_t eq = item.find('=');
            if (eq == std::string::npos)
                continue;

            std::string key = item.substr(0, eq);
            for (std::size_t k = 0; k < key.size(); k++)
                key[k] = static_cast<char>(::toupper(static_cast<unsigned char>(key[k])));
            std::string value = item.substr(eq + 1);

            if (key == "TITLE" && tags.title.empty())
                tags.title = value;
            else if (key == "ARTIST" && tags.artist.empty())
                tags.artist = value;
            else if (key == "ALBUM" && tags.album.empty())
                tags.album = value;
        }
    }

    /** FLAC PICTURE 块 -> 封面数据（全部大端）。 */
    void parseFlacPicture(const unsigned char *data, unsigned int length, AudioTags &tags)
    {
        unsigned int pos = 0;

        auto readBE = [&](unsigned int &out) -> bool
        {
            if (pos + 4 > length)
                return false;
            out = (static_cast<unsigned int>(data[pos]) << 24) |
                  (static_cast<unsigned int>(data[pos + 1]) << 16) |
                  (static_cast<unsigned int>(data[pos + 2]) << 8) |
                  static_cast<unsigned int>(data[pos + 3]);
            pos += 4;
            return true;
        };

        unsigned int pictureType = 0;
        if (!readBE(pictureType))
            return;

        unsigned int mimeLength = 0;
        if (!readBE(mimeLength) || pos + mimeLength > length)
            return;
        std::string mime(reinterpret_cast<const char *>(data + pos), mimeLength);
        pos += mimeLength;

        unsigned int descLength = 0;
        if (!readBE(descLength) || pos + descLength > length)
            return;
        pos += descLength;

        unsigned int skip = 0;
        for (int i = 0; i < 4; i++) // width / height / depth / colors
        {
            if (!readBE(skip))
                return;
        }

        unsigned int dataLength = 0;
        if (!readBE(dataLength) || pos + dataLength > length)
            return;

        if (dataLength == 0)
            return;

        tags.hasCover = true;
        tags.coverMime = mime.empty() ? "image/jpeg" : mime;
        tags.coverData.assign(reinterpret_cast<const char *>(data + pos), dataLength);
    }
}

bool TagReader::readFlac(const std::string &path, AudioTags &tags)
{
    std::ifstream stream(path.c_str(), std::ios::in | std::ios::binary);
    if (!stream.is_open())
        return false;

    char marker[4];
    stream.read(marker, 4);
    if (stream.gcount() != 4)
        return false;
    if (!(marker[0] == 'f' && marker[1] == 'L' && marker[2] == 'a' && marker[3] == 'C'))
        return false;

    bool last = false;
    int guard = 0;
    while (!last && guard++ < 64)
    {
        unsigned char header[4];
        stream.read(reinterpret_cast<char *>(header), 4);
        if (stream.gcount() != 4)
            break;

        last = (header[0] & 0x80) != 0;
        int type = header[0] & 0x7F;
        unsigned int length = (static_cast<unsigned int>(header[1]) << 16) |
                              (static_cast<unsigned int>(header[2]) << 8) |
                              static_cast<unsigned int>(header[3]);

        if (length == 0 || length > MAX_FRAME_SIZE)
            break;

        std::vector<unsigned char> data(length);
        stream.read(reinterpret_cast<char *>(data.data()), length);
        if (stream.gcount() != static_cast<std::streamsize>(length))
            break;

        if (type == 4)
            parseVorbisComment(data.data(), length, tags);
        else if (type == 6)
            parseFlacPicture(data.data(), length, tags);
    }

    tags.source = "flac";
    return true;
}

/* ------------------------------------------------------------------ */
/* 时长估算（CBR MP3）                                                  */
/* ------------------------------------------------------------------ */

double TagReader::estimateDuration(const std::string &path)
{
    std::ifstream stream(path.c_str(), std::ios::in | std::ios::binary);
    if (!stream.is_open())
        return 0.0;

    stream.seekg(0, std::ios::end);
    std::streamoff fileSize = stream.tellg();
    if (fileSize <= 0)
        return 0.0;

    // 跳过 ID3v2
    std::streamoff audioStart = 0;
    stream.seekg(0, std::ios::beg);
    unsigned char header[10];
    stream.read(reinterpret_cast<char *>(header), 10);
    if (stream.gcount() == 10 && header[0] == 'I' && header[1] == 'D' && header[2] == '3')
        audioStart = 10 + readSynchSafe(header + 6);

    // 找第一个帧同步 0xFF 0xE0
    stream.seekg(audioStart, std::ios::beg);
    std::vector<unsigned char> window(4096);
    stream.read(reinterpret_cast<char *>(window.data()), window.size());
    std::streamsize got = stream.gcount();

    for (std::streamsize i = 0; i + 4 < got; i++)
    {
        if (window[i] != 0xFF || (window[i + 1] & 0xE0) != 0xE0)
            continue;

        int versionBits = (window[i + 1] >> 3) & 0x03; // 3 = MPEG1
        int layerBits = (window[i + 1] >> 1) & 0x03;   // 1 = Layer III
        int bitrateIndex = (window[i + 2] >> 4) & 0x0F;
        int sampleIndex = (window[i + 2] >> 2) & 0x03;

        if (versionBits != 3 || layerBits != 1)
            continue;
        if (bitrateIndex == 0 || bitrateIndex == 15 || sampleIndex == 3)
            continue;

        int bitrate = MP3_BITRATES_V1_L3[bitrateIndex];
        int sampleRate = MP3_SAMPLERATES_V1[sampleIndex];
        if (bitrate <= 0 || sampleRate <= 0)
            continue;

        std::streamoff audioBytes = fileSize - audioStart;
        if (audioBytes <= 0)
            return 0.0;

        // CBR 估算：字节数 * 8 / 比特率
        double seconds = (static_cast<double>(audioBytes) * 8.0) / (bitrate * 1000.0);
        return seconds > 0 ? seconds : 0.0;
    }

    return 0.0;
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

AudioTags TagReader::read(const std::string &path)
{
    AudioTags tags;
    tags.source = "none";

    if (path.empty())
        return tags;

    readFlac(path, tags);
    readId3v2(path, tags);
    readId3v1(path, tags);

    if (tags.duration <= 0.0)
        tags.duration = estimateDuration(path);

    return tags;
}
