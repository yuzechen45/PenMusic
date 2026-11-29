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

// 需要 POSIX 扩展：struct dirent 的 d_type、popen/pclose、rmdir
// （CMake 默认用 gnu++17 本已隐含，这里显式声明以保证任何编译方式都可用）
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "Shell/FileShell.hpp"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <dirent.h>
#include <fstream>
#include <sstream>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "Exceptions/AssertFailed.hpp"

namespace
{
    const int MAX_RECURSIVE_ENTRIES = 5000;
}

std::string FileShell::joinPath(const std::string &dir, const std::string &name)
{
    if (dir.empty())
        return "/" + name;
    if (dir.back() == '/')
        return dir + name;
    return dir + "/" + name;
}

std::string FileShell::parentPath(const std::string &path)
{
    if (path.empty())
        return "/";
    std::string trimmed = path;
    while (trimmed.size() > 1 && trimmed.back() == '/')
        trimmed.pop_back();
    std::size_t pos = trimmed.find_last_of('/');
    if (pos == std::string::npos)
        return "";
    if (pos == 0)
        return "/";
    return trimmed.substr(0, pos);
}

bool FileShell::statEntry(const std::string &fullPath, bool &isDirectory, uint64_t &size, int64_t &mtime)
{
    struct stat st;
    if (::stat(fullPath.c_str(), &st) != 0)
        return false;
    isDirectory = S_ISDIR(st.st_mode);
    size = isDirectory ? 0 : static_cast<uint64_t>(st.st_size);
    mtime = static_cast<int64_t>(st.st_mtime) * 1000;
    return true;
}

std::vector<FileEntry> FileShell::listDirectory(const std::string &path)
{
    std::vector<FileEntry> entries;

    DIR *dir = ::opendir(path.c_str());
    if (dir == nullptr)
        return entries;

    struct dirent *item = nullptr;
    while ((item = ::readdir(dir)) != nullptr)
    {
        std::string name = item->d_name;
        if (name == "." || name == "..")
            continue;

        FileEntry entry;
        entry.name = name;
        entry.path = joinPath(path, name);
        entry.isDirectory = (item->d_type == DT_DIR);
        entry.size = 0;
        entry.mtime = 0;

        if (item->d_type == DT_UNKNOWN)
        {
            // 某些文件系统不返回 d_type，用 stat 兜底
            bool isDir = false;
            uint64_t size = 0;
            int64_t mtime = 0;
            if (statEntry(entry.path, isDir, size, mtime))
            {
                entry.isDirectory = isDir;
                entry.size = size;
                entry.mtime = mtime;
            }
        }
        else if (!entry.isDirectory)
        {
            bool isDir = false;
            uint64_t size = 0;
            int64_t mtime = 0;
            if (statEntry(entry.path, isDir, size, mtime))
            {
                entry.isDirectory = isDir;
                entry.size = size;
                entry.mtime = mtime;
            }
        }

        entries.push_back(entry);
    }
    ::closedir(dir);

    std::sort(entries.begin(), entries.end(), [](const FileEntry &a, const FileEntry &b)
              {
                  if (a.isDirectory != b.isDirectory)
                      return a.isDirectory;
                  return a.name < b.name;
              });

    return entries;
}

std::vector<FileEntry> FileShell::listFilesRecursive(const std::string &path, int maxDepth)
{
    std::vector<FileEntry> files;
    if (maxDepth < 0)
        return files;

    std::vector<FileEntry> entries = listDirectory(path);
    for (std::size_t i = 0; i < entries.size(); i++)
    {
        if (files.size() >= static_cast<std::size_t>(MAX_RECURSIVE_ENTRIES))
            break;

        const FileEntry &entry = entries[i];
        if (entry.isDirectory)
        {
            if (maxDepth > 0)
            {
                std::vector<FileEntry> nested = listFilesRecursive(entry.path, maxDepth - 1);
                for (std::size_t j = 0; j < nested.size(); j++)
                {
                    if (files.size() >= static_cast<std::size_t>(MAX_RECURSIVE_ENTRIES))
                        break;
                    files.push_back(nested[j]);
                }
            }
        }
        else
        {
            files.push_back(entry);
        }
    }
    return files;
}

std::string FileShell::readFile(const std::string &path)
{
    std::ifstream stream(path.c_str(), std::ios::in | std::ios::binary);
    if (!stream.is_open())
        THROW_ASSERT_FAILED("无法打开文件: " + path);

    std::ostringstream buffer;
    buffer << stream.rdbuf();
    stream.close();
    return buffer.str();
}

bool FileShell::writeFile(const std::string &path, const std::string &content)
{
    std::string parent = parentPath(path);
    if (!parent.empty() && parent != "/")
        makeDirs(parent);

    std::ofstream stream(path.c_str(), std::ios::out | std::ios::binary | std::ios::trunc);
    if (!stream.is_open())
        THROW_ASSERT_FAILED("无法写入文件: " + path);

    stream << content;
    stream.close();
    return true;
}

bool FileShell::fileExists(const std::string &path)
{
    struct stat st;
    return ::stat(path.c_str(), &st) == 0;
}

bool FileShell::isDirectory(const std::string &path)
{
    struct stat st;
    if (::stat(path.c_str(), &st) != 0)
        return false;
    return S_ISDIR(st.st_mode);
}

bool FileShell::makeDirs(const std::string &path)
{
    if (path.empty() || path == "/")
        return true;
    if (isDirectory(path))
        return true;

    std::string parent = parentPath(path);
    if (!parent.empty() && parent != path)
        makeDirs(parent);

    if (::mkdir(path.c_str(), 0755) == 0)
        return true;
    // 并发或已存在时不算失败
    return isDirectory(path);
}

bool FileShell::removeFile(const std::string &path)
{
    if (isDirectory(path))
        return ::rmdir(path.c_str()) == 0;
    return ::remove(path.c_str()) == 0;
}

std::string FileShell::exec(const std::string &command)
{
    FILE *pipe = ::popen(command.c_str(), "r");
    if (pipe == nullptr)
        THROW_ASSERT_FAILED("无法执行命令: " + command);

    std::string output;
    char buffer[4096];
    std::size_t readBytes = 0;
    while ((readBytes = ::fread(buffer, 1, sizeof(buffer), pipe)) > 0)
        output.append(buffer, readBytes);

    ::pclose(pipe);
    return output;
}
