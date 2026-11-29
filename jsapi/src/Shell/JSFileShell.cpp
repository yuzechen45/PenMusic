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

// 需要 POSIX 扩展：uname（<sys/utsname.h> 在严格 ISO 模式下可能被隐藏）
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include "Shell/JSFileShell.hpp"

#include <cstdlib>
#include <string>
#include <sys/utsname.h>
#include <vector>

#include "Exceptions/AssertFailed.hpp"

namespace
{
    const char *MODULE_VERSION = "1.0.0";
    /**
     * 构建标记 —— 每次改原生代码就把它改一下。
     *
     * 为什么需要它：`.so` 编译时**不带 -g**（构建日志里只有 "not stripped"，
     * 没有 "with debug_info"），所以**成员名、函数名不会出现在二进制里**，
     * 用 `strings` 核对"新代码有没有编进去"是无效的。
     * 这个字符串常量会实实在在进二进制，诊断页也会显示 ——
     * 装上机器后一眼就能确认跑的是哪一版 .so，免得来回怀疑"是不是没装成功"。
     */
    const char *BUILD_TAG = "2026-10-01 custom-fetch+poll";
    const int DEFAULT_RECURSIVE_DEPTH = 4;

    /** FileEntry -> Bson（与 JS 端 platform.js 的归一化字段对齐）。 */
    Bson::object entryToBson(const FileEntry &entry)
    {
        return Bson::object{
            {"name", entry.name},
            {"path", entry.path},
            {"dir", entry.isDirectory},
            {"size", static_cast<double>(entry.size)},
            {"mtime", static_cast<double>(entry.mtime)}};
    }

    Bson::array entriesToBson(const std::vector<FileEntry> &entries)
    {
        Bson::array result;
        for (std::size_t i = 0; i < entries.size(); i++)
            result.push_back(entryToBson(entries[i]));
        return result;
    }

    /** 取第 index 个字符串参数，缺省时返回 fallback。 */
    std::string optionalString(const JQAsyncInfo &info, int index, const std::string &fallback)
    {
        if (info.Length() <= index)
            return fallback;
        if (!info[index].is_string())
            return fallback;
        return info[index].string_value();
    }
}

JSFileShell::JSFileShell() : ShellObject(std::make_unique<FileShell>()) {}
JSFileShell::~JSFileShell() {}

void JSFileShell::listDirectory(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());
        std::string path = info[0].string_value();

        info.post(entriesToBson(ShellObject->listDirectory(path)));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::listFilesRecursive(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());
        std::string path = info[0].string_value();

        int depth = DEFAULT_RECURSIVE_DEPTH;
        std::string depthText = optionalString(info, 1, "");
        if (!depthText.empty())
        {
            int parsed = std::atoi(depthText.c_str());
            if (parsed > 0 && parsed <= 12)
                depth = parsed;
        }

        info.post(entriesToBson(ShellObject->listFilesRecursive(path, depth)));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::readFile(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());
        std::string path = info[0].string_value();

        info.post(ShellObject->readFile(path));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::writeFile(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 2);
        ASSERT(info[0].is_string());
        ASSERT(info[1].is_string());
        std::string path = info[0].string_value();
        std::string content = info[1].string_value();

        info.post(ShellObject->writeFile(path, content));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::fileExists(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());

        info.post(ShellObject->fileExists(info[0].string_value()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::isDirectory(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());

        info.post(ShellObject->isDirectory(info[0].string_value()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::makeDirs(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());

        info.post(ShellObject->makeDirs(info[0].string_value()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::removeFile(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());

        info.post(ShellObject->removeFile(info[0].string_value()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::exec(JQAsyncInfo &info)
{
    try
    {
        ASSERT(ShellObject != nullptr);
        ASSERT(info.Length() >= 1);
        ASSERT(info[0].is_string());

        info.post(ShellObject->exec(info[0].string_value()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFileShell::getModuleInfo(JQAsyncInfo &info)
{
    try
    {
        std::string arch = "unknown";
        struct utsname infoBuffer;
        if (::uname(&infoBuffer) == 0)
            arch = std::string(infoBuffer.machine);

        info.post(Bson::object{
            {"name", std::string("FileShell")},
            {"version", std::string(MODULE_VERSION)},
            {"build", std::string(BUILD_TAG)},
            {"arch", arch}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

JSValue createFileShell(JQModuleEnv *env)
{
    JQFunctionTemplateRef tpl = JQFunctionTemplate::New(env, "FileShell");
    tpl->InstanceTemplate()->setObjectCreator([]()
                                              { return new JSFileShell(); });

    tpl->SetProtoMethodPromise("listDirectory", &JSFileShell::listDirectory);
    tpl->SetProtoMethodPromise("listFilesRecursive", &JSFileShell::listFilesRecursive);
    tpl->SetProtoMethodPromise("readFile", &JSFileShell::readFile);
    tpl->SetProtoMethodPromise("writeFile", &JSFileShell::writeFile);
    tpl->SetProtoMethodPromise("fileExists", &JSFileShell::fileExists);
    tpl->SetProtoMethodPromise("isDirectory", &JSFileShell::isDirectory);
    tpl->SetProtoMethodPromise("makeDirs", &JSFileShell::makeDirs);
    tpl->SetProtoMethodPromise("removeFile", &JSFileShell::removeFile);
    tpl->SetProtoMethodPromise("exec", &JSFileShell::exec);
    tpl->SetProtoMethodPromise("getModuleInfo", &JSFileShell::getModuleInfo);

    JSFileShell::InitTpl(tpl);
    return tpl->CallConstructor();
}
