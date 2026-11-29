# ADB 设备完整研究报告

> 生成时间:2026-07-05
> 采集方式:`adb shell` 系列命令(设备处于 root 权限)
> 采集深度:硬件 / 系统 / 分区 / 进程 / 服务 / 网络 / 内核模块 / 外设 / 应用 / 数据库 / 日志 / 配置 全维度

---

## 一、设备概览

| 项目 | 内容 |
|------|------|
| 设备类型 | **网易有道词典笔**(Youdao Dictionary Pen) |
| 主机名 | `YoudaoDictionaryPen-244` |
| ADB 序列号 | `MF53000010611244` |
| 产品型号(内部) | **Y02-1** |
| SKU | `OVERHEAD_Y02-1_SKU_CHN_PLUS`(OVERHEAD=顶置摄像头结构,CHN 国行,PLUS 版) |
| 运行权限 | `uid=0(root)`(完全 root) |
| 电池状态 | 35%,充电中(电压 3.888V,充电电流档 1500mA) |
| 运行时长 | 采集时开机约 7 分钟 |

> 注意:`adb devices` 显示的 `model:Nexus_4 / device:mako` 是伪造/占位的 USB 描述符,并非真实机型。真实机型通过设备树 `Rockchip RK3562 Y02-1 LP4 V10 Board` 和 SKU 确认为有道词典笔 Y02-1(顶置摄像头 PLUS 版,对应零售型号 X 系列扫描翻译笔)。

---

## 二、硬件规格

| 部件 | 规格 |
|------|------|
| SoC | **Rockchip RK3562**(rockchip,rk3562-y02-1-v10 board) |
| CPU | 4 × ARM Cortex-A53(CPU part 0xd03,ARMv8-A aarch64) |
| CPU 频率 | 当前 408 MHz / 最高 1416 MHz(约 1.4 GHz) |
| GPU | **ARM Mali-G52**(1 core,r1p0) |
| NPU | 内置(devfreq 节点 `ff300000.npu`) |
| 内存 | **1 GB**(MemTotal ≈ 1015 MB) |
| 存储 | eMMC 约 **58 GB**(mmcblk0,61079552 KB) |
| 温度 | 热区约 30–32 ℃ |
| 电源管理 | RK817 / RK805 PMIC |
| 音频功放 | Aw883xx(智能功放) |
| 序列号(SoC) | `97c5317e192fe6ed` |

### 输入 / 传感器设备
经 I2C 总线核实的实际芯片型号:
- `sitronix_ts_spi` —— 触摸屏(SPI 接口,Sitronix 触控 IC)
- **`gs_mir3da`**(I2C bus1 @0x26)—— MiraMEMS 三轴重力/加速度传感器(提供 `gsensor_xyz/orient/wakeup` 事件,内核模块名 `gs_da267`)
- **`cs_press`**(I2C bus0 @0x50)—— 压感/按压传感器(扫描触发键的压力检测)
- `iqs323`(内核模块)—— Azoteq 电容感应(接近/触摸)
- `gpio-keys` / `rk805 pwrkey` —— 物理按键、电源键
- `dio4480` / `Typec_Headphone` —— 耳机插入检测
- `lcd_gamma` / `led_control` —— 屏幕伽马、LED 控制

### 无线连接
| 模块 | 信息 |
|------|------|
| Wi-Fi/BT 芯片 | **BES2600**(恒玄,SDIO 接口,内核模块 `bes2600`)集成 Wi-Fi + 蓝牙 |
| Wi-Fi | `wlan0`,MAC `60:7D:09:C5:38:FD`,已连接局域网 IP `192.168.110.85`,信号 link 57 / level -53dBm |
| 蓝牙 | `hci0`(UART/hci_uart 接口),BD 地址 `44:33:CB:04:A8:3A`,当前 DOWN;已配对 1 个设备 |
| 协议栈 | BlueZ(`bluetoothd`)+ BlueALSA(蓝牙音频),支持 RFCOMM |

### 摄像头 / 影像系统(核心扫描能力,**双摄**)
经 V4L2 subdev 与 I2C 总线核实,设备有两颗独立摄像头传感器:

| 摄像头 | 传感器 | 位置 | 说明 |
|--------|--------|------|------|
| 后摄(主扫描) | **GC08A8**(格科微 800 万像素) | I2C bus2 @0x31,`m01_b_gc08a8` | 高清扫描/拍照,配 DW9714 对焦马达 |
| 前摄 | **SC2356**(思特威 200 万像素) | I2C bus5 @0x30,`m00_f_sc2356` | 扫描取词主用(日志中 640x360@75 取帧) |

| 部件 | 规格 |
|------|------|
| 对焦马达 | **DW9714**(VCM 音圈马达,I2C bus2 @0x0c,配后摄) |
| ISP | Rockchip RKISP(`rkisp`,含 `rkaiq_3A_server` 3A 自动曝光/对焦/白平衡进程) |
| MIPI CSI | `rockchip-mipi-csi2` + CSI2 D-PHY(dphy0/dphy3) |
| CIF 接口 | RKCIF MIPI-LVDS(双路 `rkcif-mipi-lvds` / `rkcif-mipi-lvds2`,对应双摄) |
| 视频节点 | `/dev/video0`~`/dev/video35`(36 个 V4L2 节点)+ `/dev/media0`~`media3` |
| UVC 支持 | `uvcvideo` / `gspca_main`(可作 USB 摄像头) |
| 硬件编解码 | `rk_vcodec`(RK 视频编解码),`rkvdec2`(解码器) |
| 图形加速 | RGA2(2D 图形加速,`irq/43-rga2`) |

> 扫描流程(据 `CaptureFrame` 日志):按键触发 → 读闪存标定参数 → 传感器裁剪窗口(sensor_crop)→ V4L2 取帧(约 75–93 FPS)→ 送 OCR。抬笔扫描(`raise_pen_scan_en=1`)由物理按键 press/release 界定扫描区间。

### 音频系统
| 部件 | 规格 |
|------|------|
| 声卡 0 | `rockchip-aw883xx`(AW883xx 智能功放,playback + capture) |
| 声卡 1 | `rockchip-pdm-rk817codec-adc`(RK817 codec PDM 数字麦克风采集) |
| 麦克风阵列 | 支持波束成形(配置文件 `bf.bin`,库 `libbf.so` / `libyoudao_afe_lim.so`) |
| USB 音频 | `snd_usb_audio` / `snd_usbmidi`(支持 USB 声卡/MIDI) |

### 电源与充电
| 部件 | 规格 |
|------|------|
| PMIC | RK817(电源管理)+ RK805(辅助/电源键) |
| 电池监控 | `rk817-battery`(实时记录 `rk817_battery.log`) |
| Type-C | AW35616(Type-C 控制)+ HUSB311(TCPC)+ DisplayPort Alt Mode |
| 充电档位 | CHRG_CUR 1500mA |

---

## 三、操作系统与固件

| 项目 | 内容 |
|------|------|
| 系统 | **Buildroot 2021.11**(非 Android) |
| 内核 | Linux **5.10.160** aarch64,编译于 2026-05-29 |
| 内核配置 | `rk3562_linux_y02-1_defconfig` |
| 用户空间 | GNU/Linux + BusyBox(`/bin`、`/sbin` 均软链到 `usr`) |
| APP 版本 | **DictPen_APP 4.34.0** |
| 固件构建 | `Tue Jun 2 20:36:38 CST 2026`(Jenkins CI 构建,`root@jenkins-2`) |
| SDK 来源 | `RK3562-SDK/buildroot`,工程 `Y02-1_Package` |
| 激活时间戳 | `1758354477000`(约 2025-09-20) |

### 代码仓库(来自 /manifest.xml)
- Git 服务器:`http://10.238.21.155:13400/`(内部 Gerrit,remote 名 `smart-hw`)
- 发布分支:`dictpen_release_4.34.0`
- 前端框架:**aiot-vue-cli**(Vue 技术栈)+ `yd-gui-core` + `yd-miniapp`(小程序框架)
- 大量第三方与自研 App 子工程(见下文应用清单)

---

## 四、启动流程与系统服务

### 启动方式
- init 系统:**BusyBox init**(`/etc/inittab`),非 systemd
- 登录:`::respawn:-/bin/login`(串口/控制台登录)
- 启动脚本目录:`/etc/init.d/`,按 `S<优先级>` 顺序执行

### 开机自启脚本(按执行顺序)
| 脚本 | 作用 |
|------|------|
| `S01DisableDebugUart` | 关闭调试串口(量产安全) |
| `S01systeminit` | 系统初始化 |
| `S10async_commit.sh` | 异步提交(OTA/文件系统) |
| `S20blocklink` | 块设备链接 |
| `S21mountall.sh` | 挂载所有分区 |
| `S22-app-launcher` / `S50launcher` | **应用启动器** |
| `S22syslogd` / `S23klogd` | 系统/内核日志 |
| `S23sysctl` | 内核参数 |
| `S40load_modules` | 加载内核模块 |
| `S41dhcpcd` | DHCP 客户端 |
| `S49ntp` | 时间同步 |
| `S51meta_check` | 元数据校验 |
| `S80dnsmasq` | DNS 缓存 |
| `S99-auto-reboot` | 自动重启守护 |
| `S99collect_panic` | 崩溃 panic 收集 |
| `S99crond` | 定时任务 |
| `S99input-event-daemon` | 输入事件守护(按键映射) |

### 守护进程架构(guardian_run)
系统采用 **guardian_run 看门狗** 模式:每个关键服务由独立 `guardian_run` 进程拉起并监控,崩溃自动重启。受监控服务包括:
- `runDictPen` → 词典笔主程序(经 miniapp 运行)
- `runCapFrame` → `CaptureFrame`(摄像头取帧,扫描核心)
- `runSoundPlayer` / `runSoundRecord` → 音频播放/录音
- `runSysconfigMgr` → `sysconfig-manager`(系统配置)
- `runWpas` / `runWifiMgr` → Wi-Fi
- `runBluez` / `runBlueAlsa` / `runBtMgr` → 蓝牙
- `runOtaMgr` → `ota_mgr`(OTA 升级)
- `run_uevent_moni` / `run_input_event` → 硬件事件

### 系统总线
- **ubus**(`ubusd`,OpenWrt 风格微总线)—— 进程间轻量 RPC
- **D-Bus**(`dbus-daemon`,配置 `yd_dbus_session.conf`)—— 进程间通信

---

## 五、内核模块清单

系统以模块化方式加载驱动(`/proc/modules`),共约 50 个模块:

| 类别 | 模块 |
|------|------|
| 无线 | `bes2600`、`mac80211`、`cfg80211`、`libarc4`、`rfkill_rk`、`rfkill` |
| 蓝牙 | `bluetooth`、`hci_uart`、`rfcomm` |
| 摄像头/影像 | `gc08a8`(主摄)、`dw9714`(马达)、`rk_vcodec`(编解码)、`uvcvideo`、`gspca_main` |
| USB | `dwc3`、`dwc3_of_simple`、`xhci_hcd`、`xhci_plat_hcd`、`usbcore`、`usbhid`、`usbmon`、`usb_device_notify` |
| USB Gadget | `libcomposite`、`udc_core`、`usb_f_mtp`(MTP)、`usb_f_uvc`(UVC摄像头)、`usb_f_fs`(FunctionFS) |
| Type-C | `typec`、`typec_aw35616`、`tcpci`、`tcpci_husb311`、`tcpci_core_cc`、`tcpm`、`typec_displayport`、`roles` |
| 音频 | `snd_usb_audio`、`snd_usbmidi_lib`、`snd_seq_midi`、`snd_rawmidi`、`snd_hwdep` |
| 触摸/传感 | `sitronix_ts`(触摸屏)、`gs_da267`(重力传感器)、`iqs323`(接近/触摸感应)、`fake_keys`、`dio4480`(耳机检测) |

> USB Gadget 同时提供 **MTP(文件传输)** 与 **UVC(可当摄像头输出)** 两种模式;当前 gadget 状态 `CONFIGURED`(rockchip)。

---

## 六、网络配置

| 项目 | 内容 |
|------|------|
| 网关 | `192.168.110.1`(默认路由经 wlan0) |
| 本机 IP | `192.168.110.85/24` |
| DNS | 192.168.110.1、223.5.5.5、223.6.6.6(阿里)、114.114.114.114、8.8.8.8(Google) |
| DHCP | dhcpcd 分配,domain `lan` |
| DNS 缓存 | 本地 dnsmasq(监听 :53) |

### 本地监听端口(/proc/net/tcp)
| 端口 | 说明 |
|------|------|
| `13AD` = 5037 | ADB server(127.0.0.1) |
| `15B3` = 5555 | ADB over TCP |
| `0035` = 53 | dnsmasq DNS |
| `245B` = 9307 | 内部服务端口 |

> 有若干到本机的已建立连接(状态 06=TIME_WAIT / 01=ESTABLISHED),主要为本地服务间通信及 ADB。

---

## 七、分区与存储布局

```
/dev/mmcblk0p11  →  /            erofs 只读(rootfs,约 2.6G,已满 100%)
/dev/mmcblk0p12  →  /userdata    ext4 读写(247M,系统数据)
/dev/mmcblk0p13  →  /userdisk    ext4 读写(51G,用户主存储,已用 36%)
```

| 分区 | 大小 | 用途 |
|------|------|------|
| p6–p9 | 小分区 | uboot / trust / misc / 引导相关 |
| p10、p11 | 各 3 GB | 双系统槽(A/B rootfs,erofs 只读) |
| p12 | 256 MB | userdata 系统数据 |
| p13 | 约 52 GB | userdisk 用户数据主分区 |

关键目录说明:
- `/oem/YoudaoDictPen/output` —— **主程序目录**(核心业务二进制)
- `/userdata` —— 系统级配置、日志、库
- `/userdisk` —— 用户数据(图片、录音、数据库、小程序)
- rootfs 只读(erofs),保证系统完整性;可写数据全部落在 userdata/userdisk。

---

## 八、核心应用架构

### 主程序二进制(`/oem/YoudaoDictPen/output`)
| 程序 | 大小 | 职责 |
|------|------|------|
| `ResourceManager` | 219 KB | 资源管理 |
| `SoundPlayer` | 399 KB | 音频播放 |
| `SoundRecord` | 424 KB | 录音 |
| `asr/` | 目录 | 语音识别(Automatic Speech Recognition) |
| `nmt/` | 目录 | 神经机器翻译(Neural Machine Translation) |
| `ocr/` | 目录 | 光学字符识别(扫描笔核心功能) |
| `tts/` | 目录 | 语音合成(Text-To-Speech) |
| `localdict` → | 软链 | 本地词典(`/userdisk/uresource/localdict`) |
| `localsound` → | 软链 | 本地发音(`/userdisk/uresource/localsound`) |

### 运行中的关键进程
- `guardian_run` —— **看门狗守护进程**,负责拉起并监控业务进程
- `runDictPen` —— 词典笔主应用启动脚本
- `miniapp`(PID 295,CPU 累计 1:11)—— 小程序运行时,资源占用最高的业务进程
- `SoundPlayer` / `SoundRecord` —— 音频播放与录音服务
- `ota_mgr`(RSS ≈ 9.7 MB)—— OTA 升级管理,内存占用最高
- `wpa_supplicant` / `wifi-manager` —— Wi-Fi 管理
- `bt-manager` / `bluetoothd` / `bluealsa` —— 蓝牙及蓝牙音频
- `mtp-server` —— MTP 文件传输(连接电脑当 U 盘)
- `input_subsytem_` —— 输入子系统
- `watch_ntpd.sh` —— 时间同步守护

> 架构特点:采用 **guardian 守护 + 多独立进程** 模式,业务(词典主程序、播放、录音、小程序)拆分为独立进程,由 guardian 监控重启,提高稳定性。miniapp 进程内存占用最高(RSS 约 378MB),是 UI 与业务主体。

### 关键共享库(`/oem/YoudaoDictPen/output/libs`)
| 库 | 用途 |
|------|------|
| `librknnrt.so` | **Rockchip RKNN 运行时**(NPU 推理核心) |
| `libyocr.so` | 有道 OCR 引擎 |
| `libyasr2.so` | 有道 ASR 语音识别 |
| `libytts.so` | 有道 TTS 语音合成 |
| `libmini-nmt.so` / `libmini-llm.so` | 端侧机器翻译 / 小型大语言模型 |
| `libqwen2translate.so` | **通义千问 Qwen2 端侧翻译模型** |
| `libopencv_*.so.3.4.3` | OpenCV 3.4.3(图像处理:core/imgproc/imgcodecs/objdetect) |
| `libYoudaoStitch.so` | 图像拼接(长句/整行扫描拼接) |
| `libfuzzy_search.so` | 模糊搜索 |
| `libopencc.so` | 中文简繁转换 |
| `libcpr.so` | C++ HTTP 请求库 |
| `libyddal_*.so` | 有道设备抽象层(DAL:db/nmt/dict/ipc/log/business 等一整套) |
| `libyoudao_player_lim.so` / `libyoudao_afe_lim.so` | 播放器 / 音频前端(AFE 降噪) |
| `cacert.pem` | HTTPS CA 根证书 |

### 端侧 AI 模型资产
**OCR 模型**(`/output/ocr`,全部为 `.rknn.encrypt` 加密 NPU 模型):
- 文本检测:`y02_1-detect-v1.0.12-rk3562-single-channel`
- 文本识别:`y02_1-rec-32x{320,640,1280}` 多分辨率 + `rec-flow` 流式识别系列
- 公式识别:`y02_1-formula_det-v9.0.1.0` + `formula_cnn_v1.1.6`(数学公式)
- 段落分析:`y02_1-parag-fp16`、`torn-line`(断行处理)
- 传统模型:`cascade_0507.xml`(级联分类器)、笔画表 `stroke_table.txt`

**ASR 模型**(`/output/asr`):
- 中英混合识别:`cn6en4_common6_dictpen2_aladdin2_...4gram.bin`(4-gram 语言模型)
- 声学:`cnn.onnx` + `cnnblock`(model.model/param)+ `model-weight.npz`

**TTS 模型**(`/output/tts/Fontsyd/model`,RKNN NPU 量化):支持 4 语言 6 发音人
- 中文:`cn_youxiaopi`(有小皮)、`cn_youxiaoqin`(有小琴)
- 英文:`en_youxiaokai`(有小凯)、`en_youxiaoke`(有小可)
- 日文:`jp_youxiaoying`(有小樱)
- 韩文:`ko_youxiaoshan`(有小善)
- 结构:编码器 `am_enc`(int8,多长度 64/192/512)+ 解码器 `am_dec`(int8,256)+ 声码器 `voc`/`npu_voc`(fp16,24kHz)

**NMT 翻译模型**(`/output/nmt`):
- Transformer:中↔英(c2e/e2c)、中↔日(c2j/j2c)、中↔韩(c2k/k2c)
- 另含 `llmModel`(端侧大模型翻译)

---

## 九、用户数据

### 已登录用户信息(`/userdata/DictPenData`)
| 字段 | 值 |
|------|------|
| 用户名 | `知识pro` |
| 性别 | `1` |
| 标签 | `learner_senior_one`(高一学生) |
| 当前教材 | 人教版高中英语(高中1年级,2588 词) |

### 用户数据统计(`/userdisk`)
- `Pictures/` —— **327** 张图片(扫描/拍照记录)
- `record/` —— **551** 个录音文件
- `Favorite/` —— 收藏(私有权限 700)
- `Music/` —— 音乐
- `FailedOcr_autoUpload/` —— OCR 失败自动上传缓存
- `corefile/` —— 崩溃 core dump(存在崩溃记录,值得关注)

### 数据库(`/userdisk/database`,均为 SQLite3)
| 数据库 | 大小 | 表结构 / 内容 |
|--------|------|------|
| `history.db` | 344 KB | `table_history`(word/translate/dict_type/src_lang/dst_lang/timestamp/uploaded),**534 条查词记录** |
| `wordbook.db` | 290 KB | 按账号分表 `table_wordbook_urs...`,**81 个收藏单词** + scanInfo/syncInfo |
| `AncientPoems.db` | 53 KB | `table_collect`/`table_grade`/`table_history`(古诗词收藏/评分/历史,按账号分表) |
| `translator.db` | 36 KB | `table_translator`/`table_syncInfo`(翻译记录,按账号分表) |
| `parentcontrol.db` | 20 KB | `table_parent_control`(user_id/sceneId/sceneName/status/sceneData/appid),**51 条家长控制场景** |
| `studytimespan.db` | 12 KB | `table_study_timespan`(user_id/date/timespan),1 条学习时长记录 |
| `ledu.db` | 12 KB | `table_history`(乐读历史) |

> 账号标识:`ursphoneyd7b1dc1e2b11e4a2a9163com`(有道账号 URS),另有 `InvalidId` 表用于未登录状态。

---

## 十、存储占用全景(从大到小)

### 顶层目录占用
| 目录 | 占用 | 说明 |
|------|------|------|
| `/userdisk` | **18 GB** | 用户数据主分区(52GB,用户内容+资源) |
| `/oem` | 2.1 GB | 主程序 + AI 模型 |
| `/usr` | 281 MB | 系统程序库 |
| `/userdata` | 161 MB | 系统数据/日志/配置 |
| `/rockchip-test` | 8.8 MB | RK 出厂测试脚本 |
| `/system` | 4.5 MB | 系统 etc/lib |
| `/opt` | 1.1 MB | unixbench 跑分工具 |

### /userdisk 拆解(18GB)
| 子目录 | 占用 | 内容 |
|--------|------|------|
| `Music` | **7.6 GB** | 音乐+教材音频(见下) |
| `secondary` | **4.9 GB** | 内置小程序及其资源包 |
| `uresource` | **3.7 GB** | 本地词典(1.9G)+ 本地发音(1.9G) |
| `swap` | 1.1 GB | `swap.file`(1GB 交换文件,当前 Used=0) |
| `Pictures` | 82 MB | 扫描/拍照图(327 张,IMG_日期命名) |
| `record` | 18 MB | 录音(551 段,`CloudNote*.wav` 云笔记录音) |
| `miniapp` | 3.5 MB | 下载小程序 |
| `database` | 768 KB | 7 个 SQLite 库 |

### Music 拆解(7.6GB)
| 目录 | 占用 |
|------|------|
| `轻音乐` | 7.0 GB(占设备最大单一内容) |
| `新人教版高中英语教材音频` | 590 MB |
| `馆长` | 39 MB |

### /oem 主程序拆解(2.1GB,全是端侧 AI 模型)
| 模块 | 占用 |
|------|------|
| `nmt`(翻译) | **646 MB** |
| `tts`(合成) | 405 MB |
| `ocr`(识别) | 145 MB |
| `asr`(语音) | 73 MB |
| `libs`(共享库) | 62 MB |

**NMT 翻译模型细分(646MB)**:
- `llmModel`(端侧大模型)**263 MB** —— 最大单一 AI 模型
- 中韩 k2c/c2k 各 ~70 MB、中日 j2c/c2j 各 ~65 MB、中英 e2c/c2e 各 ~57 MB

### 全盘最大文件 TOP(从大到小,单位约 MB)
| 大小 | 文件 |
|------|------|
| 1064 MB | `/userdisk/Music/轻音乐/【绝对静止】.../7 - 【10小时】ADHD 强制格式化...m4a` |
| 1024 MB | `/userdisk/swap/swap.file`(交换文件) |
| 925 MB | `/userdisk/Music/轻音乐/.../10 - 【10小时】轻拍入梦...m4a` |
| 818 MB | `/userdisk/Music/轻音乐/.../8 - 【ADHD】...作弊码 10小时...m4a` |
| 575 MB | `/userdisk/Music/轻音乐/.../6 - 【10小时】ADHD 强制关机...m4a` |
| 543 MB | `/userdisk/Music/轻音乐/.../9 - 【10小时】进入深层心流...m4a` |
| 489 MB | `/userdisk/uresource/localsound/dictpen-uk-voiceV2.dat`(英式发音) |
| 481 MB | `/userdisk/uresource/localsound/dictpen-us-voiceV2.dat`(美式发音) |
| 391 MB | `/userdisk/uresource/localsound/dictpen-oxfordAdvance-nine-word-voiceV2.dat` |
| 260 MB | `/oem/.../nmt/llmModel/model.npz`(端侧大模型权重) |
| 245 MB | `/userdisk/uresource/localdict/dictpen-not-common-strokes2V2.dat`(生僻字笔顺) |
| 240 MB | `.../pkg/8001677746544702/multidisciplinaryImgV2.dat`(多学科知识图) |
| 191 MB | `dictpen-not-common-strokes1V2.dat` |
| 162 MB | `dictpen-kid-pinyin-voiceV2.dat` / `dictpen-blng-sentenceV2.dat` |
| 151 MB | `dictpen-dict-ecV2.dat`(英汉词典) |
| 142 MB | `dictpen-common-strokesV2.dat` / `dictpen-multiPhone-voiceV2.dat` |

> 排名前 6 的大文件里,5 个是用户自己拷入的"轻音乐"(单个 10 小时 m4a 白噪音/助眠音频,来源 B 站"TheGreatStill",2026-01-31 导入)。系统自带资产中最大的是英式/美式真人发音库(各约 0.5GB)和端侧大模型权重(260MB)。

### 文件类型分布(`/userdisk` + `/oem`,按数量)
| 数量 | 类型 | 说明 |
|------|------|------|
| 15234 | `.png` | 界面/词典配图/笔顺图 |
| 7204 | `.mp3` | 发音/教材音频 |
| 3492 | `.JPG` | 用户扫描/拍照 |
| 2215 | `.bin` | 模型/资源二进制 |
| 555 | `.wav` | 录音(云笔记) |
| 466 | `.json` | 配置/元数据 |
| 305 | `.lrc` | 歌词/字幕(教材同步) |
| 131 | `.dat` | 词典数据包 |
| 103 | `.so` | 共享库 |
| 102 | `.dic` | 词典索引 |
| 38 / 37 | `.m4a` / `.amr` | 音乐 / 预置小程序包 |
| 32 / 30 | `.ttf` / `.rknn` | 字体 / NPU 模型 |
| 30 | `.mp4` | 视频(教辅) |
| 24 | `.db` | SQLite 数据库 |

---

## 十一、内置小程序完整清单(按 DB 识别功能)

`/userdisk/secondary/miniapp/data/mini_app/pkg/` 下各包按内部数据库/目录识别出的功能(**从大到小**):

| 包 ID | 占用 | 功能 |
|-------|------|------|
| 8080232418330628 | 2.1 GB | **听力**(listening.db,interTextbook 教材听力音频) |
| 8080212335092787 | 1.2 GB | **教材**(textbook.db,TextBook 点读教材) |
| 8001707294117702 | 459 MB | **视频辅导/拍照答疑**(videoTutor + ocr_images + spliced_images) |
| 8001677746544702 | 261 MB | **多学科知识**(multidisciplinary.db + 图/视频 dat) |
| 8001712908385557 | 176 MB | 资源包(数据待载) |
| 8080282888534774 | 150 MB | 资源包 |
| 8001660789649766 | 128 MB | **语文**(chinese_book.db,ChineseBook) |
| 8001679380845889 | 98 MB | **听写**(dictation.db,Dictation) |
| 8001667273038889 | 81 MB | **云盘**(clouddisk.db) |
| 8001656491465980 | 27 MB | **草稿/笔记**(draft.db) |
| 8001736586947101 | 22 MB | 资源包 |
| 8001732611320145 | 21 MB | **新教材**(newtextbook.db,NewTextBook) |
| 8001699004677776 | 21 MB | 相机应用(camera) |
| 8001718963156066 | 20 MB | **相册**(photo-album.db) |
| 8001649731775833 | 20 MB | **云音乐**(cloudmusic.db) |
| 8001733817189797 | 17 MB | 图片应用(存 34 张 IMG,拍照答疑历史) |
| 8001673244388308 | 17 MB | **学习小组**(studygroup.db) |
| 8080272425914438 | 16 MB | **词典**(dicts.db,教材词书) |
| 8080212680903142 | 16 MB | 图片应用(存 54 张 IMG,拍照历史) |

其他已识别库:`reciter.db`(背单词)、`record.db`(录音)、`media_player.db`(媒体播放)、`classnote.db`(课堂笔记)、`baidu_yunpan_*.db`(百度云盘)。

> 图片命名规律:`IMG_<日期>_<时间>_<毫秒>_1_<设备SN>.JPG`,时间跨度 2025-09 至 2026-07。

---

## 十二、系统程序工具(`/usr/bin`,789 个)

有道业务相关关键可执行/脚本:
- **主控**:`guardian_run`(看门狗)、`runDictPen`、`miniapp` / `miniapp_cli`(小程序运行时)、`sysconfig-manager`
- **扫描影像**:`CaptureFrame`、`runCapFrame`、`runCapTools`、`cap_raw_img.sh`
- **音频**:`runSoundPlayer` / `runSoundRecord`、`runResourceManager`
- **OTA**:`ota_mgr`、`ota_download`、`check_ota_space`、`check_ota_version`、`ota_hal_test`
- **Wi-Fi/BT**:`wifi-manager`、`bt-manager`、`hal-wifi`、`hal-bt`、`bt_load_bes2600_firmware`、`reconnect_saved_bt.sh`、`rk_wifibt_init`、`bluetoothctl`、`btmon`、`btmgmt`
- **硬件守护**:`runGsorChger`(重力传感器/充电)、`runLcdEsd`(屏幕 ESD 防护)、`run_input_event_monitor`、`run_uevent_monitor`
- **测试**:`run_screen_test.sh`、`bt_pcba_test`、`wifi_ap6xxx_rftest.sh`、`yd_misc_info_tool`
- **总线**:`runUbusd`、`runDbus`、`runRkbtServer`

---

## 十三、词典与发音资源

### 本地词典(`/userdisk/uresource/localdict`,共 **1.9 GB**)
核心词库(`.dat` 格式,V2 + 增量 patch):
- **双语例句**:`dictpen-blng-sentenceV2.dat`(169 MB,最大词库)、`blng-sentence-mutiV2`(98 MB 多语例句)
- **笔画/汉字**:`dictpen-common-strokesV2.dat`(149 MB 笔顺动画)、`charV2`、`ancientwordV2`(古汉语)
- **学科知识词典**(带图):生物 `biology-knowledge-pic`(81 MB)、化学 `chemistry-knowledge-pic`(22 MB)、语文 `chinese-knowledge`
- **权威词典**:柯林斯 `collins-primaryV2`、汉英 `cj-dictV2`(13 MB)、汉英 `dict-ceV2`、权威例句 `authority-sentsV2`(5 MB)
- 每个 `.dat` 配 `.verify` 校验文件

### 本地发音(`/userdisk/uresource/localsound`,共 **1.9 GB**)
- **英式/美式/中文真人发音**:`dictpen-uk-voiceV2`、`dictpen-us-voiceV2`、`dictpen-zh-voiceV2`
- 高考词汇发音 `english-gaokao-sound`、柯林斯发音 `collins-primary-voice`、牛津高阶 `oxfordAdvance-nine-word-voice`
- 音素引导 `phoneme-guide-voice`、拼音发音 `pinyin-voice`、多音字 `multiPhone-voice`、自然拼读 `phonic`
- 音效与提示音:`charging.mp3`(充电)、`follow_guide_*.mp3`(跟读引导)、`reading-question-right/wrong.mp3`、`speech_no_result.mp3`

---

## 十四、日志系统

### 系统日志(`/userdata/syslog`)
- `messages` + `messages.0`~`.5`(syslog 主日志,每份约 1.2 MB 轮转)
- `rk817_battery.log` + 9 份轮转(电池充放电详细记录)
- `cron.log`(定时任务)、`sleep.log` / `powerdown.log`(睡眠/关机)、`rtc_msg_before_sleep.log`(睡前 RTC)
- `wifi_scan_state`(Wi-Fi 扫描状态)

### 应用日志(`/userdata/applog`)
- `DictPen_<时间戳>.log`(主程序,228 KB)
- `UserAction.log`(用户行为埋点,118 KB)—— 记录 mp3 播放、通话、miniapp 下载、睡眠/关机等状态轮询
- `Capframe_*.log`(摄像头取帧)、`ResourceManager.log`、`SoundPlayer.log`、`SoundRecord.log`
- 日志框架:**zlog**(配置 `zlog_*.conf`)

### 崩溃收集(`/userdisk/corefile`)
- 按版本归档 `4.34.0/` 目录(**当前为空,无 core dump**)
- 5 份 `Capframe_*.log`(2026-07-02 至 07-05)—— **经核实并非崩溃**:每份均以 `Catch singal 15`(SIGTERM)正常退出结尾,是设备睡眠/关机时终止 `CaptureFrame` 进程时归档的运行日志;`grep segfault/SIGSEGV/SIGABRT` 零命中
- 日志中的 `Sequence error seq_diff=2` 与退出时的 `VIDIOC_DQBUF: Input/output error` 属停流瞬间的正常告警,非致命
- `mountall.log`(挂载日志)
- 由 `S99collect_panic` 启动脚本负责收集(设计用于收集 panic,但当前无真实崩溃样本)

---

## 十五、应用生态(来自 manifest.xml 子工程)

### 自研 App(yd-self-app)
`ai-camera`(AI 相机)、`ai-math`(AI 数学)、`ai-mistakebook`(AI 错题本)、`ai-reading`(AI 阅读)、`ai-tutor`(AI 家教)、`alarm-ease`/`alarm-service`(闹钟)

### 第三方 App(yd-thirdparty-app)
`ai-speaking`(AI 口语)、`ancient-poems`(古诗词)、`chatgpt`、`desmos-graph`(图形计算器)、`fenji-listening`/`mobile-listening`(分级/移动听力)、`grading-test`(分级测试)、`raz`(RAZ 分级阅读)、`word-beads`(单词串)、`xmly`(喜马拉雅)、`ynote`(有道云笔记)、`baidupan`(百度网盘)、`mobile-clouddisk`(手机云盘)、`ledu`(乐读)、`duoxue`(多学)、`ks`、`artmotion`

> 生态呈现「AI 学习工具 + 分级阅读 + 音视频内容 + 云存储」的定位,面向 K12(尤其高中)英语学习场景。

### 小程序运行时(miniapp)
- 框架:`yd-miniapp`(有道自研小程序框架,基于 Vue)+ `yd-gui-core`
- 内置小程序:`/userdisk/secondary/miniapp/.../pkg/`(约 10+ 个数字 ID 包,如 `8001649731775833`)
- 已下载小程序:`/userdisk/miniapp/data/mini_app/pkg/`(如 `8080292001695606`)
- 教材词书示例:人教版高中英语(包 ID `B_B8F93B4A...`,2588 词,来自 `aibookcenter`)
- 目录结构:`cache`(缓存)、`config`(配置)、`data`(数据)、`downloaded`(下载)、`recovery`(恢复)

---

## 十六、系统配置(`/userdata/cfg`)

### 主配置 `sys_config.conf`
| 配置项 | 值 | 说明 |
|--------|------|------|
| `dev_sn` | MF53000010611244 | 设备序列号 |
| `sku` | OVERHEAD_Y02-1_SKU_CHN_PLUS | 产品 SKU |
| `bt` | 0 | 蓝牙关闭 |
| `wifi` | 1 | Wi-Fi 开启 |
| `bright_time` | 60 | 屏幕常亮时间(秒) |
| `brightness` | 56 | 屏幕亮度 |
| `ahs_volume`/`dhs_volume`/`bt_volume` | 80 | 各音频通道音量 |
| `raise_pen_scan_en` | 1 | 抬笔扫描使能 |
| `idle_poweroff_time` | 8 | 空闲自动关机(分钟) |
| `bag_mode` | 0 | 书包模式(防误触) |

### 其他配置文件
- `wpa_supplicant.conf`(+ .bak)—— 保存 **15 个历史 Wi-Fi 网络**(SSID 含 Ruijie/CMCC/seewo/MERCURY 等,多为学校/家庭网络;密码已脱敏未采集)
- `debug.cfg` —— 调试开关(存图/存TTS/存core/remount 均关闭,量产状态)
- `license`(权限 600)+ `loginCookie` —— 授权与登录凭证(敏感,未读取内容)
- `bes2600_dpd*.bin` / `bes2600_factory.txt` —— Wi-Fi 芯片射频校准数据
- `system_info.bin`、`ota_shm_data`、`OtherVersion`(备用槽版本)
- `input-event-daemon.conf` —— 物理按键映射

---

## 十七、安全与观察要点

1. **root 权限 + ADB over TCP 开放**:ADB 直接以 root 运行,且监听 5555(TCP),rootfs 虽只读但 userdata/userdisk 完全可读写,存在数据提取与远程调试风险。量产设备通常应关闭。
2. **调试串口已关闭**:`S01DisableDebugUart` 在启动时关闭调试串口,`debug.cfg` 各调试开关关闭,符合量产安全基线。
3. **稳定性:未见崩溃**:`/userdisk/corefile/4.34.0` 为空,无 core dump;`Capframe_*.log` 经核实是正常关机退出日志而非崩溃(SIGTERM 正常终止)。仅 `FailedOcr_autoUpload` 有 OCR 失败缓存,属识别失败样本收集,非系统崩溃。
4. **内部服务地址暴露**:`/manifest.xml` 泄露内部 Gerrit 地址 `http://10.238.21.155:13400/` 及全部代码仓库路径、commit 哈希。
5. **敏感凭证**:`/userdata/cfg/license`、`loginCookie` 及 `wpa_supplicant.conf`(15 个 Wi-Fi 明文密码)均在可读写分区,root 下可直接读取。
6. **隐私数据**:534 条查词历史、81 个单词、327 张扫描图、551 段录音、账号信息(用户名/性别/头像)均本地明文存储。
7. **rootfs 100% 占用**:根分区 erofs 只读且显示已满 100%(只读压缩镜像属正常现象)。
8. **下载残留**:DictPenData 下大量 `*.jpg.downloading` 零字节文件(头像下载失败残留,2025-09 至 2026-05),可清理。
9. **A/B 双分区 OTA**:p10/p11 双 3GB rootfs + `ota_mgr` 支持无缝升级与回滚。
10. **内核小错误**:dmesg 中 `rkcif set csi idx 0 fail`、`rkvdec2 clk_get fail`、串口 DMA 回退中断模式 —— 属非致命初始化告警。

---

## 十八、模型与固件溯源

| 项目 | 值 |
|------|------|
| 固件版本 | DictPen_APP **4.34.0** |
| 构建时间 | 2026-06-02 20:36(CST,Jenkins CI `root@jenkins-2`) |
| Buildroot | 2021.11(commit g6814d71a70) |
| 内核 | Linux 5.10.160(2026-05-29 构建) |
| 板级配置 | `rockchip_rk3562_y02-1_defconfig` |
| Git 发布分支 | `dictpen_release_4.34.0` |
| 内部代码服务器 | `10.238.21.155:13400`(Gerrit,remote `smart-hw`) |
| 激活时间 | 约 2025-09-20(时间戳 1758354477000) |
| NPU 推理框架 | RKNN(librknnrt.so),模型均 `.rknn` 量化(int8/fp16) |
| 端侧大模型 | 通义千问 Qwen2(`libqwen2translate.so`)+ mini-llm/mini-nmt |

---

## 十九、结论

这是一台 **网易有道词典笔 Y02-1**(SKU `OVERHEAD_Y02-1_SKU_CHN_PLUS`,顶置 800 万像素 GC08A8 摄像头 + DW9714 自动对焦扫描结构),硬件基于 **Rockchip RK3562**(四核 Cortex-A53 @1.4GHz + Mali-G52 GPU + 内置 NPU、1GB 内存、58GB eMMC),无线用 BES2600(Wi-Fi+BT),音频为 AW883xx 智能功放 + RK817 codec 麦克风。

系统运行 **Buildroot 2021.11 / Linux 5.10.160** 定制固件(APP 4.34.0,2026-06 构建),采用 **BusyBox init + guardian_run 看门狗 + 多独立进程** 架构,只读 erofs 根分区 + A/B 双分区 OTA,进程间用 ubus/D-Bus 通信。

核心能力是**扫描翻译全链路端侧 AI**:OCR(检测/识别/公式/段落多模型)→ NMT(中英日韩 Transformer + Qwen2 端侧大模型)→ TTS(4 语言 6 发音人)+ ASR(中英混合),全部为 RKNN NPU 量化模型,配合 1.9GB 本地词典与 1.9GB 真人发音资源实现离线使用。上层是 Vue 小程序生态(AI 家教/错题本/口语/RAZ 阅读/喜马拉雅等)。

设备当前状态:已激活(2025-09)、已联网、正常运行,当前用户为高一学生,使用人教版高中英语教材;系统稳定,无崩溃记录(此前误判的 Capframe 日志经核实为正常关机退出)。

---

## 附:采集范围说明

本报告覆盖以下维度,均通过 root 权限 `adb shell` 实采:设备标识、SoC/CPU/GPU/NPU、内存、存储分区、电池电源、摄像头影像链路、音频系统、Wi-Fi/蓝牙、传感器与输入、操作系统与内核、启动流程与自启脚本、guardian 守护服务、内核模块(约50个)、网络配置与监听端口、核心二进制与共享库、端侧 AI 模型(OCR/ASR/TTS/NMT)、本地词典与发音资源、SQLite 数据库(结构+统计)、系统/应用/崩溃日志、系统配置、小程序生态、应用工程清单、固件溯源。

出于隐私与安全,以下内容仅记录存在性/结构而**未读取具体值**:Wi-Fi 密码(psk)、license、loginCookie、用户查词/录音/图片的具体内容。
