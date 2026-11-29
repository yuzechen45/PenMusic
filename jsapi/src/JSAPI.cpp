// Copyright (C) 2025 Template Author
//
// This file is part of miniapp-template.
//
// miniapp-template is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// miniapp-template is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with miniapp-template. If not, see <https://www.gnu.org/licenses/>.

#include "JSAPI.hpp"

#include <jsmodules/JSCModuleExtension.h>
#include <jquick_config.h>
#include <string>
#include <vector>

#include "AI/JSAI.hpp"
#include "IME/JSIME.hpp"
#include "ScanInput/JSScanInput.hpp"
#include "Media/JSAudioBridge.hpp"
#include "Net/JSFetch.hpp"
#include "Shell/JSFileShell.hpp"
#include "Video/JSVideoBridge.hpp"

using namespace JQUTIL_NS;

static std::vector<std::string> exportList = {
    // Uncomment module names below when enabling their exports.
    // "AI",
    // "IME",
    // "ScanInput",

    // 本地音乐播放器依赖的两个模块：
    // 部分固件（如 X3s）既没有系统模块 fs，也没有可用的 shell，
    // JS 侧也没有任何音频接口，只能由本模块随 .amr 以私有 jsapi 的形式提供。
    "FileShell",
    "AudioBridge",

    // 音源插件系统的网络出口（音源插件全靠联网，而 JS 侧没有可用的 HTTP）。
    // 底层是仓库里早就写好的 Fetch（libcurl）—— 之前一直没接到 JS 上。
    "Fetch",

    // 视频内核（自研：GStreamer 硬解 + waylandsink，见 Video/VideoBridge.cpp）
    "VideoBridge",
};

static int module_init(JSContext *ctx, JSModuleDef *m)
{
    auto env = JQUTIL_NS::JQModuleEnv::CreateModule(ctx, m, "custom");

    // env->setModuleExport("AI", createAI(env.get()));
    // env->setModuleExport("IME", createIME(env.get()));
    // env->setModuleExport("ScanInput", createScanInput(env.get()));

    env->setModuleExport("FileShell", createFileShell(env.get()));
    env->setModuleExport("AudioBridge", createAudioBridge(env.get()));
    env->setModuleExport("Fetch", createFetch(env.get()));
    env->setModuleExport("VideoBridge", createVideoBridge(env.get()));

    // Add your own module exports here, e.g.:
    // env->setModuleExport("MyModule", createMyModule(env.get()));

    env->setModuleExportDone(JS_UNDEFINED, exportList);
    return 0;
}

DEF_MODULE_LOAD_FUNC_EXPORT(custom, module_init, exportList)

extern "C" JQUICK_EXPORT void custom_init_jsapis()
{
    registerCModuleLoader("custom", &custom_module_load);
}
