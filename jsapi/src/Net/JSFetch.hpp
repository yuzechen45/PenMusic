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
#include <string>

#include "Fetch.hpp"
/* ASSERT 宏在这里（其它模块也是这么引的）；漏了它本文件根本编不过 */
#include "Exceptions/AssertFailed.hpp"

using namespace JQUTIL_NS;

/**
 * Fetch 的 JS 桥接对象 —— 音源插件系统的网络出口。
 *
 * 导出为私有 jsapi 模块 `custom` 的具名导出 `Fetch`：
 *
 *   import { Fetch } from 'custom'
 *   const res = await Fetch.fetch({ url, method, headers, body, timeout })
 *
 * 为什么要有它：JS 侧没有任何 HTTP 能力（系统模块只有 global/http，且 http 在部分固件上不可用），
 * 而音源插件全靠联网。底层复用仓库里已有的 `Fetch`（libcurl，支持 Header 回调、
 * 超时、跟随重定向、取消），本文件只做「参数解析 + 结果封送 + 两种调用方式」。
 *
 * 两种调用方式（**上线时优先用异步那条**）：
 *   - `fetch(options)`      同步：请求期间占用 JS 线程（大文件/慢网络会卡界面），
 *                           但实现最简单、行为最可预测 —— 作为兜底；
 *   - `fetchAsync(options)` 异步：立刻返回受理凭据，真正的结果通过 `fetch_done`
 *                           事件推回（后台线程做请求，界面不卡）。
 *   JS 适配层（adapter/http.js）优先用 fetchAsync，事件没按时回来就退回 fetch。
 *
 * 注：本文件是**新增**能力，没有改动 FileShell / AudioBridge 的任何行为。
 *
 * 下载（download / downloadAsync）是后加的：在线播放要能把带 Referer / UA 的
 * 音频先落到本地再交给现有播放引擎，这条路只能在原生做（见 download 的注释）。
 */
class JSFetch : public JQPublishObject
{
public:
    JSFetch();
    ~JSFetch();

    /**
     * 同步请求。
     * 入参：{ url, method?, headers?, body?, timeout?, followRedirects? }
     * 返回：{ status, ok, body, headers }
     */
    void fetch(JQAsyncInfo &info);

    /**
     * 异步请求：立刻返回 { accepted: true, id }，
     * 结果以 topic `fetch_done` 推回：{ id, status, ok, body, headers, error? }
     * 入参同上，另需 `id`（调用方生成，用于配对）。
     */
    void fetchAsync(JQAsyncInfo &info);

    /** get(url, headers?) -> 同 fetch 的返回（插件里最常用的快捷方式） */
    void get(JQAsyncInfo &info);

    /** post(url, body, headers?) -> 同 fetch 的返回 */
    void post(JQAsyncInfo &info);

    /**
     * 下载到文件（同步）。
     * 入参：{ url, path, headers?, timeout? }
     * 返回：{ ok, status, path, size, error? }
     *
     * 为什么必须由原生做：JS 侧拿到的是**字符串**（Bson string 按 UTF-8 处理），
     * 音频/图片这类二进制过一遍字符串会被替换字符破坏。libcurl 直接写文件才安全。
     */
    void download(JQAsyncInfo &info);

    /**
     * 下载到文件（异步）：立刻返回 { accepted: true, id }，
     * 结果以 topic `download_done` 推回（字段同 download），
     * 过程中以 `download_progress` 推 { id, received, total }。
     * 入参同上，另需 `id`（调用方生成，用于配对与取消）。
     */
    void downloadAsync(JQAsyncInfo &info);

    /** cancelDownload({ id }) -> { cancelled } —— 停掉一个还没完成的异步下载 */
    void cancelDownload(JQAsyncInfo &info);

    /**
     * pollResult({ id }) -> { ready: true, ...结果 } / { ready: false }
     *
     * 异步请求 / 下载的**第二种取结果方式**，而且是本应用推荐的那一种。
     *
     * 为什么要有它：`fetch_done` / `download_done` 走的是「后台线程 publish 到
     * JS 线程」这条通路，它依赖运行时的任务队列被正常泵动 —— 在这台设备的
     * miniapp 运行时里并不可靠（应用里所有原生调用都是同步的，连音频进度都是
     * JS 侧每 250ms 轮询出来的）。事件一旦不到，JS 只能干等超时、
     * 再退化成同步调用把 JS 线程阻塞住，表现就是「一直显示下载中」。
     *
     * 轮询不依赖任何事件机制：结果先放原生侧的取件箱，JS 每隔 200ms 同步问一次，
     * 拿到就取走（取走即删除）。事件照旧会发，两边都能用，谁先到算谁的。
     */
    void pollResult(JQAsyncInfo &info);

    /**
     * pollDownload({ id }) -> { active, received, total }
     * 下载进度也从原生同步读（理由同 pollResult：不依赖事件）。
     * active=false 表示下载已结束（结果去 pollResult 取）。
     */
    void pollDownload(JQAsyncInfo &info);

    /** getModuleInfo() -> { name, version, build, arch } */
    void getModuleInfo(JQAsyncInfo &info);

private:
    /** 解析 JS 传入的 options（对象或字符串 URL 都接受） */
    static void parseOptions(const Bson &options, std::string &url, FetchOptions &out);

    /** Response -> Bson（headers 里的多值用 \n 连接，原样交给 JS 拆） */
    static Bson toBson(const Response &response);

    /** 一次请求的公共执行体：同步/异步两条路都走它 */
    static Bson doFetch(const std::string &url, const FetchOptions &options);

    /**
     * 一次下载的公共执行体（**非静态**：异步模式下要在后台线程里发进度事件，
     * 而 publish() 是成员函数，所以必须拿着 this）。
     * @param id 非空 = 异步模式，会按进度发布 `download_progress`
     */
    Bson doDownload(const std::string &url, const std::string &path,
                    const FetchOptions &options, const std::string &id);

    /**
     * 下载进度回调（libcurl 的 XFERINFOFUNCTION）。
     * userdata 指向 `DownloadProgressUserdata`。
     */
    static void onDownloadProgress(void *userdata, curl_off_t received, curl_off_t total);

    /** 下载结束（成功或失败）时发布 `download_done` */
    void publishDownloadDone(const std::string &id, const Bson &payload);

    /** 把异步结果放进取件箱（供 pollResult 取走）；同时清掉过期项 */
    static void storeResult(const std::string &id, const Bson &payload);
};

extern JSValue createFetch(JQModuleEnv *env);
