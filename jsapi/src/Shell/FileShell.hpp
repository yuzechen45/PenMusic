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

#include <cstdint>
#include <string>
#include <vector>

/**
 * 一个目录项。
 */
struct FileEntry
{
    std::string name;  // 文件名（不含路径）
    std::string path;  // 完整路径
    bool isDirectory;  // 是否目录
    uint64_t size;     // 字节数，目录为 0
    int64_t mtime;     // 修改时间（毫秒）
};

/**
 * 基于 POSIX 的文件操作实现（纯 C++，不依赖 JS 环境）。
 *
 * 之所以需要它：部分词典笔固件（如 X3s）既没有系统模块 `fs`，
 * 也没有可用的 shell，纯 JS 拿不到本地文件列表。
 * 本模块随 .amr 以私有 jsapi（libjsapi_*.so）的形式发布，
 * 由 miniapp 在安装时解压并 dlopen。
 */
class FileShell
{
public:
    FileShell() = default;
    ~FileShell() = default;

    /** 列出目录下的直接子项（不含 . 与 ..），按「目录优先 + 名称」排序。 */
    std::vector<FileEntry> listDirectory(const std::string &path);

    /** 递归列出目录下的文件（不含目录本身），maxDepth 为向下层数。 */
    std::vector<FileEntry> listFilesRecursive(const std::string &path, int maxDepth);

    /** 读取文本文件；失败抛异常。 */
    std::string readFile(const std::string &path);

    /** 写入文本文件（自动创建父目录）；失败抛异常。 */
    bool writeFile(const std::string &path, const std::string &content);

    /** 路径是否存在。 */
    bool fileExists(const std::string &path);

    /** 路径是否为目录。 */
    bool isDirectory(const std::string &path);

    /** 递归创建目录。 */
    bool makeDirs(const std::string &path);

    /** 删除文件。 */
    bool removeFile(const std::string &path);

    /** 执行 shell 命令并返回标准输出（诊断用逃生口）。 */
    std::string exec(const std::string &command);

    /** 拼接路径，避免出现重复斜杠。 */
    static std::string joinPath(const std::string &dir, const std::string &name);

    /** 取父目录；已是根时返回 "/"。 */
    static std::string parentPath(const std::string &path);

private:
    /** 读取单个目录项的信息（用 stat 兜底 d_type 为 DT_UNKNOWN 的情况）。 */
    static bool statEntry(const std::string &fullPath, bool &isDirectory, uint64_t &size, int64_t &mtime);
};
