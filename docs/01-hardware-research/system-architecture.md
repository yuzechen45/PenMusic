# 词典笔系统级研究报告 (2026-07-08)

> 研究人:Cursor AI。方法:root adb(USB)只读侦察。设备 SN `MF53000010611244`,固件 4.34.0。
> 本报告是对 SKILL.md 的补充——SKILL 侧重 miniapp/原生模块开发,本报告侧重**整机系统架构**(OS/进程/库/AI 能力/服务)。
> 铁律仍适用:只分析记录,不改原厂专有代码。

---

## 0. 一句话结论

这是一台 **RK3562 四核 A53 / 1GB RAM / Buildroot Linux(非安卓)** 的 AIoT 设备,搭了一套**完整的 GNU+busybox userland**(含 `dbus-send`/`gdbus`/`strings`/`gdb`/`strace`/`sqlite3`/`curl`/`ffmpeg`/`rknn_server` 等),端侧跑着**离线 OCR / TTS / ASR / NMT 神经机器翻译 / 甚至一个本地 LLM(Qwen2, 273MB)**,全部走 NPU(rknn)。UI 层是 HaaS/Falcon miniapp 引擎(单 `miniapp` 进程),48 个内置 app + 12 个 falcon 服务。

---

## 1. 硬件与内核

| 项 | 值 |
|---|---|
| SoC | Rockchip **RK3562**,4× Cortex-A53 (0xd03 r4),BogoMIPS 48,含 crypto 扩展(aes/pmull/sha) |
| NPU | rknn(`librknnrt.so` 3.5MB,`librknn_api.so`→librknnrt),`rknn_server`/`npu_init`/`restart_rknn.sh` 在 /usr/bin |
| GPU | Mali(card0-crtc0,kbase),DRM 无 fb0(纯 DRM,故 miniapp capture 坏) |
| RAM | MemTotal **1015 MB**,可用约 217MB;**有 1GB zram swap**(SwapTotal 1048572 kB) |
| 内核 | Linux **5.10.160** aarch64,`#24 SMP Fri May 29 2026`,arm-none-linux-gnueabi gcc 10.3.1 编译 |
| 主机名 | `YoudaoDictionaryPen-244` |
| 屏 | 936×280,DRM,direction 270(横屏),TP `sitronix_ts_spi` |
| 音频 | AW883xx 功放,pulseaudio + bluealsa,`arecord`/`aplay`/`sox`/`ffmpeg` 可用 |
| 蓝牙 | BES2600(hciattach bes),bluez + bluealsa(a2dp-source/hfp-ag) |
| WiFi | BES2600 SDIO(bes2600_wq),wlan0,当前 `192.168.110.85/24` gw .1 |

## 2. 系统与文件系统

- **发行版**:Buildroot 2021.11(`rockchip_rk3562_y02-1_defconfig`),`PRETTY_NAME="Buildroot 2021.11"`。**非 Android**(无 getprop 语义、无 zygote)。
- **root 分区只读**:`/dev/mmcblk0p11` **erofs 只读** 挂 `/`(2.6G 满 100%,是压缩只读镜像)。
- **可写分区**:
  - `/userdata` = `mmcblk0p12` ext4,**247M(可用 ~103M)** — 系统级用户数据/配置/激活。
  - `/userdisk` = `mmcblk0p13` ext4,**51G(可用 32G)** — 大资源(词典/发音/miniapp 包)。
  - `/tmp` `/run` `/dev/shm` 各 478M tmpfs。
- **A/B 双系统**:`mmcblk0p11`(当前根)+ 另一槽,`switchPartition.sh`/`update_engine`/`recovery_other_system` 在位 → OTA 走 A/B。
- **分区镜像挂载技巧**:`/usr/bin/bluealsa`、`/etc/input-event-daemon.conf` 等被 bind-mount 成 p12 的可写副本(改这些文件用的)。

## 3. 进程架构(启动树)

- **init → guardian_run(看护器)**:几乎所有守护进程都被 `/usr/bin/guardian_run <svc>` 拉起并看护(挂了自动重启)。这解释了"killall miniapp 触发整机重启"——guardian 看门狗行为。
- **核心业务进程**:
  - `/usr/bin/miniapp`(pid 311,**CPU 时间最高 5:06**)— HaaS/Falcon UI 引擎,**单进程跑所有 miniapp**(印证 QuickJS 单引擎跨页面共享)。
  - `/oem/YoudaoDictPen/output/SoundPlayer`(TTS/音频播放守护)+ `runSoundPlayer`。
  - `/oem/YoudaoDictPen/output/SoundRecord`(录音/ASR 采集守护)+ `runSoundRecord`。
  - `sysconfig-manager <SN> <SKU>`(系统配置)、`ResourceManager`(资源管理,`runResourceManager`)。
  - `CaptureFrame`(pid 303)+ `runCapFrame` — **摄像头/笔尖取像帧服务**(OCR 的图像来源)。
- **系统守护**:ubusd(159,OpenWrt 微总线,只处理 uevent)、dbus-daemon --system、wpa_supplicant、wifi-manager、bluetoothd、bt-manager、ota_mgr、input-event-daemon、crond、syslogd/klogd(日志落 `/userdata/syslog/messages`)、mtp-server、adbd。
- **`bluealsa_orig` 在 `/data/local/bluealsa_custom/`** — 注意 `/data/local` 是**非标准注入路径**(可能是之前 root/改机留下的自定义蓝牙栈)。

## 4. 端侧 AI 能力(重大发现,全在 `/oem/YoudaoDictPen/output/`)

设备**离线**就能做 OCR/TTS/ASR/翻译,甚至本地大模型。全部 rknn(NPU)加速。

### 4.1 OCR(`ocr/`,引擎 `libyocr.so` + `libYoudaoStitch.so`)
- 版本 **OCR_DictPen3 v9.0.4.14 (20251107)**,技术栈 `yocr_ncnn` + rknn + transformer-inference。
- 模型(`.rknn.encrypt` 加密权重,NPU 加载):
  - 检测:`y02_1-detect-v1.0.12-rk3562-single-channel`(3.7M)
  - 识别:`y02_1-rec-32x{320,640,1280}-v1.0.4`(多分辨率,主模型 77M)
  - 段落:`y02_1-parag-fp16-v6.0.2.2`(18M)、行:`y02_1-torn-line`
  - 公式:`y02_1-formula_det-v9.0.1.0` + `formula_cnn_v1.1.6` + `formula_v1.1.6.npz`(数学公式识别)
- 词表 `label.skq.23377/23394`(2.3 万字符),笔画表 `stroke_table.txt`,`cascade_0507.xml`(OpenCV 级联)。
- 图像源:`CaptureFrame` 进程 + `headCamera` 原生模块。

### 4.2 TTS(`tts/Fontsyd/model/`,引擎 `libytts.so`)
- 6 个音色 rknn 模型:中文 `cn_youxiaopi`/`cn_youxiaoqin`、英文 `en_youxiaokai`/`en_youxiaoke`、日 `jp_youxiaoying`、韩 `ko_youxiaoshan`。
- 每音色约 25MB(am_enc/am_dec/vocoder 三段,int8 量化,24k 采样)。
- 前端 `frontend/`:多语言 G2P、韵律模型、多音字消歧(`model_dyz`/`model_homograph`)、英文词典、数字/日期/货币 FST 规整。**这是完整的工业级 TTS 前端**。

### 4.3 ASR(`asr/`,引擎 `libyasr2.so` + AFE `libyoudao_afe_lim.so`)
- WeNet 架构:`wenet-quant-12elayers`,int8 量化,12 层 encoder,256 hidden。
- 模型:`model-weight.npz`(47M)+ CNN block(`cnn.onnx` 2.3M)+ 4-gram 语言模型(`cn6en4...4gram.bin` **23.5M**)。
- 中英混识,CTC+attention rescore,端点检测(force_ep 8s)。词表 `words.txt`(12.5 万词)。
- **配置里有硬编码密钥**:`configs/speechasr/speechasr.json` → appKey `9j2n00dn` / appSecret `fb60d4dd...`(云端 ASR 备用凭据,注意这是敏感信息)。

### 4.4 NMT 神经机器翻译(`nmt/`,引擎 `libmini-nmt.so` + `libqwen2translate.so`)
- Transformer 双向:中↔英/日/韩(`transformer_c2e`/`c2j`/`c2k`/`e2c`/`j2c`/`k2c`),每方向约 53MB qsh64 量化模型 + BPE 词表 + 语言资源(分词/truecase/emoji/URL 规整)。
- **`nmt/llmModel/`:一个本地大模型**!`model.npz` **273MB** + `tokenizer.txt`(2MB)+ `model.cfg`(`num-threads=4`)。结合 `libqwen2translate.so`/`libmini-llm.so` → **端侧 Qwen2 系 LLM**,4 线程 CPU 推理,应该是离线润色/翻译/AI 问答的兜底。
- `opencc`(`libopencc.so`)简繁转换、`libfuzzy_search.so` 模糊搜索。

### 4.5 本地词典(`/userdisk/uresource/localdict/`,118 项)
- `dictpen-*.dat`(+ `.verify` 校验)覆盖:英汉/汉英/柯林斯/古诗文/文言/生物化学语文知识图谱/双语例句/汉字笔顺等。
- 发音库 `/userdisk/uresource/localsound/` **1.9GB**。

## 5. UI 引擎与服务(Falcon/HaaS)

- 引擎资源在 `/etc/miniapp/resources/`:
  - `framework/js-framework.min.bin`(110K,QuickJS 字节码框架核心)、`jsfm-nvue.js.bin`(页面 fm)、`jsfm-service.js.bin`(**服务 fm** — 服务运行在独立上下文)。
  - `framework/js_modules/`:`qjs-dbus.js.bin`、`events.js.bin`、`util.js.bin` — **框架内置 JS 模块**(第三方也许可 require `events`/`util`,待验)。
  - `cfg.json`:屏 936×280,`debugger.enable=true`,`crash_report.enable=true`,fb=/dev/fb0(实际 DRM)。
- 原生 JSAPI:`/etc/miniapp/jsapis/libjsapi_export_core.so`(1.45M,即 core.so,17 模块)+ `/etc/miniapp/messageknife/libgetdevicename.so`。`libjsapi_proxy.so`(657K)= 服务代理层(`$service_proxy` 背后)。
- **48 个已装 miniapp**(完整清单见 §7)。安装路径 `/userdisk/secondary/miniapp/data/mini_app/pkg/{appid}/{a|b}/`(A/B 槽)。
- **Falcon 服务(12 个,ship `services/*.js.bin` + `libjsapi_*.so`/`libbusiness_*.so`)**:
  录音服务、播放器、视频播放器、应用商店、有道云盘、家长管控、单词本、听力精选、拼读、设置、个人中心、历史记录。
  - 结构范例(录音服务 8001670668055425):`b/services/record-service.js.bin` + `b/libs/{libjsapi_record.so, libbusiness_record.so}`,manifest `appName=录音服务 v2.34.0 supportUnInstall=false`。
  - **服务经 falcon:// 协议**(不是 dbus/ubus)注册,`$service_proxy.sendCommand(...)` + `.on(event)` 调用。newmini ASR 连的就是 `falcon://8001670668055425/record-service`。

## 6. IPC 总线现状(实探)

- **system dbus**(`/run/dbus/system_bus_socket`):只有 `org.bluez` / `org.bluealsa`(蓝牙栈)。业务不走这。
- **session dbus**:未实际启用(无 `DBUS_SESSION_BUS_ADDRESS`,`/tmp` 无 session socket,只有 machine-id)。
- **ubus**(OpenWrt):只暴露 4 个 uevent 状态(`uevent.digital_audio_device/input_subsystem/mtp/power_supply.status`)。
- **falcon 自有传输**:业务服务(录音/播放/历史等)走 `libfalcon.so`(10.7M)内部 falcon:// 通道,**不落到标准 dbus/ubus**。要活探需 RE libfalcon 或 hook miniapp 进程(gdb/strace 在位可做)。
- 另有 `/tmp/UNIX.domain0/1` 两个匿名 unix socket(用途待定)。

## 7. 已装 App 全表(48)

| appid | 名称 | 版本 | 服务 |
|---|---|---|---|
| 8001649731775833 | 网易云音乐 | 2.30.0 | |
| 8001650599023931 | 播放器 | 2.34.0 | SVC |
| 8001656491465980 | 有道云笔记 | 2.31.0 | |
| 8001657101235091 | 小语种翻译 | 2.34.0 | |
| 8001657592345846 | 应用商店 | 2.34.0 | SVC |
| 8001659430761211 | 古诗文讲解 | 2.34.0 | |
| 8001660789649766 | 语文同步学 | 2.34.0 | |
| 8001661310449825 | 百度网盘 | 2.30.0 | |
| 8001661999525016 | 视频播放器 | 2.34.0 | SVC |
| 8001666679481944 | 有道输入法 | 2.34.0 | |
| 8001667273038889 | 有道云盘 | 2.34.0 | SVC |
| 8001670668055425 | 录音服务 | 2.34.0 | SVC (ASR) |
| 8001671616562847 | 家长管控 | 2.34.0 | SVC |
| 8001673244388308 | PK挑战赛 | 2.34.0 | |
| 8001677746544702 | 全科知识点 | 2.30.0 | |
| 8001678699362882 | 背诵 | 2.34.0 | |
| 8001679380845889 | 听写 | 2.34.0 | |
| 8001687764241341 | 计算器 | **99.99.91** | ⚠️三方 |
| 8001693795735455 | 同声传译 | 2.34.0 | |
| 8001699004677776 | AI拍照 | 2.34.0 | |
| 8001707294117702 | 小P老师 | 2.34.0 | |
| 8001712908385557 | Hi Echo | 2.34.0 | |
| 8001718963156066 | 相册 | 2.34.1 | |
| 8001725935438060 | 背单词 | 2.34.0 | |
| 8001730445555047 | 数学同步学 | 2.34.0 | |
| 8001732611320145 | 新课标学习 | 2.34.0 | |
| 8001733817189797 | 语文写作 | 2.34.0 | |
| 8001735023580768 | 拍照朗读 | 2.34.0 | |
| 8001736586947101 | Youdao OpenEar | 2.34.0 | |
| 8001749644971193 | PenTool | **1.2.11** | ⚠️三方 |
| 8001771940015915 | 文件管理器 | **1.2.0** | ⚠️三方 |
| 8001773299914231 | 课堂笔记 | 2.34.1 | |
| 8001776567306213 | 有道天天读 | 2.34.0 | |
| 8001783248989431 | 我的新应用 (newmini) | 1.0.0 | ⚠️自建 |
| 8001783413637201 | 原生探针 (probeapp) | 1.0.0 | ⚠️自建 |
| 800999911110001 | 工具箱 | **11.11.11** | ⚠️三方 |
| 800999911110002 | 洋葱视频 | **11.11.11** | ⚠️三方 |
| 8080212246010681 | 单词本 | 2.34.0 | SVC |
| 8080212335092787 | 英语同步学 | 2.34.0 | |
| 8080212680903142 | 英语写作 | 2.34.0 | |
| 8080212693101341 | 跟读 | 2.34.0 | |
| 8080222501178405 | 下拉菜单 | 2.34.0 | |
| 8080232418330628 | 听力精选 | 2.34.0 | SVC |
| 8080262605498742 | 拼读 | 2.34.0 | SVC |
| 8080272425914438 | 设置 | 2.34.0 | SVC |
| 8080282263329158 | 个人中心 | 2.34.0 | SVC |
| 8080282888534774 | 验证引导 | 2.34.0 | |
| 8080292157485624 | 历史记录 | 2.34.0 | SVC |

> 版本号异常的(99.99.91 / 11.11.11 / 1.2.x)= 社区/自装三方 app。`8080*` 段是系统级组件(下拉菜单/设置/个人中心/历史记录)。

## 8. 关键工具链发现(改写旧结论)

设备上有**完整 GNU userland**,很多旧限制其实只是"app 内 JS API"的限制,root adb 侧没有:
- **dbus 全套**:`dbus-send` `dbus-monitor` `gdbus` `gio` `busctl`(gdbus 等价)→ 可活探/监听总线。
- **调试**:`gdb` `gdbserver` `gcore` `strace` `perf` `lsof` → 可 attach miniapp(pid 311)动态分析 falcon 调用(这是活探 falcon:// 服务的最可行路径)。
- **二进制**:`strings` `ar` `file` `xxd` `hexdump` `hexedit`(无 `objdump`/`readelf`/`nm`,可拉 .so 到 PC 逆)。
- **数据**:**`sqlite3`** — 值得查各 app 数据目录是否用 sqlite 存(可能解 newmini 持久化难题:不用 execShell 读,改用能读回的通道)。
- **网络**:`curl` `wget` `nslookup` `tcpdump` `iperf`。
- **音视频**:`ffmpeg` `ffprobe` `sox` `arecord`/`aplay` `mpg123` `flac` `gst-*`(GStreamer)。
- **NPU**:`rknn_server` `rknn_common_test` `npu_init` → 可直接跑 rknn 模型基准。
- **脚本**:`perl`(完整)、`awk`、`sed`、`bash`;**无 python/python3**。

## 9. 敏感信息备忘(勿外泄)

- 设备:SN `MF53000010611244`,MAC `60:7D:09:C5:38:FD`,UUID `c4010d54...`。
- 账号:`urs-phoneyd.7b1dc1e2b11e4a2a9@163.com`(知识pro,高一,AI Pro 会员)。
- 硬编码密钥:speechasr appKey `9j2n00dn`/secret `fb60d4dd8c5d2d8af3b5e3d11aea3c4e`;poemrecite appKey `5779ec4c71dc5433`/secret `bczG1bzOvk1jR8olEUzpA7x22WgzwOw1`。

## 10. 后续可深挖方向(按价值)

1. **falcon:// 服务协议活探**:`strace -f -p 311` 或 gdb attach miniapp,触发一次录音/历史操作,抓 sendCommand 的真实 command 名与 payload。→ 解锁"第三方 app 复用系统服务"(如直接调历史记录服务解 newmini 持久化)。
2. **sqlite3 排查各 app 数据**:`find /userdisk/secondary/miniapp/data -name '*.db'`,看历史/笔记类 app 用不用 sqlite,能否借道。
3. **端侧 LLM 直调**:研究 `libmini-llm.so`/`libqwen2translate.so` 的 CLI 或调用方式,尝试离线跑 Qwen2(model.npz)做本地 AI 问答,摆脱 MiMo 云依赖。
4. **OCR 独立调用**:`libyocr.so` + CaptureFrame 帧,能否在 app 外用命令行直接 OCR(有 `ocr_tools_*` 系列工具的构建痕迹,查设备上是否随包)。
5. **newmini 持久化修复**:优先验证 §8 的 sqlite3 / §5 的框架 `events`/`util` 模块 / falcon 历史服务三条读回通道。

---

## 附:本次未做/边界

- 未 RE 任何原厂 .so(仅 strings/目录级观察),遵守铁律。
- falcon:// 服务名与命令字**未活取**(需 attach 进程,留作方向 #1)。
- 未改动设备任何状态(纯只读 + 已删临时脚本)。
