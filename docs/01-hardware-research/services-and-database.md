# Falcon 服务协议(反汇编级)+ 系统 SQLite 数据库 (2026-07-08)

> 研究人:Cursor AI。方法:root adb pull `.js.bin` → `reverse/tools/qjs_disasm.py` 反汇编 + 设备端 `sqlite3` 直查。
> 遵守铁律:只分析原厂字节码行为、记录协议,不改原厂代码。配套:`DEVICE_INTERFACES_20260708.md` §B.3(strings 级),本篇是**反汇编级精确协议 + 数据落盘真相**。

---

## 1. Falcon 服务的统一架构(反汇编实锤)

三个服务(history/record-service/wordbook)反汇编后,架构完全一致:

```
服务模块顶层:
  1. new (require('<native>').<Class>)()   // 在服务上下文 new 原生管理器
  2. class X extends $falcon.Service {      // $falcon.Service 基类
       onCreate(e)      // e = pm(package manager),监听 package 事件
       onConnected() / onDisconnected()
       onCommand(action, params, callback)  // 核心:动作分派
       onDestroy()
     }
```

- **服务是"薄转发层"**:`onCommand(action, params)` 基本就是 `manager[action].apply(manager, params)`。真正实现全在**原生 `.so`**(`require('history').History`、`require('record').Record`+`Capt`+`Speech`+`PoemRecite`、`require('wordbook')...`)——服务 ship 的 `libjsapi_*.so`/`libbusiness_*.so`。
- 事件回推:原生管理器的事件(如 `onRecordFileSaved`)在 onCreate 里 `.on()` 注册,再 `this.sendMessage(event, data)` 推给连接方。
- **`$falcon` 是服务上下文的全局**(`get_var $falcon; get_field Service`)。页面上下文没有——这就是为什么页面 require `$service_proxy` 崩、而服务里 `$falcon` 直接可用(SKILL §5.10)。
- 服务间互连:服务里也能 `new $service_proxy` 连别的 falcon:// 服务。例:history 服务 onCreate 时连 `falcon://8080282263329158/userCenter` 取登录态。

### 1.1 sendCommand 的两种 params 约定(反汇编确认,别混)

| 约定 | 服务 | 形态 | 例 |
|---|---|---|---|
| **数组**(位置参数) | history / wordbook / userCenter | `manager[action].apply(m, params)` → params 是数组 | `sendCommand('addHistory', [arg0, arg1, ...])` |
| **对象**(具名字段) | record-service 的 speech 类 | 读 `params.xxx` 字段 | `sendCommand('startSpeech', {anyThing, speechType, language, forceOffline}, cb)` |

### 1.2 record-service 完整 action 表(反汇编 onCommand 全 strict_eq 分支)

`falcon://8001670668055425/record-service`,`sendCommand(action, params, callback)`:

- 录音:`startRecord` / `stopRecord`(含 continuesave 变体)/ `saveAudioFileName`
- 取词(OCR-adjacent):`startCapt` / `stopCapt` / `getCaptServiceState` / `setUseYDOnlineCAPT` / `setThresholdScore` / `setAccent`
- **语音识别**:`startSpeech`(params 对象:`{anyThing, speechType, language, forceOffline}`,回调收 asr 结果)/ `stopSpeech` / `startSpeechService` / `stopSpeechService` / `getServiceState` / `getShortAsrOneTime`
- **语音翻译**:`startSpeechAsrTrans` / `startSpeechXunfeiAsrTrans`(讯飞)/ `startSpeechVipAsrTrans`(VIP)/ `setSpeechAsrTransParam`(`{toLanguage,...}`)/ `setSpeechXunfeiAsrTransParam`(`{fanyiStatus,...}`)/ `sendSpeechTextData` / `setUseYDOnlineASR` / `setSpeechParam` / `setSpeechInfo`
- 长/短服务态:`getLongServiceState` / `getAsrTransServiceState` / `getShortServiceState`
- 古诗背诵:`setPoemReciteAccent` / `setPoemReciteAppKeyAndSecret` / `startPoemRecite` / `stopPoemRecite`
- 语音唤醒(Genie):`startGenieSpeechForWake` / `stopGenieSpeechForWake` / `startRemoteWkp` / `stopRemoteWkp`
- 事件(sendMessage 推送):`asrResultChanged` `asrFollowResultChanged` `speechResultChanged` `asrTransResultChanged` `asrVipTransResultChanged` `asrXunfeiTransResultChanged` `longAsrResultChanged` `shortAsrResultChanged` `localAsrResultChanged` `captResultChanged` `wordScoreChanged` `badwordsSentChanged` `wavFileSavedChanged`/`onRecordFileSaved` `poemReciteResultChanged` `genieAsrResultChanged` `genieAsrQuestionChanged` `serviceStateChanged` `modelLoadStateChanged` 等。

`startSpeech` 反汇编要点:`Speech.start(params.anyThing, params.speechType, params.language||'', params.forceOffline||'false')` → 返回值传给 callback。

### 1.3 history / wordbook action 表

- **history** `falcon://8080292157485624/history`:`onCommand` 仅分派 **`addHistory`**(`History.addHistory.apply(History, params)`)。另有 60s 定时 `startUploadHistory`(登录态才上传云端)。native = `require('history').History`。
- **wordbook** `falcon://8080212246010681/wordbook`:`containsItem` / `addToWordBook` / `deleteFromWordBook` / `loadItems`(均 `manager[action].apply(m, params)`)/ `handleLoginStatusChanged`。事件 `addWordFinish`/`deleteWordFinish`/`checkWordFinish`/`loadItemsFinished`。
- **userCenter** `falcon://8080282263329158/userCenter`:`isLogin`/`queryUserInfo`/`logout`/`userId`/`userName`/`userAvatarPath`/`userTag`/`userPublisherKey`/`userGender`/`userIdentity`/`userGradeKey`/`userGradeName`/`isAIPro`,均 `sendCommand(name, '')` 拿返回。事件 `*Changed`。

---

## 2. 系统 SQLite 数据库(⚠️ 重大:持久化真相)

**`/userdisk/database/`** 是全系统的结构化数据落盘目录,**设备端 `sqlite3` 可直接读写**(root)。这才是官方 app 的持久化通道——不是 execShell、不是文件 JSON。

| 数据库 | 表 | 说明 |
|---|---|---|
| **history.db** | `table_history(word, translate, dict_type, src_lang, dst_lang, wordgroup_type, timestamp, uploaded)` PK(word,src_lang,dst_lang) | **查词/取词历史**(当前 534 条,全 dict_type=406)。timestamp 毫秒。uploaded=是否已同步云。 |
| **wordbook.db** | `table_wordbook_<userId>` / `table_syncInfo_<userId>` / `table_scanInfo_<userId>`(+ `_InvalidId` 未登录表) | **单词本**(当前用户 81 条)。字段含 example、item_state、sync_state。 |
| **translator.db** | `table_translator_<userId>(word, translate, src_lang, dst_lang, item_state, sync_state, timestamp, is_aipro)` | 翻译历史(整句翻译)。 |
| **studytimespan.db** | `table_study_timespan(user_id, date, timespan)` | 学习时长统计。 |
| **parentcontrol.db** | `table_parent_control` | 家长管控策略。 |
| **AncientPoems.db** | — | 古诗词库。 |
| **ledu.db** | — | 乐读/听力相关。 |

- **命名规律**:多用户表按 `<sanitized userId>` 分表(userId 去掉非字母数字),未登录落 `_InvalidId`。当前用户 `ursphoneyd7b1dc1e2b11e4a2a9163com`。
- **native 落盘链**:falcon 服务 `addHistory`/`addToWordBook` → 原生 `.so` 管理器 → 这些 sqlite 库。即"页面 → $service_proxy → 服务 → native → sqlite"。

---

## 3. 对自研 app 的最终结论(newmini 持久化 & 复用)

**持久化难题彻底解决,三条路按可靠性排序**:

1. **(最简/仅本机)直接用 sqlite**:自研 app ship 一个 service,在服务上下文 `require` 一个 sqlite 能力或经原生落 `/userdisk/database/自建.db`。或研究阶段直接 root adb `sqlite3` 建库读写。⚠️ 别直接写官方 history.db/wordbook.db 的表(schema 私有 + 云同步会覆盖 + 触碰用户数据),自研数据用自己的库。
2. **(复用官方能力)连 falcon 服务**:自研 app ship service → 服务里 `new $service_proxy` → `connect('falcon://8080292157485624/history')` → `sendCommand('addHistory', [数组参数])`。写进官方历史(会显示在系统历史里,且随云同步)。同理 `wordbook` 加生词、`record-service` 做 ASR/语音翻译。
3. **(旧方案,已知不可靠)** execShell + JSON 文件:`global.execShell` 只返回布尔读不回(SKILL §5.13),放弃。

**语音提问(ASR)正解**:自研 service 连 `record-service`,`sendCommand('startSpeech', {anyThing, speechType, language, forceOffline:'false'}, cb)`,监听 `asrResultChanged`。newmini 的 asr.js 逻辑对,只是**必须放到服务上下文**(页面 scope require `$service_proxy` 崩)。

**关键待验证**:自研 app 能否成功 ship 并 `startService` 一个自定义 falcon 服务(第三方 appid 的服务是否被 falcon 引擎接受注册)。这是打通 1/2 两条路的唯一前置。→ 下一步应做最小验证:给 newmini/probeapp 加一个 `services/test-service.js.bin`,`miniapp_cli startService <appid> test-service`,看服务上下文里 `$falcon`/`$service_proxy` 是否可用、能否连上 history 服务。

---

## 4. 边界

- 未运行任何写操作,未改设备状态与任何数据库,临时脚本已删。
- 反汇编仅用于理解协议(action/event/param 形状),未修改任何原厂 `.js.bin`/`.so`。
- 服务能否被第三方 startService 成功注册——**未验证**(下一步)。
- 本地保留反汇编产物于 `reverse/svc_dump/*.qdis`(分析参考)。
