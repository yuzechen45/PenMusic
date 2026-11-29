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

#include "Shell/FileShell.hpp"

using namespace JQUTIL_NS;

/**
 * FileShell 的 JS 桥接对象。
 *
 * 导出为私有 jsapi 模块 `custom` 的具名导出 `FileShell`（已构造好的实例）：
 *
 *   import { FileShell } from 'custom'
 *   const list = await FileShell.listDirectory('/userdisk/Music')
 *
 * 所有方法都是 Promise 形式（SetProtoMethodPromise）。
 * 入参一律使用字符串，规避不同固件里 Bson 数值类型的差异。
 */
class JSFileShell : public JQPublishObject
{
private:
    std::unique_ptr<FileShell> ShellObject;

public:
    JSFileShell();
    ~JSFileShell();

    /** listDirectory(path) -> [{ name, path, dir, size, mtime }] */
    void listDirectory(JQAsyncInfo &info);

    /** listFilesRecursive(path, depthText?) -> [FileEntry]（只含文件） */
    void listFilesRecursive(JQAsyncInfo &info);

    /** readFile(path) -> String */
    void readFile(JQAsyncInfo &info);

    /** writeFile(path, content) -> Boolean */
    void writeFile(JQAsyncInfo &info);

    /** fileExists(path) -> Boolean */
    void fileExists(JQAsyncInfo &info);

    /** isDirectory(path) -> Boolean */
    void isDirectory(JQAsyncInfo &info);

    /** makeDirs(path) -> Boolean */
    void makeDirs(JQAsyncInfo &info);

    /** removeFile(path) -> Boolean */
    void removeFile(JQAsyncInfo &info);

    /** exec(command) -> String（诊断用逃生口） */
    void exec(JQAsyncInfo &info);

    /** getModuleInfo() -> { name, version, arch } */
    void getModuleInfo(JQAsyncInfo &info);
};

extern JSValue createFileShell(JQModuleEnv *env);
