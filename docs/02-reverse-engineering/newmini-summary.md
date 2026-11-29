# 词典笔 newmini 项目总结（接手即用）

> 更新 2026-07-07。这是顶层索引文档，配合 `../ANALYSIS.md`（逆向全链路）
> 与 `HANDOFF_OCR.md`（OCR 专项）阅读。所有结论均有真机日志或字节码证据。

---

## 0. 项目是什么

在有道词典笔 Y02-1 上，从零搭一个 HaaS UI miniapp（appid `8001783248989431`，
名"我的新应用"），复刻小P式的"扫一行字 → AI 问答"，AI 后端换成 MiMo（小米大模型）。

设备：`MF53000010611244`，已 root。构建工具链：aiot-vue-cli（Node24 走 `../aiot.js` shim）。

---

## 1. 已跑通的能力（真机实测通过）

| 能力 | 状态 | 证据 |
|---|---|---|
| `require('global')` 拿固件原生模块 | ✅ | 字面量 require，`Global` 构造器 + 方法全 typeof=function |
| 本地 OCR 扫描取**文字**（不联网） | ✅ | `[YOCRMANAGER] onScanFinish==getOcrCompletedResult:五碳糖包括随利核糖，六` |
| OCR 文字回调（EventEmitter，非 $falcon.on） | ✅ | `globalInst.ocrCompleteChanged.on(text=>...)` payload 是纯文本字符串 |
| 压制系统查词页弹出 | ✅ | `addUseOcrAppId` + `setCurrentAppId(自己appid)`，固件回 `[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...` |
| 扫描文字喂 MiMo 出答案 | ✅ | `RESP status=200 → OK answerLen=96` |
| MiMo 网络重试（修 sslRead error） | ✅ | `_askWithRetry` 瞬时错误自动重试 MAX_RETRY 次 |
| 扫描先显示原文再显示答案 | ✅ | `scanOrigin` 字段 |
| mounted 自动武装 OCR（重试拿完整 global） | ✅ | 09:15 真机 `armOcr ok attempt=0`，一次成功挂监听+抢占 |
| 卸载小P克隆 `8009900011112222` | ✅ | 磁盘目录已删 + packages.json 无残留 |

---

## 2. 核心技术结论（一句话版）

1. **扫描取文字 = 被动监听 `global` 实例上的 `ocrCompleteChanged`/`ocrStopChanged`
   EventEmitter**，payload 直接是识别文本字符串。设备本地 OCR 引擎（`YOCRMANAGER`）负责识别，不联网。
2. **压制查词页 = `addUseOcrAppId(JSON.stringify({appid:自己, scanMethod:0/1}))` +
   `setCurrentAppId(自己appid)`**。绝不调 `setShowImgScanMode(true)`（会切图片模式拿不到文字）。
3. **require 必须字面量**：`require('global')` 可以；变量 require 运行时抛异常；
   不存在的模块（`littleP`）字面量 require 会在页面加载期黑屏。
4. **littleP/lookup_word 是系统特权模块，普通 miniapp 拿不到**。它们那套
   `onRequestDataResult`/`requestData` 在我们的 global 上不存在（depth=-1）。

---

## 3. 关键文件索引

| 用途 | 路径 |
|---|---|
| 主页面（扫描+MiMo问答实现） | `src/pages/index/index.vue` |
| 模块探测页 | `src/pages/probe/probe.vue` |
| 历史记录（内存版，待接 history.db） | `src/store.js` |
| 一键部署脚本 | `deploy.sh` |
| 设备 .so（唯一可用） | `device_langningchen.so` |
| 逆向全链路 + §7 真机定论 | `../ANALYSIS.md` |
| OCR 专项交接 | `HANDOFF_OCR.md` |
| 有道词典逆向产物 | `../dict_dump/*.qdis` |

---

## 4. 两条扫描路线对比（架构选择记录）

**路线甲：OCR 事件监听（当前采用，已跑通）**
- `global.ocrCompleteChanged.on()` 拿文字 + `addUseOcrAppId`/`setCurrentAppId` 压制查词页
- 优点：实时、文字直达、不依赖查词库
- 缺点：需自己抢通道

**路线乙：轮询 history.db（ScanInput 源码原方案，未采用）**
- `miniapp_ref/jsapi/src/ScanInput/ScanInput.cpp` 揭示：每秒查 `/userdisk/database/history.db`
  的 `table_history` 表最新 `word`，发现新词就回调 + `system("miniapp_cli start ... softKeyboard")` 压制
- 优点：极简、系统查词照常、天然持久化
- 缺点：最多 1 秒延迟、依赖系统查词流程

**结论**：甲拿文字实时喂 MiMo + 乙的 `history.db` 做持久化历史（系统已存，白用）。

### history.db 结构（实证）
```sql
-- /userdisk/database/history.db
CREATE TABLE table_history(
  word TEXT, translate TEXT, dict_type SMALLINT,
  src_lang TEXT, dst_lang TEXT, wordgroup_type TINYINT,
  timestamp BIGINT, uploaded TINYINT DEFAULT 0,
  primary key (word, src_lang, dst_lang));
```
查词/扫描的文字全部落这张表。读它做历史页即天然持久化。

---

## 5. langningchen 原生模块（设备 .so）

源码在 `miniapp_ref/jsapi/src/`，作者版 `JSAPI.cpp` 导出
`AI / IME / ScanInput / Shell / Update`，且自带完整 **SQLite Database** 封装
（`Database/` 目录：Table/Insert/Select/Update/Delete/Size）。

**但设备实跑的 `device_langningchen.so` 是另一版本**（我们在用的 `Fetch` 不在源码导出列表里）。
**待验证**：设备 .so 到底导出什么（probe 页/mounted 自动探测已就绪，需真机唤醒后抓
`[HBTEST] LNC exports=[...]` 日志确认 ScanInput/Database 是否可用）。

若设备 .so 有 `ScanInput`/`Database`：
- `ScanInput`：`new ScanInput().initialize()` + `.on('scan_input', text=>...)` 白嫖整套扫描
- `Database`：直接 SQLite 持久化，不用轮询

---

## 6. 部署与调试

```bash
# git-bash（D:/environment/Git/bin/bash.exe），不是 PowerShell
cd D:/project/dictpen/system/reverse/newmini
./deploy.sh          # build+注入.so+install+start（干净重载）
./deploy.sh log      # 抓最近 [HBTEST] 日志（走 YD_PEN_APP.log）
```

**铁律**（血泪教训）：
- 绝不 `killall miniapp`（触发看门狗整机重启），只用 `miniapp_cli install`+`start`
- **`miniapp_cli start $APPID` 绝不带 `--index`**（见下方根因），带了页面 mounted 前就崩
- 含设备路径的 adb 命令必须 `MSYS_NO_PATHCONV=1`
- 只用 `device_langningchen.so`（890832B, md5 `e9b9aafeae3d9fd7cd8fbe71538920bf`）
- `Error connect`：miniapp 服务忙/息屏休眠了 → 唤醒屏幕/等服务就绪再重试
- 日志只有 `console.warn` 才落盘（前缀 `[HBTEST]` 便于 grep）
- 日志文件已从 `DictPen_*.log` 迁到 `/userdata/applog/YD_PEN_APP.log`（deploy.sh log 已优先它）

### ⚠️ 头号大坑：`--index` 参数（2026-07-07 定位）
`miniapp_cli start $APPID --index` 返回 `{"ret":0}` 看似成功，但 framework 会去找
不存在的 `--index.js`，报 `fpath(--index.js.bin) stat failed, errno 2` +
`ReferenceError: could not load module '--index.js'`，**页面在 mounted 之前就崩，
永远看不到 `[HBTEST]`**。之前几十次"重装后无日志"全是它害的。
去掉 `--index` 后一次成功 mounted，`armOcr attempt=0` 全链路绿。已从 deploy.sh 移除。

### deploy.sh 修复记录（2026-07-07）
- `do_start`：去掉 `--index`
- `do_log`：优先 `YD_PEN_APP.log`，兜底 `DictPen_*.log`
- `all` 流程：去掉误判 slot 的 `do_verify`，改为跑完提示手动 `./deploy.sh log`

---

## 7. 待办（按优先级）

| 优先级 | 事项 | 说明 |
|---|---|---|
| 高 | 真机抓 `LNC exports` 日志 | 确认设备 .so 是否有 ScanInput/Database |
| 高 | 历史记录接 history.db | 读系统查词库做持久化历史页 |
| 中 | 多行/单行扫描切换 UI | `scanMethod` 0/1，onScan/onScanMulti 已分开 |
| 中 | 接口示例软件（多页 demo） | 每类原生接口一个演示页 |
| 低 | 探测 `$service_proxy`/`pm`/`gsensor` | 有道 universalScan 走这条（另一条通用扫描路线） |

> ~~修 deploy.sh verify slot 检测~~ 已完成：`all` 流程去掉误判的 verify，改抓日志；
> `do_start` 去 `--index`；`do_log` 走 `YD_PEN_APP.log`（见 §6）。

---

## 8. 踩坑时间线（避免重走弯路）

1. ❌ 以为走 `littleP` 模块 → 黑屏（特权模块，普通包拿不到）
2. ❌ 以为 `$falcon.on('ocrStopChanged')` → 收不到（是 global 实例的 EventEmitter）
3. ❌ 变量 require → 静默崩溃（require 是编译期宏）
4. ❌ `setShowImgScanMode(true)` → 扫成图片拿不到文字
5. ❌ `addUseOcrAppId` 传功能枚举 `LittleP` → 结果被系统查词截走
6. ❌ `miniapp_cli start $APPID --index` → framework 去找不存在的 `--index.js`，
   报 `fpath(--index.js.bin) stat failed` + `ReferenceError: could not load module '--index.js'`，
   页面在 mounted 前崩，几十次都看不到 `[HBTEST]`（误以为是代码/打包问题，查了很久）
7. ✅ 字面量 `require('global')` + EventEmitter 监听 + 自己 appid + setCurrentAppId
   + `miniapp_cli start $APPID`（**不带 --index**）→ 一次 mounted 成功，
   `armOcr ok attempt=0`，固件回 `[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...`
