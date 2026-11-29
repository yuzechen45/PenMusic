# 有道词典笔 Y02-1 MiniApp 逆向分析报告

> 日期: 2026-07-07  
> 设备: 有道词典笔 Y02-1, SN `MF53000010611244`  
> 目标: 逆向系统/小P/有道词典 miniapp 的扫描、OCR、网络、原生模块机制,并验证第三方 miniapp 是否能实现“笔尖扫字 → 本地 OCR → AI 问答”。

---

## 1. 摘要

本次逆向的核心结论是: **第三方从零构建的 HaaS UI miniapp 可以直接接入词典笔固件的本地 OCR 扫描链路**。最终在 appid `8001783248989431` 的 `newmini` 应用中完成真机验证:

- `require('global')` 可拿到固件注入的原生 `Global` 模块。
- `global.ocrCompleteChanged.on(fn)` / `global.ocrStopChanged.on(fn)` 可直接收到 OCR 识别文本。
- OCR payload 实测为纯文本字符串,不是图片对象,不需要云端 OCR。
- `addUseOcrAppId(JSON.stringify({appid, scanMethod}))` + `setCurrentAppId(appid)` 可抢占扫描归属,用于压制系统查词页。
- 扫描文字已成功喂给 MiMo 接口,返回 `RESP status=200`。
- `miniapp_cli start $APPID --index` 是重大启动陷阱,会导致页面 mounted 前崩溃;必须只执行 `miniapp_cli start $APPID`。

最终跑通链路:

```text
笔尖扫字
  → 固件本地 YOCRMANAGER 识别
  → global.ocrCompleteChanged EventEmitter 推送文本
  → newmini 显示扫描原文 scanOrigin
  → langningchen.Fetch 请求 MiMo
  → 页面展示 AI 答案
```

---

## 2. 分析对象与产物

### 2.1 目标应用

| 对象 | appid | 用途 |
|---|---:|---|
| 小P老师 | `8001707294117702` | 小P完整业务链路逆向,用于理解问答/扫描/网络架构 |
| 有道词典 | `8080252464522508` | 扫描翻译/查词链路逆向,用于验证 `addUseOcrAppId`/`setCurrentAppId` |
| newmini | `8001783248989431` | 自建验证应用,最终实现 OCR → MiMo |
| 小P克隆 | `8009900011112222` | 早期 clone 验证对象,后已卸载清理 |

### 2.2 主要逆向材料

| 路径 | 说明 |
|---|---|
| `../ANALYSIS.md` | 过程性逆向笔记与证据库 |
| `../dict_dump/*.qdis` | 有道词典关键 QuickJS 字节码反汇编 |
| `../dict_dump/universalScanManager-69fe3d9a.qdis` | 通用扫描服务调用线索 |
| `../dict_dump/ScanTranslIndex-c845d709.qdis` | 扫描翻译页面逻辑 |
| `../dict_dump/ScanTranslApolloIndex-b2fd5ab5.qdis` | Apollo 扫描翻译页面逻辑 |
| `../dict_dump/RequestNetwork-4ddec0ab.qdis` | 有道词典网络请求封装 |
| `../dict_dump/globalManager-3d6cf71e.qdis` | `require('global').Global` 单例封装 |
| `src/pages/index/index.vue` | 最终落地实现 |
| `deploy.sh` | 真机部署与日志抓取脚本 |

### 2.3 方法

- 拉取设备端 miniapp 包和字节码产物。
- 使用 QuickJS 反汇编产出 `.qdis`。
- grep/人工阅读关键模块调用链。
- 对真机插入 `[HBTEST]` 日志探针。
- 使用 `adb shell` 抓取 `/userdata/applog/YD_PEN_APP.log` 与早期 `DictPen_*.log`。
- 通过重建 `newmini` 进行最小化实证验证。

---

## 3. MiniApp 运行架构

词典笔上的 miniapp 基于 HaaS UI/Falcon/QuickJS。JS 页面经过打包器编译为 `.js.bin`,运行时由 miniapp 宿主加载。普通业务 JS 通过 `require('xxx')` 引入固件原生模块。

关键事实:

- 裸模块名会被打包器写入产物 requires 头部。
- `require('global')` 这类原生模块不需要 npm 依赖。
- `require` 必须是字面量,例如 `require('global')`。
- 变量 require 或动态 require 在 QuickJS 打包环境中不可用。
- 不存在的字面量模块会在页面加载期触发错误,严重时黑屏。

已确认可用/相关模块:

| 模块 | 结论 |
|---|---|
| `global` | 可用;扫描/OCR 关键模块 |
| `langningchen` | 可用;设备端 `.so` 导出 `Fetch`,用于请求 MiMo |
| `events` / `util` | framework 自带 JS 模块 |
| `littleP` | 普通第三方 app 不可用;加载期找不到文件 |
| `lookup_word` | 普通第三方 app 不可用 |
| `$service_proxy` / `pm` / `gsensor` | 有道词典通用扫描路线涉及,第三方可用性未最终验证 |

---

## 4. 小P老师逆向结论

### 4.1 应用结构

小P老师是一个完整 AI 学习助手 miniapp。主要页面包括首页聊天、深度问答、拍照扫描、语音录制、知识挑战、历史记录、视频讲解等。

首页底部主要入口:

| 按钮 | 事件 | 功能 |
|---|---|---|
| ScanButton | `scanButtonClicked` | 扫描流程 |
| CameraButton | `cameraButtonClicked` | AI 相机场景 |
| SpeakButton | `speakButtonClicked` | 语音录制 |
| PortraitModeButton | `portraitModeButtonClicked` | 竖屏 P 模式 |

### 4.2 网络层

小P网络层不走浏览器 fetch/XHR,而是走原生 bridge。

普通 HTTP:

```js
import { HttpBridge } from 'httpbridge'
const bridge = new HttpBridge()
await bridge.httpBridge({ url, method, headers, body })
```

SSE 流式问答:

- 小P私有路径使用 `littleP.requestData`。
- 该路径和有道后端深度绑定,不适合作为第三方 app 连接自建后端的方案。
- 自建 app 最终采用 `langningchen.Fetch` 请求 MiMo,已真机成功。

### 4.3 鉴权

JS 中可见 keyId/secretKey 配置,但签名、token/cookie 注入由原生侧处理。小P接口 host 也不是纯 JS 硬编码,而由原生或配置动态决定。

小P可见接口包括:

- `/teacherp/chat/ask/sse`
- `/teacherp/chat/history/list`
- `/teacherp/chat/history/detail`
- `/teacherp/chat/common/questions/list`
- `/teacherp/get/hit/tiku`
- `/teacherp/search/tiku`
- `/zhiyun/tts`
- `/zhiyun/stitch`

这些接口用于理解原业务,但最终自建 MiMo 路线无需复刻有道协议。

---

## 5. OCR 与扫描链路逆向

### 5.1 初始假设

字节码中可以看到原版小P存在如下调用线索:

```js
new (require('global').Global)().startAlmondMultiScan(0或1)
```

同时有 `addUseOcrAppId`、`deleteUseOcrAppId`、`startScan`、`notifyHeadCameraViewStatus` 等原生方法。早期推断是:

```text
addUseOcrAppId
  → startAlmondMultiScan
  → $falcon.on('ocrStopChanged')
  → payload.ocrResult
```

真机实测后该路线被修正。

### 5.2 真机定论

最终可运行路线不是主动调用 `startAlmondMultiScan`,而是**被动监听 `global` 实例上的 EventEmitter**。

正确链路:

```js
const mod = require('global')
const g = new mod.Global()

g.ocrCompleteChanged.on((text) => {
  // text 直接是 OCR 识别文本
})

g.ocrStopChanged.on((text) => {
  // stop 事件也会给文本,但一次扫描多个事件需去重
})

g.addUseOcrAppId(JSON.stringify({
  appid: '8001783248989431',
  scanMethod: 0
}))

g.setCurrentAppId('8001783248989431')
```

关键修正:

| 早期判断 | 真机结论 |
|---|---|
| `$falcon.on('ocrStopChanged')` 收 OCR | 错。应监听 `globalInst.ocrCompleteChanged.on(fn)` |
| OCR payload 是对象,字段 `ocrResult` | 对小P云图像链路成立;本地 OCR 事件 payload 实测是纯文本字符串 |
| `littleP` 可在自建 app 中使用 | 错。普通 app 加载 `littleP` 会黑屏 |
| 必须主动 `startAlmondMultiScan` | 不需要。设置归属后,笔尖物理扫描会触发 OCR 事件 |
| `addUseOcrAppId` 传功能枚举 `LittleP` | 第三方 app 传自己的数字 appid |

### 5.3 OCR payload

实测 payload:

```text
"五碳糖包括随利核糖，六"
"胞利用外"
"形成的空间结构不同。"
```

因此最终实现中 `_extractOcrText` 以字符串为主,对象字段仅作兼容兜底。

### 5.4 扫描模式

`scanMethod` 控制单行/多行:

| 值 | 含义 |
|---:|---|
| `0` | 单行扫描 |
| `1` | 多行扫描 |

真机日志验证:

```text
multiScan=true  → addUseOcrAppId {"scanMethod":1}
multiScan=false → addUseOcrAppId {"scanMethod":0}
```

### 5.5 压制系统查词页

系统查词页弹出与 `YOCRMANAGER` 内部 `isLookup` 状态有关,JS 层没有直接关闭字段。有效做法是抢占扫描归属:

```js
g.addUseOcrAppId(JSON.stringify({ appid: MY_APPID, scanMethod }))
g.setCurrentAppId(MY_APPID)
```

有道词典 `ScanTransl` 逆向也证明其使用类似思路。真机固件侧回执:

```text
[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...{"appid":"8001783248989431","scanMethod":0}
```

注意: **不要调用 `setShowImgScanMode(true)`**。该方法会切到图片扫描模式,导致拿不到文字事件。

---

## 6. 有道词典扫描模块逆向

有道词典 appid `8080252464522508` 的关键反汇编产物位于 `../dict_dump/`。

主要结论:

- `globalManager-3d6cf71e.qdis` 是 `new Global()` 的薄封装。
- `ScanTranslIndex` / `ScanTranslApolloIndex` 中存在扫描翻译业务逻辑。
- `index.qdis` 与扫描归属设置相关,佐证 `addUseOcrAppId` 与 `setCurrentAppId` 的组合。
- `universalScanManager` 走 `falcon://8001684209830578/universalscan` 通用扫描服务,并涉及 `$service_proxy`/`pm` 等模块。
- `RequestNetwork` 展示了有道词典自身网络封装,但与最终 MiMo 方案无强依赖。

有道词典链路的重要价值是确认:

```text
扫描归属不是靠关闭 isLookup 字段实现,
而是通过注册 OCR 使用者 + 设置当前 appid 实现。
```

---

## 7. 历史记录数据库发现

设备存在系统历史数据库:

```text
/userdisk/database/history.db
```

表结构:

```sql
CREATE TABLE table_history(
  word TEXT,
  translate TEXT,
  dict_type SMALLINT,
  src_lang TEXT,
  dst_lang TEXT,
  wordgroup_type TINYINT,
  timestamp BIGINT,
  uploaded TINYINT DEFAULT 0,
  primary key (word, src_lang, dst_lang)
);
```

`miniapp_ref/jsapi/src/ScanInput/ScanInput.cpp` 也显示一种备用路线:轮询 `table_history.word`,检测到新词后回调并启动 app。

因此历史功能有两条可选路线:

| 路线 | 说明 |
|---|---|
| 直接读 `history.db` | 利用系统已有查词/扫描记录,最省事 |
| 自建存储 | 保存 MiMo 问答上下文,更可控 |

当前 `newmini/src/store.js` 仍是内存版,后续可接 `history.db` 或自建 SQLite 封装。

---

## 8. newmini 实证结果

### 8.1 应用信息

| 项 | 值 |
|---|---|
| appid | `8001783248989431` |
| 名称 | 我的新应用 |
| 主页面 | `src/pages/index/index.vue` |
| 原生网络 | `langningchen.Fetch` |
| AI 后端 | MiMo `https://api.xiaomimimo.com/v1/chat/completions` |

### 8.2 成功日志

页面加载与 OCR 武装:

```text
[HBTEST] global ready (cached)
[HBTEST] EM.on ocrCompleteChanged ok
[HBTEST] EM.on ocrStopChanged ok
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":0}
[HBTEST] setCurrentAppId ok
[HBTEST] armOcr ok attempt=0
```

扫描到 MiMo:

```text
[HBTEST] OCR TEXT from complete => 胞利用外
[HBTEST] === ask: 胞利用外 ===
[HBTEST] REQ attempt=0 bodyLen=165
[HBTEST] RESP status=200 rawLen=1053
[HBTEST] OK answerLen=328

[HBTEST] OCR TEXT from complete => 形成的空间结构不同。
[HBTEST] === ask: 形成的空间结构不同。 ===
[HBTEST] REQ attempt=0 bodyLen=171
[HBTEST] RESP status=200 rawLen=1161
[HBTEST] OK answerLen=428
```

模式切换与归还:

```text
[HBTEST] multiScan=true
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":1}
[HBTEST] setCurrentAppId ok
[HBTEST] multiScan=false
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":0}
[HBTEST] deleteUseOcrAppId ok
```

---

## 9. LVGL 自绘界面 PoC

除 miniapp 层外,本次逆向还验证了在固件底层直接用 LVGL 自绘界面的可行性,为后续「早期开机动画」打基础。结论: **PoC 成功**,交叉编译的 LVGL 程序在真机独占 `/dev/dri/card0` 完整渲染,framebuffer 262077/262080 像素非零,两次运行复现一致。

### 9.1 设备显示栈

| 项 | 情况 |
|---|---|
| LVGL | `/usr/lib/liblvgl.so` 已**预装**,v8.3.x,纯软件渲染(仅 `lv_draw_sw_*`,未接 Mali GPU),另有 `liblvgl_demos.so` |
| 显示接口 | **DRM/KMS**(`/dev/dri/card0`),**无 `/dev/fb0`**,**无 compositor**(无 Weston/Wayland) |
| 面板 | MIPI-DSI,物理 **280×936**(竖屏;横用即 936×280),VOP2 驱动 |
| CRTC/plane | crtc id=68,connector id=124(DSI-1),encoder id=123;VOP2 有 4 个 Esmart plane,支持 XR24/AR24 |
| DRM master | 正常运行时 miniapp 独占 card0;`main`(SoundPlayer)开的是 card1 |
| ABI | aarch64,glibc 2.36,Buildroot 2021.11,kernel 5.10 builtin DRM(开机即 ready) |
| 背光 | `/sys/class/backlight/backlight/brightness`,范围 0-255 |

### 9.2 锁定的 ABI 配置(最关键发现)

设备 `liblvgl.so` 被 strip,无版本号、无 `lv_conf.h`。通过**反汇编真机 `.so` 交叉验证**锁定配置:

```c
#define LV_COLOR_DEPTH      32   // lv_color_t = 4字节 XRGB8888,和 VOP2 XR24 直接对齐免转换
#define LV_USE_LARGE_COORD  1    // ★关键★ lv_coord_t = int32_t(不是默认 int16_t)
#define LV_USE_USER_DATA    1
#define LV_TICK_CUSTOM      1    // 真机用自定义 tick,lv_tick_inc 未编入 .so,不可调用
#define LV_USE_DEMO_WIDGETS 1    // 仅为让头文件声明出原型,函数体在 liblvgl_demos.so
```

验证方法: 反汇编 `lv_disp_drv_init`(地址 0x62258)得到 `memset(drv,0,160)` ⇒ `sizeof(lv_disp_drv_t)=160`;`hor_res@0 / ver_res@4`(间距 4 字节)只有在 `lv_coord_t=int32_t` 时成立,证明固件开了 `LV_USE_LARGE_COORD=1`。用此配置在 host 编译验证 `sizeof(lv_disp_drv_t)==160`,6 个字段偏移全部吻合。**若用官方默认配置(int16 坐标),结构体整体错位 8 字节,调用真机 `lv_disp_drv_init` 会 memset 越界踩栈崩溃。**

### 9.3 构建链

- 交叉工具链: WSL Ubuntu + `aarch64-linux-gnu-gcc 15.2.0` + `libdrm-dev`。
- 链接 sysroot 从设备 `/usr/lib` 拉取: `liblvgl.so` `liblvgl_demos.so` `libdrm.so.2.4.0` `libfreetype.so.6.17.4` `libpng16.so.16.37.0` `libz.so.1.2.11`(运行时设备原生就有,无需 `LD_LIBRARY_PATH`)。
- LVGL 头文件用官方 v8.3.11 源码。
- 产物: `lvgl_poc`(aarch64 可执行,72848 bytes),取证图 `lvgl_fb.png`/`lvgl_fb2.png`,源码 `drm_disp.c/.h`、`main.c`、`lv_conf.h`(均在 `../lvgl_poc/`)。

### 9.4 DRM master 抢占行为

- DRM 单 master,同一时刻只有一个进程能 commit,正常时 miniapp 占着 card0。
- 系统有 `guardian_run` 守护: `killall miniapp` 后会被 `guardian_run /usr/bin/runDictPen` 在数秒内自动复活并抢回 master(表现为 `drmSetMaster: Device or resource busy`)。
- 干净独占窗口: 先 `kill -9 <guardian_run runDictPen pid>` 切断复活,再杀 miniapp。
- 恢复设备: `guardian_run /usr/bin/runDictPen`(需带完整 `LD_LIBRARY_PATH`)或直接重启。
- **关键教训**: 早期肉眼「看不到画面」不是渲染失败,而是**背光亮度为 0**,验证前必须先 `echo 150 > /sys/class/backlight/backlight/brightness`。

---

## 10. 开机动画机制逆向

结论: **动态开机动画不需要改 `libfalcon.so`,它是 launcher miniapp 里一个可替换 PNG 帧序列的普通 Falcon 组件。** `libfalcon.so` 只提供播放能力(`image-frame` 原生组件),动画内容完全在 launcher 包内。

### 10.1 触发链

```text
开机 S01systeminit
  → application_init_with_fb 拉起 miniapp
  → launcher dictpen_home(appid 8080222437664451)
  → 加载 BootAnimation.vue 组件
  → 播完 $emit('onAnimationEnd') 进入主界面
```

### 10.2 BootAnimation 组件逻辑

反编译自 `BootAnimation-fe1724f7.js.bin`:

- 根据 `$falcon.env.custom.theme` 选路径。设备 SKU `Y02-1` 命中 `theme-y02-1` 分支,走 `popcornAnimationSrc`;其他主题走 `orangeAnimationSrc`。
- popcorn 帧序列: 路径 `_imagePath + /bootAnimation/popcorn`,共 **102 帧**,命名 `000.png`~`102.png`(另有 `0000.png` 首帧占位),尺寸 **936×280**(与 `theme-y02-1` 样式 936px×280px 一致)。orange 路径 `/bootAnimation`,92 帧。
- 渲染节点 `<image-frame>`,属性 `autoPlay=true`、`loopCount=1`、`interval=40`(ms/帧,即 25fps)。

### 10.3 libfalcon.so 原生能力

- `<image-frame>` = `greenui::ImageFrame` / `JQuick::WXImageFrame` C++ 类。
- 额外发现 falcon 内置 **Lottie 支持**(`lottie::LottieAnimationView`、`WXLottie::loadLottieFile`),理论上可上矢量动画,但当前 launcher 用的是 PNG 帧序列方案。

### 10.4 替换路径

设备上帧目录:

```text
/userdata/miniapp/data/mini_app/pkg/8080222437664451/b/assets/images/y02/bootAnimation/popcorn/
```

替换即 `adb push newframes/` 到该目录(同名 `000.png`~`102.png`,936×280)。属于用户可写区,无需重打包只读 rootfs。

---

## 11. 关键踩坑与风险

### 11.1 `--index` 启动参数

错误命令:

```bash
miniapp_cli start 8001783248989431 --index
```

该命令返回 `{"ret":0}` 看似成功,但 framework 会把 `--index` 当成页面名,尝试加载不存在的 `--index.js.bin`,导致页面 mounted 前崩溃。

错误日志:

```text
fpath(...//--index.js.bin) stat failed, errno 2
ReferenceError: could not load module filename '--index.js'
```

正确命令:

```bash
miniapp_cli start 8001783248989431
```

### 11.2 不能 kill miniapp

`miniapp` 是主 UI 宿主进程。`killall miniapp` 会触发看门狗或整机重启。重载应用只能使用:

```bash
miniapp_cli install /tmp/xxx.amr
miniapp_cli start APPID
```

### 11.3 Global 空壳

页面 mounted 太早时,`new Global()` 可能返回尚未初始化完的“空壳”实例。解决方法是只缓存通过就绪校验的实例:

```js
inst &&
typeof inst.addUseOcrAppId === 'function' &&
inst.ocrCompleteChanged &&
typeof inst.ocrCompleteChanged.on === 'function'
```

否则 500ms 后重试。

### 11.4 日志位置

早期 `[HBTEST]` 在:

```text
/userdata/applog/DictPen_YYYYMMDD_*.log
```

当前主要在:

```text
/userdata/applog/YD_PEN_APP.log
```

`console.warn` 比 `console.log` 更稳定落盘。

---

## 12. 工程落地建议

当前可继续推进以下方向:

1. **历史持久化**:接 `/userdisk/database/history.db` 或自建 SQLite,保存扫描原文与 MiMo 答案。
2. **查词页压制视觉验证**:日志证明归属抢占成功,仍需人工确认扫描时系统查词 UI 是否完全不弹。
3. **接口示例软件**:将 `global`、`Fetch`、历史数据库、扫描模式切换分别做成 demo 页。
4. **通用扫描服务研究**:继续验证 `$service_proxy`/`pm`/`gsensor` 是否可在第三方 app 中使用,探索 `universalScanManager` 路线。
5. **原生模块导出清单**:完善 `langningchen` 设备 `.so` 的导出探测,确认是否有 `Database`/`ScanInput` 封装可直接复用。
6. **自定义开机动画**:基于第 10 节结论,替换 launcher 包 `popcorn` 帧序列(102 帧 936×280),或探索第 9 节 LVGL PoC 路线实现 `S01systeminit` 之前的早期动画。

---

## 13. 最终结论

本次逆向证明,有道词典笔 Y02-1 的本地 OCR 能力并非只能由系统查词或小P老师使用。第三方 miniapp 只要满足以下条件,即可复用固件扫描能力:

```text
1. 字面量 require('global')
2. 等待 Global 完整就绪
3. 监听 global.ocrCompleteChanged / ocrStopChanged
4. addUseOcrAppId 注册自己的数字 appid
5. setCurrentAppId 抢占扫描归属
6. 不调用 setShowImgScanMode(true)
7. 启动命令不带 --index
```

在 `newmini` 中,该路线已经真机跑通,并成功接入 MiMo 问答。因此后续工作不再是“能不能拿到扫描文字”的可行性问题,而是产品化问题:历史记录、UI、查词页压制细节、稳定性和接口示例沉淀。
