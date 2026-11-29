# 工作交接说明(Claude Code → Cursor AI)

> 交接时间:2026-07-08
> 交接人:Claude Code。接手人:Cursor 内的 AI。
> 本文目标:让你(Cursor AI)不重跑一遍就能接着干。读完本文 + `C:\Users\xusih\.claude\skills\dictpen-dev\SKILL.md` 即可上手。

---

## 0. 一句话背景

逆向一支**已 root 的有道词典笔 Y02-1**(SN `MF53000010611244`,固件 `4.34.0`,Linux/Buildroot 非安卓,RK3562),并用官方 HaaS UI/Falcon 脚手架**从零**写自己的 miniapp。核心目标:「笔尖扫描 → 本地 OCR → MiMo AI 问答」,外加 TTS 朗读、ASR 语音提问。

**铁律(不可违反)**:可以分析原厂专有字节码/.so 的行为、写报告,但**绝不改进/增强原厂专有代码**。写用户自己的新代码(newmini / probeapp)不受此限。

**语言**:全程用简体中文交流。

---

## 1. 两个工程(都在 `D:\project\dictpen\system\reverse\`)

| 工程 | appid | 作用 | 状态 |
|---|---|---|---|
| `probeapp/` | `8001783413637201` | 原生模块系统性探针(逆向工具) | ✅ 本会话刚完成,已真机跑通 |
| `newmini/` | `8001783248989431` | 目标产品 app("我的新应用") | 四大功能已实现,history 持久化有已知 bug |

---

## 2. 本会话(Claude Code)干了什么 —— 当前进度

**主线:把 probeapp 探针做「完整 + 安全」并真机跑通。已全部完成。**

### 2.1 改过的文件(全在 `probeapp/`)
- `src/classify.js` — 方法分级器。**新增 `WRITE_PREFIX` 全模块护栏**:`set/enable/switch/start/connect/write/play/...` 等写前缀方法一律 `dump`(不无参调用)。修复"探针无参调 `setAdbEnable()` 被当 `setAdbEnable(false)` 把 adb 关掉"的事故。
- `src/modules.js` — `NO_INVOKE` 黑名单**加入 `setAdbEnable`**(与 verify 三兄弟、resetFactory/reboot 同级毁灭方法)。
- `src/probe_args.js` — 带参探针数据层。**合并了原本漏 import 的 P3 数据**;**移除了 `captureAndSaveToPath`**(它同步阻塞 DRM 截图,会挂死整个探针);新增 `MODULE_ARG_CALLS_P3`(soundPlayer/logmanager 带参)+ `SHELL_CLEANUP_CMDS`。
- `src/pages/index/index.vue` — 主页。`runArgProbe` 扩展为 4 段:global 带参 / P3 模块带参 / execShell 只读命令 / 清理临时文件。

### 2.2 真机验证结果(2026-07-08 跑通,398 行)
- ✅ 安全闸有效:`setAdbEnable`、verify 三兄弟全部 `[DUMP]` 未被调用,跑完 `getAdbEnable()=true`,**adb 没掉**。
- 探针结果存于 `probeapp/probe_result.txt`(和 `probe_result_20260708.txt` 同内容)。
- 关键发现已固化进 SKILL.md §3「带参探针第三阶段」小节。

### 2.3 本会话踩的坑(重要,别重踩)
1. **probeapp 只有 1 个页面 → aiot-cli 判为 single-js-bundle** → 页面代码**束进 `app.js.bin`**,amr 只有 3 文件(app.js.bin / app_icon.png / manifest.json)**是正常构成,不是构建坏了**。判据只看页面数=1,`package.json` 里的 `single-js-bundle:false` 不生效。
2. **`probeapp/node_modules` 曾被清空** → 缺 falcon-ui → 报 `找不到theme "theme-default"`。已从 `newmini/node_modules/falcon-ui` 拷回,现已就位。
3. **`miniapp_cli start` 常挂起不返回** → 投递后即走,别 `wait`。旧的 capture 探针进程会挂死占住引擎,重跑前先 `ps -ef | grep miniapp_cli` 清理挂起进程。

---

## 3. 关键设备真相(会反复用到,别再踩)

- **execShell 只返回布尔 `true`,不返回 stdout**。app 内能"写"(重定向落盘 OK)但**不能读**命令输出/文件内容。要读设备信息直接用 root adb(USB)跑只读命令,别绕 execShell。
- **`require` 必须字面量 + 调用形式**,且只在页面 scope 有效。被 import 的辅助模块(store/tts/asr)里 `require` 会抛 ReferenceError。桥接法见 newmini `src/native.js`。
- **17 个 core 模块第三方可 require**:`global httpbridge soundPlayer stitch systemInfo buttonEvent headCamera headSetInfo brightness volume wifi bluetooth gsensor logmanager userCenterCommon andlink alipay`。
- **falcon 5 个模块(`$service_proxy` `pm` `$am` `$updater` `input`)第三方 app 不能字面量 require**(loadPage 预加载期崩白屏)。→ newmini 的 ASR 依赖 `$service_proxy`,纯第三方包里走不通。
- **毁灭级方法绝不无参调用**:`resetFactory powerOff reboot resetVerify setCurrentVerifyState verifyLicense setAdbEnable`。verify 三兄弟无参调会翻转激活态 → 开机弹"开始激活"页(数据不丢但要重激活)。
- **属性访问 `inst[name]` 安全,只有 `inst[name]()` 调用才触发副作用。**

---

## 4. 工具链命令(在 git-bash / MSYS 下)

```bash
# --- adb(路径必须禁转换)---
export MSYS_NO_PATHCONV=1
ADB=/d/environment/AndroidSDK/platform-tools/adb

# --- 构建 + 打包(工程根)。产物 {appid}.1_0_0.amr ---
cd reverse/probeapp && node ../aiot.js -q -p    # -q qjsc编译 -p 打包
# ⚠️ 改代码后若不生效,先删缓存:rm -rf .falcon_ .falcon_tmp

# --- 安装 + 启动(真机)---
$ADB push 8001783413637201.1_0_0.amr /tmp/p.amr
$ADB shell "miniapp_cli install /tmp/p.amr"      # 返回 {"ret":0}
timeout 6 $ADB shell "miniapp_cli start 8001783413637201"  # 会挂起,超时投递即可
# ⚠️ 绝不 killall miniapp(会触发看门狗整机重启)
# ⚠️ start 别传 --index(解析有 bug)

# --- 验证真装到位(ret:0 不代表真装上)---
$ADB shell "ls -laR /userdisk/secondary/miniapp/data/mini_app/pkg/8001783413637201/"
#   真实安装路径是这个,不是 /userdata/miniapp/。a/ b/ 是 A/B 槽,新版在时间较新那个。

# --- 回收探针结果 ---
$ADB pull /userdata/probe_result.txt

# newmini 有一键脚本:reverse/newmini/deploy.sh(build/install/start/log/verify)
```

---

## 5. 待办(交接后可接着做)

- **#38(未开始,主线下一步)**:基于探针结论写全新独立 miniapp。方向候选:「笔尖扫描→本地OCR→MiMo问答」的新实现。**需先和用户确认要做什么**。
- **newmini history 不持久化 bug(已知未修)**:根因是 `store.js` 用 `execShell('cat 历史.json')` 读回 → 拿到 `true` 而非文件内容 → `JSON.parse("true")` 失败。修法未定(global 无"读内容"API,app 内读回文件需另找原生通道)。
- 不安全的原生方法探测:用户说"晚一点再说",暂缓。

---

## 6. 更权威的知识库

- **`C:\Users\xusih\.claude\skills\dictpen-dev\SKILL.md`** —— 设备真相、工具链、原生 API 全表、踩坑清单(§5 有 14 条血泪教训)。**这是最全的,务必读。**
- `reverse/newmini/NATIVE_MODULES_API.md` —— 原生模块 API 全表。
- `reverse/probeapp/probe_result.txt` —— 最新探针全量结果(398 行)。
