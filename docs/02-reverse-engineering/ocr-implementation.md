# OCR 扫描取词 —— 交接文档（给 opencode）

> 承接 `HANDOFF.md`(项目总览) 与 `../ANALYSIS.md` §6(逆向全链路)。
> 本文只聚焦一件事:**让 clone 的扫描按钮拿到 OCR 文本喂给 MiMo**。
> 更新日期 2026-07-07。所有结论有字节码/日志证据,证据位置已标注。

---

## 0. 一句话现状（2026-07-07 已跑通）

**OCR 武装链路真机全绿**。newmini(从零搭的包)里 `require('global')` 确实解析到了
固件原生模块,`mounted` 自动武装一次成功:

```
[HBTEST] global ready (cached)
[HBTEST] EM.on ocrCompleteChanged ok
[HBTEST] EM.on ocrStopChanged ok
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":0}
[HBTEST] setCurrentAppId ok
[HBTEST] armOcr ok attempt=0
# 固件侧回执:
[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...{"appid":"8001783248989431","scanMethod":0}
```

**关键修正**:早期真机点扫描报 `startAlmondMultiScan not a fn`,当时以为是 `require('global')`
没解析到原生模块。真相有两层:
1. **实际方案不用 `startAlmondMultiScan`**——被动监听 `global` 实例的
   `ocrCompleteChanged`/`ocrStopChanged` EventEmitter 就能拿文字(见 §1 修正表)。
2. **几十次抓不到 `[HBTEST]` 的真正根因是 `miniapp_cli start $APPID --index`**——
   `--index` 让 framework 去找不存在的 `--index.js`,页面在 mounted 前就崩。
   去掉 `--index` 后一次 mounted 成功。

**唯一还没抓到日志的**:`OCR TEXT` → MiMo 全链路(武装后需真机扫字触发,
扫字那次 app 被关没抓到,下次开着扫再确认)。

---

## 1. 已锁定的铁证(不用再查)

> ⚠️ 修正(2026-07-07):早期以 `startAlmondMultiScan` + `$falcon.on` 为核心的写法
> **实际未采用**。真机实证的落地方案是**被动监听 `global` 实例的
> `ocrCompleteChanged`/`ocrStopChanged` EventEmitter**(见本表末两行 ✅)。
> 下方字节码结论仍作为逆向证据保留,但不是最终实现路径。

| 结论 | 证据 | 采用 |
|---|---|---|
| `startAlmondMultiScan` 在 `libjsapi_export_core.so`,绑在 `global` 模块 `Global` 类**原型**上 | disasm @0xabd4c,与 `addUseOcrAppId`@0xac13c/`startScan`@0xac400/`notifyHeadCameraViewStatus`@0xac4cc 同批 `SetProtoMethod` | 否(改用被动监听) |
| 原版调用写法 = `new (require('global').Global)().startAlmondMultiScan(0/1)` | `globalManager-3d6cf71e.qdis`(156B) + `CommonUtils-d5f1dec5.qdis` `ocrScanModeSwitch` L452-472 | 否 |
| **抢占扫描通道的钥匙 = 先 `addUseOcrAppId(JSON.stringify(cfg))`** | `index-f0f95477.qdis` L2233-2306 | ✅ 真机回执确认 |
| 取文本字段 = `message.ocrResult` | `Message-d2bc183c.qdis` L5110-5117 getter | 部分(payload 实测直接是纯文本,兼容对象兜底) |
| home 首页 `ocrStopChanged` handler 只按 currentAppId 转发,自己不取文本 | `indexPage.qdis` L22651-22779 | — |
| libfalcon.so 是纯事件总线(`JQPublishObject::onSubscribe`),不含 OCR 字符串 | strings 全空 | — |
| OCR 事件名字符串在 179 个 qdis 里**一个都没有** | 全量 grep → 订阅/分发在原生侧,JS 仅 `$falcon.on` 订阅方 | — |
| ✅ **拿文字 = `global` 实例的 `ocrCompleteChanged.on(fn)`/`ocrStopChanged.on(fn)`**(EventEmitter,非 `$falcon.on`) | 真机日志 `EM.on ocrCompleteChanged ok` + payload 为纯文本字符串 | ✅ 采用 |
| ✅ **压制查词页 = `addUseOcrAppId({appid:自己,scanMethod:0/1})` + `setCurrentAppId(自己)`** | 真机日志 + `[YGlobalLookupWordModule][addUseOcrAppId]` 回执 | ✅ 采用 |
| ✅ **`require('global')` 从零 newmini 包可解析到原生模块** | 真机 `[HBTEST] global ready (cached)`,mounted armOcr attempt=0 | ✅ 采用 |

### addUseOcrAppId 配置对象结构(字节码实证)
```js
getGlobalManager().addUseOcrAppId(JSON.stringify({
  Appid: LittleP,                               // ← 功能枚举常量(字符串),非 miniapp 数字 appid
  ScanMethod: lineType=='multiple' ? MultiScan : SingleScan,
  StopSoundPlayerOnHeadButtonPressed: true,
  UseOcr: true,
  lineType: this.$ocrConfig.getLineType()
}))
```

### 正确落地顺序(真机采用版,已跑通)
```
mounted()
  → require('global') → new Global()              // 字面量 require;校验 addUseOcrAppId 存在才算就绪(非空壳)
  → global.ocrCompleteChanged.on(fn)              // EventEmitter,不是 $falcon.on!payload 直接是文本
  → global.ocrStopChanged.on(fn)
  → addUseOcrAppId(JSON.stringify({appid:自己数字appid, scanMethod:0/1}))  // 抢占;不注册会被系统查词截走
  → setCurrentAppId(自己数字appid)                // 压制系统查词页
  → (笔尖扫字) fn(text) → _extractOcrText → askQuestion(text)  // 喂现有 MiMo 问答
```
> 注:早期字节码推导的 `startAlmondMultiScan(0/1)` + `$falcon.on(...)` 写法**未采用**。
> 真机证明主动 `startAlmondMultiScan` 会报 `not a fn`,且文本通道是 global 实例的
> `ocrCompleteChanged/ocrStopChanged` EventEmitter(被动监听),`scanMethod` 通过
> `addUseOcrAppId` 的配置字段传(0=单行 1=多行),无需主动 start 扫描。

---

## 2. 唯一卡点 & 下一步(真机 dump)

**卡点已解决**(2026-07-07 真机确认):从零 newmini 包 `require('global')` **能**解析到
固件原生模块。mounted 里 `_armOcr` 一次成功(attempt=0),完整链路真机日志全绿:
```
[HBTEST] global ready (cached)
[HBTEST] EM.on ocrCompleteChanged ok
[HBTEST] EM.on ocrStopChanged ok
[HBTEST] addUseOcrAppId ok {"appid":"8001783248989431","scanMethod":0}
[YGlobalLookupWordModule] [addUseOcrAppId] ocrAppArray=...{"appid":"...","scanMethod":0}=   ← 固件回执
[HBTEST] setCurrentAppId ok
[HBTEST] armOcr ok attempt=0
```
之前一直没解决,是因为两个问题叠加,现都已排除:
1. **空壳问题**:mounted 太早时 `new Global()` 返回"空壳"(方法/事件全 undefined)。
   解法:`_ocrGlobalReady()` 校验 `addUseOcrAppId` 存在才缓存,否则 500ms 重试(最多 12 次)。
2. **`--index` 根因(最坑)**:`miniapp_cli start $APPID --index` 会让 framework 去找不存在的
   `--index.js`,报 `fpath(--index.js.bin) stat failed` + `ReferenceError: could not load
   module '--index.js'`,**页面在 mounted 之前就崩**,永远看不到 [HBTEST]。
   解法:启动命令**绝不带 --index**,`miniapp_cli start $APPID` 即可(deploy.sh 已修)。

**下一步(真机验证 OCR→MiMo 端到端)**:
```bash
cd D:/project/dictpen/system/reverse/newmini
./deploy.sh          # 构建+注入.so+install+start(已去 --index)
# 真机拿笔扫一行字(app 需在前台运行)
./deploy.sh log      # 看 [HBTEST] OCR TEXT → ask → RESP status=200
```
关注点:
- `[HBTEST] OCR TEXT from complete/stop => <文字>` — OCR 文本进来了
- 扫描时**系统查词页应不弹出**(抢占生效);若仍弹,说明 setCurrentAppId 压制没盖住
- `[HBTEST] RESP status=200` → MiMo 答复回来了

---

## 3. 部署脚本 deploy.sh(已就绪)

`newmini/deploy.sh`,把所有血泪坑固化:
- **绝不 kill miniapp**(整机重启),用 `miniapp_cli install` + `start` 重载
- **`miniapp_cli start` 绝不带 `--index`**(会崩在页面加载前,见 §2)
- 所有含设备路径的 adb 加 `MSYS_NO_PATHCONV=1`
- Node24 走 `aiot.js` shim
- 只用设备拉的 `device_langningchen.so`(890832B, md5 `e9b9aafeae3d9fd7cd8fbe71538920bf`)
- `do_log` 优先抓 `/userdata/applog/YD_PEN_APP.log`(console 输出落这里),
  兜底才找 `DictPen_*.log`

子命令:`build` / `install` / `start` / `verify` / `log` / `all`(默认)。
(2026-07-07 修:`do_start` 去 `--index`;`do_log` 改 `YD_PEN_APP.log`;`all` 去掉误判的 verify。)

---

## 4. 若原生模块没解析到(备选排查方向)

1. 对比完整小P clone(appid `8009900011112222`,扫描本来就能用)与 newmini 的
   packages.json 条目差异:`flag`、`category`、模块权限位。
2. 看 amr 产物头部 `.falcon_/index.js` 的 `# requires:` 有没有 `global`。
   目前构建日志会 warn `未找到模块 global,langningchen`——这是**预期**(原生模块),
   但要确认打包器有把 `global` 写进 requires 头,否则运行时 loader 不会去解析原生模块。
3. 极端手段:直接在完整小P clone 里改首页字节码接 MiMo(clone 扫描是好的),
   而不是从零包硬造扫描。取舍见下。

---

## 5. 两条路线的取舍(需用户拍板)

- **A. 继续修 newmini(从零包)**:界面干净、完全自主,但要攻克原生模块注入。
- **B. 改完整小P clone**:扫描/OCR/所有原生能力开箱即用(它是完整字节码),
  只需把首页问答后端换成 MiMo。工作量小但基于提取的专有字节码。

MiMo 联网问答在 newmini 上**已验证可用**(`[HBTEST] RESP status=200 … OK`)。
若只差扫描,B 路线最快;若要纯净自建,A 路线需先过原生模块这关。

---

## 6. 关键文件索引

| 用途 | 路径 |
|---|---|
| 主页面(含 onScan 探针) | `src/pages/index/index.vue` |
| 部署脚本 | `newmini/deploy.sh` |
| 设备 .so(唯一可用) | `newmini/device_langningchen.so` |
| 逆向全链路文档 | `../ANALYSIS.md` §6 |
| .so 反汇编工具 | `C:/Users/xusih/ocrdis_tool.py`(改 `_VA/_LEN` 或传 argv) |
| 核心库 | `../device/libjsapi_export_core.so` |
| 原版 disasm | `../disasm/*.qdis`(globalManager/CommonUtils/index-f0f95477/Message/indexPage) |
