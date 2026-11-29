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

#include "JSFetch.hpp"

#include <sys/utsname.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <thread>
#include <mutex>
#include <map>
#include <cstdio>
#include <cerrno>
#include <ctime>

namespace
{
    const char *MODULE_VERSION = "1.2.0";
    /** 构建标记：与 FileShell 一样，用来确认机器上跑的确实是新编的 .so */
    const char *BUILD_TAG = "2026-10-01 custom-fetch+poll";
    /** 默认超时（秒）。插件搜索大多 2~5 秒内返回，10 秒留足余量又不会把界面拖太久 */
    const int DEFAULT_TIMEOUT = 10;
    const int MAX_TIMEOUT = 120;

    /* ---------------- 下载 ---------------- */

    /** 进度事件的最小间隔（毫秒）：太密会把 JS 线程刷爆，太疏进度条像卡住 */
    const long long PROGRESS_INTERVAL_MS = 300;

    /**
     * 正在进行的异步下载：id -> 状态（取消标志 + 已收字节 + 总字节）。
     *
     * 进度为什么要放在这里：`download_progress` 事件同样依赖后台线程 publish
     * 到 JS 线程那条通路。JS 侧改成「轮询 pollDownload」之后，
     * 进度条就不再看事件的脸色 —— 取消也走同一个表。
     */
    struct DownloadState
    {
        std::shared_ptr<std::atomic<bool>> cancelled;
        std::shared_ptr<std::atomic<long long>> received;
        std::shared_ptr<std::atomic<long long>> total;
    };

    std::mutex g_downloadMutex;
    std::map<std::string, DownloadState> g_downloads;

    DownloadState registerDownload(const std::string &id)
    {
        DownloadState state;
        state.cancelled.reset(new std::atomic<bool>(false));
        state.received.reset(new std::atomic<long long>(0));
        state.total.reset(new std::atomic<long long>(-1));
        if (id.empty())
            return state;
        std::lock_guard<std::mutex> guard(g_downloadMutex);
        g_downloads[id] = state;
        return state;
    }

    void unregisterDownload(const std::string &id)
    {
        if (id.empty())
            return;
        std::lock_guard<std::mutex> guard(g_downloadMutex);
        g_downloads.erase(id);
    }

    bool cancelFlagFor(const std::string &id)
    {
        std::lock_guard<std::mutex> guard(g_downloadMutex);
        std::map<std::string, DownloadState>::iterator it = g_downloads.find(id);
        if (it == g_downloads.end())
            return false;
        if (it->second.cancelled)
            it->second.cancelled->store(true);
        return true;
    }

    long long nowMs()
    {
        struct timespec ts;
        if (::clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
            return 0;
        return static_cast<long long>(ts.tv_sec) * 1000LL + ts.tv_nsec / 1000000LL;
    }

    /** 递归建目录（等价于 mkdir -p） */
    bool makeDirs(const std::string &path)
    {
        if (path.empty())
            return false;

        std::string current;
        for (std::size_t i = 0; i < path.size(); ++i)
        {
            current += path[i];
            if (path[i] != '/' || current.size() <= 1)
                continue;
            if (::mkdir(current.c_str(), 0755) != 0 && errno != EEXIST)
            {
                /* 目录已存在之外的错误：让后续的 fopen 去报（可能只是权限，文件可能仍能写） */
            }
        }
        struct stat st;
        if (::stat(path.c_str(), &st) == 0 && S_ISDIR(st.st_mode))
            return true;
        return ::mkdir(path.c_str(), 0755) == 0 || errno == EEXIST;
    }

    std::string dirOf(const std::string &path)
    {
        std::size_t at = path.find_last_of('/');
        if (at == std::string::npos)
            return std::string();
        if (at == 0)
            return "/";
        return path.substr(0, at);
    }

    /** 下载的写文件接收端 + 进度状态 */
    struct DownloadSink
    {
        FILE *file = nullptr;
        curl_off_t received = 0;
        curl_off_t total = -1;
        long long lastProgressMs = 0;
        bool publishProgress = false;
        std::shared_ptr<std::atomic<bool>> cancelled;
        /** 给 pollDownload 读的那份进度（可能与上面不同步，够用） */
        std::shared_ptr<std::atomic<long long>> sharedReceived;
        std::shared_ptr<std::atomic<long long>> sharedTotal;
    };

    size_t downloadWriteCallback(void *contents, size_t size, size_t nmemb, void *userdata)
    {
        DownloadSink *sink = static_cast<DownloadSink *>(userdata);
        if (!sink || !sink->file)
            return 0;
        size_t bytes = size * nmemb;
        size_t written = ::fwrite(contents, 1, bytes, sink->file);
        sink->received += static_cast<curl_off_t>(written);
        if (sink->sharedReceived)
            sink->sharedReceived->store(static_cast<long long>(sink->received));
        return written;
    }

    struct ProgressContext
    {
        DownloadSink *sink = nullptr;
        /** 进度回调（发布事件用；同步模式下为空） */
        void (*onProgress)(void *userdata, curl_off_t received, curl_off_t total) = nullptr;
        void *userdata = nullptr;
    };

    /**
     * 进度回调的上下文：发布事件要调用 JSFetch::publish，所以必须带上对象指针。
     * 这份结构在 doDownload 里是**局部变量**，生命周期覆盖 curl_easy_perform。
     */
    struct DownloadProgressUserdata
    {
        JSFetch *self = nullptr;
        std::string id;
    };

    /* ---------------- 异步结果的取件箱 ---------------- */

    /**
     * id -> 结果。JS 侧用 pollResult 同步取走（取走即删除）。
     *
     * 这是本应用推荐的异步取结果方式：不依赖「后台线程往 JS 线程 publish」
     * 那条通路（在这台设备的 miniapp 运行时里不可靠），只依赖一次普通的同步原生调用。
     */
    struct StoredResult
    {
        Bson payload;
        long long at = 0;
    };

    std::mutex g_resultMutex;
    std::map<std::string, StoredResult> g_results;

    /** 过期时间：JS 万一没来取（页面被关掉），别把结果永远存着 */
    const long long RESULT_TTL_MS = 5 * 60 * 1000;
    /** 上限：防止 id 泄漏导致内存一直涨 */
    const std::size_t MAX_STORED_RESULTS = 32;

    void storeResultLocked(const std::string &id, const Bson &payload)
    {
        if (id.empty())
            return;

        long long now = nowMs();
        for (std::map<std::string, StoredResult>::iterator it = g_results.begin(); it != g_results.end();)
        {
            if (now - it->second.at > RESULT_TTL_MS)
                it = g_results.erase(it);
            else
                ++it;
        }

        while (g_results.size() >= MAX_STORED_RESULTS && !g_results.empty())
        {
            std::map<std::string, StoredResult>::iterator oldest = g_results.begin();
            for (std::map<std::string, StoredResult>::iterator it = g_results.begin(); it != g_results.end(); ++it)
            {
                if (it->second.at < oldest->second.at)
                    oldest = it;
            }
            g_results.erase(oldest);
        }

        StoredResult stored;
        stored.payload = payload;
        stored.at = now;
        g_results[id] = stored;
    }

    int downloadProgressCallback(void *clientp, curl_off_t dltotal, curl_off_t dlnow, curl_off_t, curl_off_t)
    {
        ProgressContext *context = static_cast<ProgressContext *>(clientp);
        if (!context || !context->sink)
            return 0;
        DownloadSink *sink = context->sink;

        if (sink->cancelled && sink->cancelled->load())
            return 1; // 非 0 = 中止传输

        if (dltotal > 0)
            sink->total = dltotal;
        if (sink->sharedTotal && dltotal > 0)
            sink->sharedTotal->store(static_cast<long long>(dltotal));
        if (sink->sharedReceived)
            sink->sharedReceived->store(static_cast<long long>(sink->received));

        if (!sink->publishProgress || !context->onProgress)
            return 0;

        long long now = nowMs();
        if (sink->lastProgressMs != 0 && now - sink->lastProgressMs < PROGRESS_INTERVAL_MS)
            return 0;
        sink->lastProgressMs = now;
        context->onProgress(context->userdata, sink->received, sink->total);
        return 0;
    }

    /** 头名大小写不敏感地找 User-Agent */
    bool findHeader(const std::unordered_map<std::string, std::string> &headers,
                    const std::string &name, std::string &value)
    {
        for (std::unordered_map<std::string, std::string>::const_iterator it = headers.begin();
             it != headers.end(); ++it)
        {
            if (it->first.size() != name.size())
                continue;
            bool same = true;
            for (std::size_t i = 0; i < name.size(); ++i)
            {
                char a = it->first[i];
                char b = name[i];
                if (a >= 'A' && a <= 'Z')
                    a = static_cast<char>(a - 'A' + 'a');
                if (b >= 'A' && b <= 'Z')
                    b = static_cast<char>(b - 'A' + 'a');
                if (a != b)
                {
                    same = false;
                    break;
                }
            }
            if (same)
            {
                value = it->second;
                return true;
            }
        }
        return false;
    }
}

JSFetch::JSFetch() {}
JSFetch::~JSFetch() {}

void JSFetch::parseOptions(const Bson &options, std::string &url, FetchOptions &out)
{
    url.clear();

    /* 允许直接传字符串 URL，省得调用方为了一个字段包一层对象 */
    if (options.is_string())
    {
        url = options.string_value();
        return;
    }
    if (!options.is_object())
        return;

    const Bson &urlValue = options["url"];
    if (urlValue.is_string())
        url = urlValue.string_value();

    const Bson &methodValue = options["method"];
    if (methodValue.is_string() && !methodValue.string_value().empty())
        out.method = methodValue.string_value();

    const Bson &bodyValue = options["body"];
    if (bodyValue.is_string())
        out.body = bodyValue.string_value();

    const Bson &headersValue = options["headers"];
    if (headersValue.is_object())
    {
        const Bson::object &items = headersValue.object_items();
        for (Bson::object::const_iterator it = items.begin(); it != items.end(); ++it)
        {
            if (it->second.is_string())
                out.headers[it->first] = it->second.string_value();
        }
    }

    const Bson &timeoutValue = options["timeout"];
    if (timeoutValue.is_number())
    {
        int seconds = timeoutValue.int_value();
        if (seconds > 0)
            out.timeout = seconds > MAX_TIMEOUT ? MAX_TIMEOUT : static_cast<size_t>(seconds);
    }

    const Bson &redirectValue = options["followRedirects"];
    if (redirectValue.is_bool())
        out.followRedirects = redirectValue.bool_value();
}

Bson JSFetch::toBson(const Response &response)
{
    Bson::object headerItems;
    for (std::unordered_map<std::string, std::string>::const_iterator it = response.headers.begin();
         it != response.headers.end(); ++it)
    {
        /* 多值（如 Set-Cookie）在 C++ 侧已用 \n 连接，这里原样交给 JS 按行拆 */
        headerItems[it->first] = it->second;
    }

    return Bson::object{
        {"status", response.status},
        {"ok", response.ok},
        {"body", response.body},
        {"headers", Bson(headerItems)}};
}

Bson JSFetch::doFetch(const std::string &url, const FetchOptions &options)
{
    Response response = Fetch::fetch(url, options);
    return toBson(response);
}

/* ------------------------------------------------------------------ */
/* 下载到文件                                                          */
/* ------------------------------------------------------------------ */

Bson JSFetch::doDownload(const std::string &url, const std::string &path,
                         const FetchOptions &options, const std::string &id)
{
    if (path.empty())
        return Bson::object{{"ok", false}, {"status", 0}, {"path", std::string()},
                            {"size", 0}, {"error", std::string("下载路径为空")}};

    std::string dir = dirOf(path);
    if (!dir.empty())
        makeDirs(dir);

    FILE *file = ::fopen(path.c_str(), "wb");
    if (file == nullptr)
        return Bson::object{{"ok", false}, {"status", 0}, {"path", path},
                            {"size", 0}, {"error", std::string("无法写入文件：") + path}};

    DownloadSink sink;
    sink.file = file;
    sink.publishProgress = !id.empty();
    DownloadState state = registerDownload(id);
    sink.cancelled = state.cancelled;
    sink.sharedReceived = state.received;
    sink.sharedTotal = state.total;

    ProgressContext progress;
    progress.sink = &sink;
    DownloadProgressUserdata userdata;
    userdata.self = this;
    userdata.id = id;
    if (!id.empty())
    {
        progress.onProgress = &JSFetch::onDownloadProgress;
        progress.userdata = &userdata;
    }

    std::string userAgent;
    bool hasUserAgent = findHeader(options.headers, "User-Agent", userAgent);

    CURL *curl = curl_easy_init();
    if (!curl)
    {
        ::fclose(file);
        std::remove(path.c_str());
        unregisterDownload(id);
        return Bson::object{{"ok", false}, {"status", 0}, {"path", path},
                            {"size", 0}, {"error", std::string("curl 初始化失败")}};
    }

    long responseCode = 0;
    std::string failure;

    struct curl_slist *headers = nullptr;
    for (std::unordered_map<std::string, std::string>::const_iterator it = options.headers.begin();
         it != options.headers.end(); ++it)
    {
        /* User-Agent 单独用 CURLOPT_USERAGENT 下发，避免重复 */
        if (hasUserAgent && it->first.size() == 10)
        {
            std::string lowered;
            for (std::size_t i = 0; i < it->first.size(); ++i)
            {
                char c = it->first[i];
                lowered += (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
            }
            if (lowered == "user-agent")
                continue;
        }
        headers = curl_slist_append(headers, (it->first + ": " + it->second).c_str());
    }

    CURLcode code = CURLE_OK;
    do
    {
        if ((code = curl_easy_setopt(curl, CURLOPT_URL, url.c_str())) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, options.followRedirects ? 1L : 0L)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 0L)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 0L)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, downloadWriteCallback)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_WRITEDATA, &sink)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, downloadProgressCallback)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_XFERINFODATA, &progress)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L)) != CURLE_OK)
            break;

        /* 连接超时给短一点：地址不通时别让用户等满整个超时 */
        if ((code = curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 10L)) != CURLE_OK)
            break;
        if (options.timeout > 0 &&
            (code = curl_easy_setopt(curl, CURLOPT_TIMEOUT, static_cast<long>(options.timeout))) != CURLE_OK)
            break;

        /*
         * 低速保护：网络断了但连接没断时，curl 会一直挂着不走；
         * 30 秒内平均速度低于 1KB/s 就当作失败。
         */
        if ((code = curl_easy_setopt(curl, CURLOPT_LOW_SPEED_LIMIT, 1024L)) != CURLE_OK)
            break;
        if ((code = curl_easy_setopt(curl, CURLOPT_LOW_SPEED_TIME, 30L)) != CURLE_OK)
            break;

        if (hasUserAgent && !userAgent.empty() &&
            (code = curl_easy_setopt(curl, CURLOPT_USERAGENT, userAgent.c_str())) != CURLE_OK)
            break;

        if (headers && (code = curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers)) != CURLE_OK)
            break;

        code = curl_easy_perform(curl);
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &responseCode);
    } while (false);

    if (headers)
        curl_slist_free_all(headers);
    curl_easy_cleanup(curl);

    ::fclose(file);

    bool cancelled = sink.cancelled && sink.cancelled->load();
    unregisterDownload(id);

    if (code != CURLE_OK)
    {
        /* 取消 / 中断：把半截文件删掉，免得上层拿到一个能"播"的坏文件 */
        std::remove(path.c_str());
        if (cancelled)
            failure = "下载已取消";
        else if (code == CURLE_OPERATION_TIMEDOUT)
            failure = "下载超时";
        else if (code == CURLE_ABORTED_BY_CALLBACK)
            failure = "下载被中止";
        else
            failure = std::string("下载失败：") + curl_easy_strerror(code);
        return Bson::object{{"ok", false}, {"status", static_cast<int>(responseCode)}, {"path", path},
                            {"size", static_cast<double>(sink.received)}, {"error", failure}};
    }

    struct stat st;
    long long size = 0;
    if (::stat(path.c_str(), &st) == 0)
        size = static_cast<long long>(st.st_size);

    if (responseCode < 200 || responseCode >= 300)
    {
        std::remove(path.c_str());
        return Bson::object{{"ok", false}, {"status", static_cast<int>(responseCode)}, {"path", path},
                            {"size", 0}, {"error", std::string("HTTP ") + std::to_string(responseCode)}};
    }

    if (size <= 0)
    {
        std::remove(path.c_str());
        return Bson::object{{"ok", false}, {"status", static_cast<int>(responseCode)}, {"path", path},
                            {"size", 0}, {"error", std::string("下载到空文件")}};
    }

    return Bson::object{{"ok", true}, {"status", static_cast<int>(responseCode)}, {"path", path},
                        {"size", static_cast<double>(size)}, {"error", std::string()}};
}

void JSFetch::onDownloadProgress(void *userdata, curl_off_t received, curl_off_t total)
{
    DownloadProgressUserdata *payload = static_cast<DownloadProgressUserdata *>(userdata);
    if (!payload || !payload->self)
        return;

    /* 这个回调可能跑在后台线程里，必须用 ASYNC 发布 */
    payload->self->publish("download_progress",
                           Bson::object{{"id", payload->id},
                                        {"received", static_cast<double>(received)},
                                        {"total", static_cast<double>(total)}},
                           JQ_PUBLISH_TYPE_ASYNC);
}

void JSFetch::publishDownloadDone(const std::string &id, const Bson &payload)
{
    Bson::object items = payload.object_items();
    items["id"] = Bson(id);
    Bson full(items);
    /* 事件 + 取件箱，两条路都放（理由见 pollResult 的注释） */
    storeResult(id, full);
    publish("download_done", full, JQ_PUBLISH_TYPE_ASYNC);
}

void JSFetch::storeResult(const std::string &id, const Bson &payload)
{
    std::lock_guard<std::mutex> guard(g_resultMutex);
    storeResultLocked(id, payload);
}

void JSFetch::pollResult(JQAsyncInfo &info)
{
    try
    {
        std::string id;
        if (info.Length() >= 1)
        {
            if (info[0].is_string())
                id = info[0].string_value();
            else if (info[0].is_object() && info[0]["id"].is_string())
                id = info[0]["id"].string_value();
        }

        if (id.empty())
        {
            info.post(Bson::object{{"ready", false}, {"error", std::string("缺少 id")}});
            return;
        }

        std::lock_guard<std::mutex> guard(g_resultMutex);
        std::map<std::string, StoredResult>::iterator it = g_results.find(id);
        if (it == g_results.end())
        {
            info.post(Bson::object{{"ready", false}});
            return;
        }

        Bson payload = it->second.payload;
        g_results.erase(it);

        Bson::object items = payload.object_items();
        items["ready"] = Bson(true);
        info.post(Bson(items));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::pollDownload(JQAsyncInfo &info)
{
    try
    {
        std::string id;
        if (info.Length() >= 1)
        {
            if (info[0].is_string())
                id = info[0].string_value();
            else if (info[0].is_object() && info[0]["id"].is_string())
                id = info[0]["id"].string_value();
        }

        if (id.empty())
        {
            info.post(Bson::object{{"active", false}, {"received", 0}, {"total", -1}});
            return;
        }

        std::lock_guard<std::mutex> guard(g_downloadMutex);
        std::map<std::string, DownloadState>::iterator it = g_downloads.find(id);
        if (it == g_downloads.end())
        {
            /* 已经结束（结果在取件箱里）：active=false，让 JS 去 pollResult 取 */
            info.post(Bson::object{{"active", false}, {"received", 0}, {"total", -1}});
            return;
        }

        long long received = it->second.received ? it->second.received->load() : 0;
        long long total = it->second.total ? it->second.total->load() : -1;
        info.post(Bson::object{{"active", true},
                               {"received", static_cast<double>(received)},
                               {"total", static_cast<double>(total)}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::download(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = MAX_TIMEOUT; // 下载和搜索不同：给足时间（上限 120 秒）
        parseOptions(info[0], url, options);

        std::string path;
        if (info[0].is_object() && info[0]["path"].is_string())
            path = info[0]["path"].string_value();

        if (url.empty())
        {
            info.postError("Fetch.download: 缺少 url");
            return;
        }
        if (path.empty())
        {
            info.postError("Fetch.download: 缺少 path");
            return;
        }

        info.post(doDownload(url, path, options, std::string()));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::downloadAsync(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = MAX_TIMEOUT;
        parseOptions(info[0], url, options);

        std::string path;
        if (info[0].is_object() && info[0]["path"].is_string())
            path = info[0]["path"].string_value();

        std::string id;
        if (info[0].is_object() && info[0]["id"].is_string())
            id = info[0]["id"].string_value();

        if (url.empty())
        {
            info.postError("Fetch.downloadAsync: 缺少 url");
            return;
        }
        if (path.empty())
        {
            info.postError("Fetch.downloadAsync: 缺少 path");
            return;
        }

        /* 先受理，让 JS 侧拿着 id 去等事件；下载本身挪到后台线程 */
        info.post(Bson::object{{"accepted", true}, {"id", id}, {"path", path}});

        std::thread([this, url, path, options, id]()
                    {
                        Bson payload;
                        try
                        {
                            payload = JSFetch::doDownload(url, path, options, id);
                        }
                        catch (const std::exception &e)
                        {
                            payload = Bson::object{{"ok", false}, {"status", 0}, {"path", path},
                                                   {"size", 0}, {"error", std::string(e.what())}};
                        }
                        catch (...)
                        {
                            payload = Bson::object{{"ok", false}, {"status", 0}, {"path", path},
                                                   {"size", 0}, {"error", std::string("未知错误")}};
                        }
                        publishDownloadDone(id, payload);
                    })
            .detach();
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::cancelDownload(JQAsyncInfo &info)
{
    try
    {
        std::string id;
        if (info.Length() >= 1)
        {
            if (info[0].is_string())
                id = info[0].string_value();
            else if (info[0].is_object() && info[0]["id"].is_string())
                id = info[0]["id"].string_value();
        }
        info.post(Bson::object{{"cancelled", cancelFlagFor(id)}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::fetch(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = DEFAULT_TIMEOUT;
        parseOptions(info[0], url, options);

        if (url.empty())
        {
            info.postError("Fetch.fetch: 缺少 url");
            return;
        }

        info.post(doFetch(url, options));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::fetchAsync(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = DEFAULT_TIMEOUT;
        parseOptions(info[0], url, options);

        std::string id;
        if (info[0].is_object() && info[0]["id"].is_string())
            id = info[0]["id"].string_value();

        if (url.empty())
        {
            info.postError("Fetch.fetchAsync: 缺少 url");
            return;
        }

        /* 先受理，让 JS 侧拿到 id 去等事件；请求本身挪到后台线程 */
        info.post(Bson::object{{"accepted", true}, {"id", id}});

        /*
         * 后台线程 + 事件推回（与 ScanInput 的监听线程同一套路）。
         * 这里必须用 ASYNC 发布：publish 是在非 JS 线程里调的。
         * 捕获 this 是安全的 —— 这个对象与模块同生命周期（应用退出才销毁），
         * 而应用退出时线程里的请求也会随进程结束。
         */
        std::thread([this, url, options, id]()
                    {
                        Bson payload;
                        try
                        {
                            Bson result = JSFetch::doFetch(url, options);
                            Bson::object items = result.object_items();
                            items["id"] = Bson(id);
                            payload = Bson(items);
                        }
                        catch (const std::exception &e)
                        {
                            payload = Bson::object{
                                {"id", id},
                                {"ok", false},
                                {"status", 0},
                                {"body", std::string()},
                                {"headers", Bson(Bson::object{})},
                                {"error", std::string(e.what())}};
                        }
                        catch (...)
                        {
                            payload = Bson::object{
                                {"id", id},
                                {"ok", false},
                                {"status", 0},
                                {"body", std::string()},
                                {"headers", Bson(Bson::object{})},
                                {"error", std::string("未知错误")}};
                        }
                        /* 两条路都放：事件（能到就到）+ 取件箱（JS 轮询取） */
                        storeResult(id, payload);
                        publish("fetch_done", payload, JQ_PUBLISH_TYPE_ASYNC);
                    })
            .detach();
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::get(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = DEFAULT_TIMEOUT;

        if (info[0].is_string())
        {
            url = info[0].string_value();
            /* 第二个参数可以是 headers 对象 */
            if (info.Length() >= 2 && info[1].is_object())
            {
                Bson::object wrapper;
                wrapper["url"] = Bson(url);
                wrapper["headers"] = info[1];
                parseOptions(Bson(wrapper), url, options);
            }
        }
        else
        {
            parseOptions(info[0], url, options);
        }

        if (url.empty())
        {
            info.postError("Fetch.get: 缺少 url");
            return;
        }

        info.post(doFetch(url, options));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::post(JQAsyncInfo &info)
{
    try
    {
        ASSERT(info.Length() >= 1);

        std::string url;
        FetchOptions options;
        options.timeout = DEFAULT_TIMEOUT;
        options.method = "POST";

        if (info[0].is_string())
        {
            url = info[0].string_value();
            if (info.Length() >= 2 && info[1].is_string())
                options.body = info[1].string_value();
            if (info.Length() >= 3 && info[2].is_object())
            {
                Bson::object wrapper;
                wrapper["url"] = Bson(url);
                wrapper["headers"] = info[2];
                std::string ignored;
                FetchOptions parsed;
                parseOptions(Bson(wrapper), ignored, parsed);
                options.headers = parsed.headers;
            }
        }
        else
        {
            parseOptions(info[0], url, options);
            /* 显式传了 method 就尊重它，否则维持 POST */
            if (info[0]["method"].is_string())
                options.method = info[0]["method"].string_value();
        }

        if (url.empty())
        {
            info.postError("Fetch.post: 缺少 url");
            return;
        }

        info.post(doFetch(url, options));
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

void JSFetch::getModuleInfo(JQAsyncInfo &info)
{
    try
    {
        std::string arch = "unknown";
        struct utsname infoBuffer;
        if (::uname(&infoBuffer) == 0)
            arch = std::string(infoBuffer.machine);

        info.post(Bson::object{
            {"name", std::string("Fetch")},
            {"version", std::string(MODULE_VERSION)},
            {"build", std::string(BUILD_TAG)},
            {"arch", arch}});
    }
    catch (const std::exception &e)
    {
        info.postError(e.what());
    }
}

JSValue createFetch(JQModuleEnv *env)
{
    JQFunctionTemplateRef tpl = JQFunctionTemplate::New(env, "Fetch");
    tpl->InstanceTemplate()->setObjectCreator([]()
                                              { return new JSFetch(); });

    tpl->SetProtoMethodPromise("fetch", &JSFetch::fetch);
    tpl->SetProtoMethodPromise("fetchAsync", &JSFetch::fetchAsync);
    tpl->SetProtoMethodPromise("get", &JSFetch::get);
    tpl->SetProtoMethodPromise("post", &JSFetch::post);
    tpl->SetProtoMethodPromise("download", &JSFetch::download);
    tpl->SetProtoMethodPromise("downloadAsync", &JSFetch::downloadAsync);
    tpl->SetProtoMethodPromise("cancelDownload", &JSFetch::cancelDownload);
    tpl->SetProtoMethodPromise("pollResult", &JSFetch::pollResult);
    tpl->SetProtoMethodPromise("pollDownload", &JSFetch::pollDownload);
    tpl->SetProtoMethodPromise("getModuleInfo", &JSFetch::getModuleInfo);

    /* publish（事件）需要这一步 —— 异步结果靠它推回 JS */
    JSFetch::InitTpl(tpl);
    return tpl->CallConstructor();
}
