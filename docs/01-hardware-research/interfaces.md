# 词典笔 硬件/软件接口全景 (2026-07-08)

> 研究人:Cursor AI。方法:root adb 只读侦察 + `strings` 静态分析(遵守铁律:只分析记录,不改原厂代码)。
> 配套:`DEVICE_RESEARCH_20260708.md`(整机架构)。本篇专攻**接口层**——硬件 I/O 与 falcon 服务协议。

---

## A. 硬件接口

### A.1 输入设备(`/dev/input/event0..9`)

| event | 名称 | 总线/驱动 | 用途 |
|---|---|---|---|
| event0 | `rk805 pwrkey` | i2c 0-0020 PMIC | **电源键**(rk805/rk817 pmic pwrkey) |
| event1 | `lcd_gamma` | dsi | LCD gamma(虚拟,非实体键) |
| event2 | `led_control` | platform | **指示灯控制**(通过 input 接口驱动 LED) |
| event3 | `gpio-keys` | gpio-keys | **实体功能键**(扫描/侧键,KEY bitmap bit≈38) |
| event4 | `sitronix_ts_spi` | spi0.0 | **触摸屏**(Sitronix,含多点 ABS) |
| event5 | `gsensor_wakeup` | i2c 1-0026 | G-sensor 敲击/唤醒中断 |
| event6 | `gsensor_xyz` | i2c 1-0026 | G-sensor 三轴加速度(ABS x/y/z) |
| event7 | `gsensor_orient` | i2c 1-0026 | G-sensor 方向(横竖/翻转) |
| event8 | `fake-keys` | 内核模块 `fake_keys` | **合成按键注入口**(虚拟设备,配合注入) |
| event9 | `Typec_Headphone` | i2c 0-0060 typec | **Type-C 耳机插拔检测**(SW 开关事件) |

- G-sensor 芯片 **DA267**(Miramems,内核模块 `gs_da267`,i2c 1-0026)。
- **抬笔/握持/霍尔感应** = **Azoteq IQS323**(电容感应,内核模块 `iqs323`,i2c),对应原生 `getLiftScanConfig`/`getHallDownState`。
- 注入按键两条路:①`miniapp_cli injectKey {keyCode}`(引擎级,推荐);②`fake-keys` 虚拟设备 + `send_event` 工具(内核级)。

### A.2 摄像头(双摄,MIPI-CSI → rkcif → rkisp ISP v2.5.0)

| 传感器 | 型号 | i2c | 角色 | 规格 |
|---|---|---|---|---|
| 后摄(笔尖) | **GalaxyCore GC08A8**(`gc08a8`) | 2-0031 | **笔尖扫描取像(OCR 图源)** | 8MP,配 **DW9714 VCM 自动对焦**(2-000c) |
| 前摄 | **SmartSens SC2356**(`sc2356`) | 5-0030 | AI 拍照/取景 | 2MP |

- V4L2 节点极多(video0-35):`rkcif_*`(CIF 采集)、`rkisp_mainpath/selfpath`(ISP 主/自路)、`rkisp-statistics`、`rkcif_scale_ch*`(缩放)。ISP 输出格式 NV12/NV16/UYVY 等。
- 用户态取像走 `CaptureFrame` 进程(pid 303,`runCapFrame`)+ rkaiq 3A(`rkaiq_3A_server`)。app 侧原生模块 `headCamera`。
- `/dev/dri`:card0/card1 + renderD128/129(Mali GPU 渲染节点)。视频编解码 `rk_vcodec`/`mpp_service`(`/dev/mpp_service`)、2D 加速 `/dev/rga`。

### A.3 音频(两块 ALSA 声卡)

- **card0 `rockchipaw883xx`**:AW883xx **智能功放**(i2c 1-0034),playback+capture(扬声器主通道)。sysfs 有 `spk_temp`/`cali_re`/`cali_f0`(喇叭温度/阻抗/谐振校准)。
- **card1 `rockchippdmrk817codec-adc`**:RK817 codec + **PDM 数字麦克风**(录音/ASR 输入,`ff830000.pdm`)。
- `/etc/asound.conf`:default = asym(播放`speaker`/录音`softvol_cap`),speexrate 重采样 48k,softvol 软音量。
- 工具:`arecord`/`aplay`/`amixer`/`alsamixer`/`sox`/`speexdec`/`mpg123`/`ffmpeg`/`gst-*`。蓝牙音频 `bluealsa`(a2dp-source/hfp-ag,自定义栈在 `/data/local/bluealsa_custom/`)。
- USB 音频驱动 `snd_usb_audio`(插 USB 声卡也支持)。

### A.4 电源 / 电池 / 屏

- **PMIC**:RK817/RK805(i2c 0-0020),含 pwrkey、regulator、rtc、clkout、charger、codec、battery 计量。
- 电池(`/sys/class/power_supply/battery`):设计容量 **1522 mAh**,当前 100%/**4.348V**,温度 28℃,状态 Full/Good。充电类型 ac(Mains)+ usb;当前 USB online(adb 供电中)。
- **Type-C**:AW35616 CC 逻辑 + HUSB311 tcpc + tcpm/tcpci(支持 DP alt-mode `typec_displayport`)。
- **背光**:`/sys/class/backlight/backlight`,0-255(对应原生 `getBrightness`=79);`bl_power` 4=灭。
- **LED**:无独立 `/sys/class/leds`(除 mmc),指示灯走 `led_control` input 设备(event2)。
- **热区**:`thermal_zone0` soc-thermal 33℃、`thermal_zone1` battery 28℃。
- **DVFS**:devfreq 有 `dmc`(内存)、`ff300000.npu`、`ff320000.gpu` 三个调频域。

### A.5 存储 / OTP / vendor 分区

- eMMC `mmcblk0`:p11 erofs 只读根(A 槽)、p12 ext4 `/userdata`(247M)、p13 ext4 `/userdisk`(51G),另有 A/B 冗余槽。
- **`vendor_storage`**:36 个 vendor_id(SN/WIFI_MAC/LAN_MAC/BT_MAC/DRM_KEY/PlayReady/Attention_KEY/HDCP 等)。`vendor_storage -r VENDOR_SN_ID` 可读。
- **`yd_misc_info_tool`**:有道自定义 OTP,20 个 YD_LINUX_*_ID(SN/MAC/DRM/PlayReady 等)。用法 `yd_misc_info_tool -r YD_LINUX_SN_ID`。
- HAL 层命令:`hal-{audio,battery,bt,camera,ccamera,gsensor,key,led,lte,motor,pedestal,press,rtc,screen,storage,wifi,quectel}` —— 完整硬件抽象命令集(可命令行直控各硬件)。

### A.6 内核模块(实体外设一览,`lsmod`)

`fake_keys`(按键注入)、`iqs323`(霍尔/电容感应)、`gs_da267`(G-sensor)、`dio4480`(耳机检测)、`sitronix_ts`(触摸)、`bes2600`+`mac80211`+`cfg80211`(WiFi)、`bluetooth`+`hci_uart`+`rfcomm`(蓝牙)、`gc08a8`+`dw9714`(后摄+对焦)、`rk_vcodec`(视频编解码)、`typec_aw35616`+`tcpci_husb311`+`tcpm`(Type-C)、`uvcvideo`+`snd_usb_audio`(USB 摄像头/声卡)、`usb_f_uvc`+`usb_f_mtp`+`usb_f_fs`(USB gadget:UVC/MTP/ADB)。
- i2c 总线:i2c-0(PMIC/typec)、i2c-1(gsensor/功放)、i2c-2(后摄+VCM)、i2c-5(前摄)。SPI:touch。

---

## B. 软件接口

### B.1 `miniapp_cli` 全命令(实测)

| 命令 | 作用 |
|---|---|
| `memoryApp` | 进程内存占用 |
| `trimImageCache` | 清图片缓存 |
| `debugApp {appid}` / `debugService {appid}` | 设调试目标(配合 memoryUsage/devtool) |
| `memoryUsage` / `memoryUsageGC` | QuickJS 内存(GC 前/后) |
| `dumpMemory` | 转储 QuickJS 快照到 `/tmp/httpdump.snapshot` |
| `install {amrPath}` | 安装 amr |
| `uninstall {appid}` | 卸载 |
| `start {appId} --{page}` | 启动 app(⚠️别传 --index) |
| **`startService {appId} {service}`** | **启动 app 的 falcon 服务**(关键!) |
| `capture {path}` | 截屏(此固件坏,DRM 噪声) |
| `captureFB {path}` | 截 fbdev |
| `beginMonkey` / `stopMonkey` | monkey 压测 |
| **`injectKey {keyCode}`** | **注入按键事件**(自动化) |
| `setRenderConfig {key} {value}` | 渲染配置 |

### B.2 启动链(init)

- BusyBox init → `/etc/init.d/rcS` → `S22-app-launcher` / `S50launcher`。守护进程全走 `guardian_run`(挂了自动重启)。
- **`runDictPen`**(UI 引擎启动脚本,关键逻辑):
  - `LD_LIBRARY_PATH=/oem/YoudaoDictPen/output/libs:...:/etc/miniapp/jsapis:/etc/miniapp/messageknife`。
  - core dump 开关:`/userdata/cfg/debug.cfg` 里 `save_core=1` → core 落 `/userdisk/corefile/core-%e-%p-%t`(**调试 miniapp 崩溃的金钥匙**)。
  - 日志:`/usr/bin/miniapp > /userdata/applog/DictPen_<时间>.log 2>&1`。
  - **崩溃看门狗**:miniapp 退出即重启;15s 内连崩计数,`app_crash_count>5` 且有 EXT4 错 → 清 `/userdata/miniapp/*` + `update_engine --misc=clear` + reboot。→ 解释了"疯狂崩溃会触发数据清理/切槽"。
  - `switchPartition` 在启动 miniapp 前跑(A/B 槽决策)。

### B.3 Falcon 服务协议(strings 提取,**重大**)

**架构**:服务运行在 `jsfm-service.js.bin` 上下文,该上下文有 `$falcon` 全局。服务类实现生命周期 `onCreate/onConnected/onCommand(action,params)/onDisconnected/onDestroy`,通过 `sendMessage(event,data)` 推事件、`$service_proxy`/`connect(falcon://.../svc)` 连别的服务。调用方(页面)经 `$service_proxy.sendCommand(falcon://appid/svc, action, params)` + `.on(event)`。
> ⚠️ 页面 scope 直接 `require('$service_proxy')` 会预加载崩白屏(见 SKILL §5.10);但**服务 scope 里 `$falcon` 天然可用**。自建 app 要复用系统服务,正解是**自己 ship 一个 service**(`miniapp_cli startService` 拉起),在服务上下文里连 falcon://。

**已解析服务命令表**(action = sendCommand 的动作名):

| 服务 | falcon URI | 关键命令(action) | 关键事件(Changed/Result) |
|---|---|---|---|
| **录音服务** | `falcon://8001670668055425/record-service` | startRecord/stopRecord、startCapt/stopCapt、**startSpeech**(ASR)、startSpeechAsrTrans/startSpeechXunfeiAsrTrans/startSpeechVipAsrTrans(语音翻译)、sendSpeechTextData、setSpeechParam、setThresholdScore、setUseYDOnlineASR/CAPT、getServiceState、getShortAsrOneTime | asrResultChanged、asrFollowResultChanged、speechResultChanged、wavFileSavedChanged/onRecordFileSaved、captResultChanged、wordScoreChanged、poemReciteResultChanged、genieAsrResultChanged/genieAsrQuestionChanged(语音助手唤醒)、modelLoadStateChanged |
| **历史记录** | `falcon://8080292157485624/history` | **addHistory**、startUploadHistory | (连 userCenter 取登录态) |
| **个人中心** | `falcon://8080282263329158/userCenter` | queryUserInfo、isLogin、userId/userName/userAvatarPath/userTag/userGender/userGradeKey/userGradeName/isAIPro | isLoginChanged、user*Changed、isAIProChanged |
| **单词本** | `falcon://8080212246010681/wordbook` | **addToWordBook**、deleteFromWordBook、loadItems、checkWord | addWordFinish、deleteWordFinish、checkWordFinish、loadItemsFinished |
| **播放器** | `falcon://8001650599023931/mediaPlayerService` | playMedia、playAlbum、seekPosition、setPlayBackRate、AB复读(setABRepeatA/B)、字幕(downloadSubtitle/getSubtitleContent)、收藏(addToFavorite)、倒计时、setPlayCycleMode | 大量 onNotifyPlay*/onSubtitle*/onPowerButtonPress |
| **视频播放器** | `falcon://8001661999525016/video-service` | startVideoPlayer | onVideoPlayerAudioTypeChanged |
| **拼读** | `falcon://8080262605498742/spell` | startWordSpell、getWordSpellVisible、showSystemWordSpellPage | spellFinished、richContentChanged |
| **应用商店** | `falcon://8001657592345846/appStore` | getAppStatus、getSystemAppList、addUpdatingApp、setAppUpdate、reportAppList、deleteUpdatingApp | appStoreResetFinished |
| **家长管控** | `falcon://8001671616562847/parentcontrol-service` | pullSceneList、uploadFeatureInfo、getModleControl、notifyParentControl | onOperationChanged、onAppStateChanged、onHasNewAppsPush |
| **有道云盘** | `falcon://8001667273038889/cloudDiskService` | selectDownloadTaskCount、getMediaResource | selectDownloadTaskCountFinish |
| **听力精选** | `falcon://8080232418330628/listeningService` | getMediaResource、getUsbMediaResource、initUsbMediaResource | downloader running 检测 |
| **设置** | `falcon://8080272425914438/settings` | getSettingsManager 系列 | — |

### B.4 IPC 总线补充

- Falcon 服务**不走标准 dbus**——`libjsapi_proxy.so` 里 `JQuick::startAppService` + `falcon::recordLibHandle` 表明是 falcon 引擎内部的 app-service 机制(经 `startAppService(name, params-map)` 拉起,服务间用 falcon:// URI 寻址)。
- system dbus 仅 bluez/bluealsa;session dbus 未启用;ubus 仅 uevent。
- 活探真实 payload:开 `runDictPen` 的 core dump,或 `strace -f -p <miniapp_pid>`(注意可能拖慢 UI,短时抓)。

---

## C. 对自建 app 的可行性结论(newmini 相关)

1. **持久化难题有正解**:自建 app **ship 一个自己的 service**(`services/xxx.js.bin`,`miniapp_cli startService` 拉起),在服务上下文用 `$falcon` 连系统 `history`/`wordbook` 服务落库;或服务上下文里做文件读写(服务 scope 能力比页面强)。比 execShell 落盘可靠。
2. **本机 ASR/语音翻译免费用**:连 `falcon://8001670668055425/record-service` 的 `startSpeech`/`startSpeechAsrTrans`,监听 `asrResultChanged`/`asrTransResultChanged` —— 这就是"语音提问"的官方通道(newmini asr.js 方向正确,只是要放到服务上下文)。
3. **OCR 取词**:record-service 的 `startCapt`/`captResultChanged`(capt=capture 取词)可能是笔尖取词结果通道,值得连通验证(配合 headCamera/CaptureFrame)。
4. **自动化**:`miniapp_cli injectKey` + `fake-keys` 可脚本化 UI 测试。

---

## D. 未做 / 边界

- Falcon 服务真实 payload 结构(sendCommand 的 params JSON 字段)未活取,只有 action/event 名(strings)。需 startService 后实连或 strace。
- 未运行任何写操作;设备状态未改;临时脚本已删。
- 未 RE 任何 .so 反汇编(仅 strings 级)。
