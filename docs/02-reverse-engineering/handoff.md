# 工作交接说明（Claude/Cursor → 下一任 AI / 用户）

> 交接时间：2026-07-10  
> 设备：有道词典笔 Y02-1，SN `MF53000010611244`，固件 `4.34.0`，已 root  
> 本文目标：不重跑一遍就能接着干。读完本文 + `C:\Users\xusih\.claude\skills\dictpen-dev\SKILL.md` 即可上手。

---

## 0. 一句话背景

逆向一支**已 root 的有道词典笔 Y02-1**，用官方 HaaS UI/Falcon 脚手架**从零**写自建 miniapp。核心产品方向：「笔尖扫描 → 本地 OCR → MiMo AI 问答」，外加 TTS、ASR。并行维护**硬件探针**与**硬件测试 app**。

**铁律（不可违反）**：可以分析原厂专有字节码/.so、写报告，但**绝不改进/增强原厂专有代码**。自建代码（newmini / probeapp / hwprobe）可改。

**铁律·禁止臆测**：无真机实测或代码/驱动直接依据的结论，须标「推测」或不写。

**语言**：全程简体中文。

---

## 1. 三个工程（均在 `D:\project\dictpen\system\reverse\`）

| 工程 | appid | 作用 | 状态 |
|---|---|---|---|
| `newmini/` | `8001783248989431` | 目标产品 app（「我的新应用」） | 四大功能已实现；history 持久化**有已知 bug，读通道已找到，待改 store.js** |
| `probeapp/` | `8001783413637201` | 原生模块系统性探针 | ✅ 完整 + 安全，398 行探针结果 |
| `hwprobe/` | `8001783500000001` | 硬件测试 miniapp（shell + 原生混用） | ✅ 构建/安装/自测通过；卡片 API 已按真机修正 |

---

## 2. 本会话（至 2026-07-10）核心进展

### 2.1 决定性突破：app 内读文件内容

**旧认知（错）**：`global.execShell` 只返回布尔 → app 内无法读 stdout/文件 → newmini 历史永远不持久化。

**新实测（2026-07-09 hwprobe）**：

```
execShell 写文件 → stitch.imageFileToBase64(path) → 标准 base64（文本文件也行）
→ b64decode（hwprobe/src/b64.js）→ UTF-8 文本
```

- 证据：写入 `HWSELF_RB_9527` 到 `/userdata/hwprobe/_rb.txt`，`imageFileToBase64` 读回可解码为原文。
- 实现：`hwprobe/src/pages/index/index.vue` 的 `readText()` + `run()` 延迟读回。
- **newmini 待办**：把 `store.js`/`settings.js` 的 `load()` 从 `execShell('cat …')` 改为页面桥接 + 上述读回通道（或 `$service_proxy` 连 history 服务）。

### 2.2 第三方实例 vs 文档/API 表差异（hwprobe 自测纠正）

`NATIVE_MODULES_API.md` 列的是**原型全量方法**；第三方 app `new Ctor()` 后**实例上未必有 on* 回调**。hwprobe 自测（`[HWSELF]` 日志）实测：

| 模块 | 文档/旧假设 | 第三方实例实测 |
|---|---|---|
| `buttonEvent` | `onPowerButtonClick` / `onHeadButtonPress` / `onHallTop` 等 | 仅 `setButtonEventReady` / `softButtonEvent` / `isHeadButtonPressed` / `emitBottomSwipeBackEvent` → **笔尖用 `isHeadButtonPressed` 轮询** |
| `gsensor` | `onOrientRes` 回调 | 无 on*；**`reportGetAngle` 轮询**（400ms） |
| `wifi` | `onWifiListChanged` | 无列表回调；`isOpen` / `getIP` / `getWifiQual` 可用 → **扫描改 `wpa_cli scan_results` 落盘 + readText** |
| `volume` | `getVolume` 直接可用 | 须先 **`startVolumeThread`** 再 `getVolume`，否则 undefined |

**构造器注意**：`global` / `headCamera` / `stitch` 导出**类**，须 `new Global()` / `new HeadCamera()` / `new Stitch()`。通用 `mod()` 对这三者会 `inst=n`（无 proto），须走 `g()` / `headCam()` / `stitch()` 专用路径（hwprobe 已分治，自测里 stitch 读回用 `this.stitch()`）。

### 2.3 Falcon 服务授权（已纠正早期误判）

见 `reverse/EXPERIMENT_service_auth_20260708.md`：

- ❌ **路径 A**：第三方 `miniapp_cli startService <自建appid> <service>` → `not authorized`
- ✅ **路径 B**：页面 `require('$service_proxy')` → `connect` + **`onConnected` 里 `sendCommand`** → 回调全通（实测 `isLogin` → `code=0 r=true`）
- ✅ **路径 C**：`userCenterCommon.isLogin()` 不经 falcon 也行

**newmini `asr.js` 待办**：按路径 B 修正 `onConnected` 时序，真机验 `startSpeech` + `asrResultChanged`。

### 2.4 硬件研究（报告索引）

| 报告 | 内容 |
|---|---|
| `DEVICE_RESEARCH_20260708.md` | 整机架构 / AI 能力 / 48 app / falcon 服务 |
| `DEVICE_INTERFACES_20260708.md` | 输入设备 / miniapp_cli / falcon 命令表 |
| `DEVICE_SERVICES_DB_20260708.md` | SQLite `/userdisk/database/` + 服务协议 |
| `DEVICE_HW_PROBE2_20260709.md` | 触摸 / 蓝牙 / 扬声器 / SARADC / 电池 |
| `DEVICE_CAMERA_DUAL_20260709.md` | 双摄 + COCR 几何（**168×288 NV12**） |
| `SYSTEM_KEYBOARD_20260709.md` | 系统 IME 运行时未启用，需自建键盘 |
| `EXPERIMENT_service_auth_20260708.md` | Falcon 授权边界 |
| `EXPERIMENT_camera_capture_20260709.md` | 早期摄像头实验（部分已被双摄报告纠正） |

**摄像头关键纠正**：

- 前摄 COCR = **168×288 NV12**（非 336×216 GRAY8）
- 后摄 GC08A8：`v4l2-ctl -d /dev/video29` 标准 NV12 8MP
- 证据图：`hwprobe/shots/PROOF_sc2356_front_168x288_NV12.png`、`gc08a8_back_8MP_816x612.png`

**led_control**：unbind 后 bind 失败 EBUSY(-16)，**确定性恢复 = 重启设备**（用户尚未重启）。

### 2.5 hwprobe 当前卡片与自测

- **卡片**：补光灯、系统信息、亮度/音量、WiFi、笔尖按压、G-sensor、TTS、扬声器、屏幕/背光、SARADC、蓝牙、双摄（前/后）
- **挂载自测**：`selfTest()` → `console.warn('[HWSELF]')` 落 `/userdata/applog/DictPen_*.log`
- **构建产物**：`8001783500000001.1_0_0.amr`（单页 → amr 仅 3 文件是正常）

### 2.6 归档

`reverse/_archive/` 已收一次性探测脚本；大件 `work/` 等未动，见 `_archive/README.md`。

---

## 3. 关键设备真相（会反复用到）

- **安装路径**：`/userdisk/secondary/miniapp/data/mini_app/pkg/{appid}/`（不是 `/userdata/miniapp/`）
- **execShell**：只返回布尔；**写**靠重定向落盘，**读**靠 `stitch.imageFileToBase64` + b64 解码（见 §2.1）
- **require**：字面量 + 调用形式，仅页面 scope；辅助 chunk 须 `native.js` 桥接
- **17 个 core 模块**第三方可 require（见 SKILL §3）
- **`$service_proxy`** 页面 require **安全**；`pm`/`$am`/`$updater`/`input` 仍谨慎
- **毁灭级方法**：`resetFactory` / `powerOff` / `reboot` / `resetVerify` / `setCurrentVerifyState` / `verifyLicense` / `setAdbEnable` — 绝不无参调用
- **绝不 killall miniapp**（看门狗整机重启）
- **`miniapp_cli start` 会挂起** → `timeout 6` 投递即可，别传 `--index`
- **日志**：仅 `console.warn` 落 applog；Git Bash 须 `export MSYS_NO_PATHCONV=1`

---

## 4. 工具链命令

```bash
export MSYS_NO_PATHCONV=1
ADB=/d/environment/AndroidSDK/platform-tools/adb

# 构建 + 打包（工程根）
cd reverse/hwprobe && node ../aiot.js -q -p
# 改代码不生效先清缓存：rm -rf .falcon_ .falcon_tmp

# 安装 + 启动 hwprobe
$ADB push 8001783500000001.1_0_0.amr /tmp/p.amr
$ADB shell "miniapp_cli install /tmp/p.amr"
timeout 6 $ADB shell "miniapp_cli start 8001783500000001"

# 读自测日志
$ADB shell "grep HWSELF /userdata/applog/DictPen_*.log | tail -40"

# 验证真装到位
$ADB shell "ls -laR /userdisk/secondary/miniapp/data/mini_app/pkg/8001783500000001/"

# newmini 一键部署
reverse/newmini/deploy.sh
```

**adb 路径（Windows）**：`D:/environment/AndroidSDK/platform-tools/adb.exe`

---

## 5. 关键代码位置

```
reverse/hwprobe/src/hw.js              # shell 命令构造（独立 chunk，不能 require）
reverse/hwprobe/src/b64.js             # base64 解码（文本读回）
reverse/hwprobe/src/pages/index/index.vue  # UI + selfTest + readText + mod/g/stitch
reverse/newmini/src/native.js          # require 桥接
reverse/newmini/src/store.js           # 持久化 bug（待改用 imageFileToBase64 读回）
reverse/probeapp/probe_result.txt      # 398 行全量探针
reverse/tools/qjs_disasm.py            # 字节码反汇编
C:\Users\xusih\.claude\skills\dictpen-dev\SKILL.md
```

---

## 6. 待办（按优先级）

1. **newmini 持久化**：`store.js`/`settings.js` 用 `stitch.imageFileToBase64` + b64 读回（须在页面注册 stitch 实例到 globalThis）
2. **newmini ASR**：`asr.js` 按 `$service_proxy` 路径 B + `onConnected` 时序修正，真机验 `startSpeech`
3. **hwprobe 继续**：
   - 统一 `mod()` 对 global/headCamera/stitch 的构造（或自测全走 `g()`/`stitch()`）
   - 挂载后自动跑一轮非扬声器落盘测试（电池/SARADC/屏幕）并写 status
   - 各落盘卡片真机验证 readText 回显
4. **NATIVE_MODULES_API.md**：加注「第三方实例方法子集」与 on* 回调不可用说明
5. **硬件边角**：SARADC 通道用途、霍尔 IQS323、触摸手势键、WiFi 原生 scan（若有）
6. **LED 实验前提醒用户重启**（复位 led_control）

---

## 7. 更权威的知识库

| 资源 | 说明 |
|---|---|
| `C:\Users\xusih\.claude\skills\dictpen-dev\SKILL.md` | **最全**：设备真相、API、踩坑 §5（含读回通道修正） |
| `reverse/HANDOFF_TO_CURSOR.md` | 2026-07-08 probeapp 交接（仍有效，本文 supersede 进度部分） |
| `reverse/newmini/NATIVE_MODULES_API.md` | API 全表（⚠️ on* 回调在第三方实例上可能不存在） |
| `reverse/probeapp/probe_result.txt` | 探针全量结果 |

---

## 8. 上一任交接文档关系

- `HANDOFF_TO_CURSOR.md`（2026-07-08）：probeapp 完成态 + execShell 只读布尔（**读通道部分已被本文 §2.1 更新**）
- `newmini/HANDOFF_OCR.md`：OCR 专项，与 MiMo 主线并行
- **本文**：2026-07-10 全量进度快照，后续会话优先读本文 + SKILL
