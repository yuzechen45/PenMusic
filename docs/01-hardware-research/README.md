# 01-hardware-research/(硬件研究)

针对 **Y02-1 设备**(SN `MF53000010611244`,固件 `4.34.0`)的真机调研,均基于 **root adb 只读侦察** + `strings`/反汇编。**遵守铁律**:只分析记录,不改原厂代码。

## 一句话定位

这是一台 **RK3562 四核 A53 / 1GB RAM / Buildroot Linux**(非安卓)的 AIoT 设备,**端侧跑离线 OCR/TTS/ASR/NMT/本地 LLM(Qwen2)**,全部走 NPU(rknn)。UI 层是 HaaS/Falcon miniapp 引擎(单 `miniapp` 进程),48 个内置 app + 12 个 falcon 服务。

## 七篇文档(按主题)

| 文档 | 主题 | 时间 | 研究人 |
|---|---|---|---|
| [system-architecture.md](system-architecture.md) | 整机架构(SoC / OS / 进程 / 端侧 AI 能力 / falcon 服务) | 2026-07-08 | Cursor AI |
| [interfaces.md](interfaces.md) | 硬件/软件接口全景 + `miniapp_cli` 全命令 + Falcon 服务协议(strings 级) | 2026-07-08 | Cursor AI |
| [services-and-database.md](services-and-database.md) | Falcon 服务反汇编级协议 + 系统 SQLite 数据库(`/userdisk/database/`) | 2026-07-08 | Cursor AI |
| [hardware-dynamic.md](hardware-dynamic.md) | 硬件动态实测(电源/CPU/DVFS/HAL/背光/传感器/摄像头/音频/USB) | 2026-07-08 | Claude Code |
| [hardware-batch2.md](hardware-batch2.md) | 硬件第二批(触摸/蓝牙/扬声器/SARADC)+ 电池(PMIC RK817 电量计) | 2026-07-09 | Cursor AI(hwprobe worker) |
| [dual-camera.md](dual-camera.md) | 双摄 + 连续取流(纠正早期 336×216 GRAY8 误判,**168×288 NV12**) | 2026-07-09 | Cursor AI |
| [system-keyboard.md](system-keyboard.md) | 系统键盘/输入法(本机 im not support,需自建键盘) | 2026-07-09 | Cursor AI |

## 关键事实速查

### 硬件真相

- **SoC**:Rockchip RK3562,4×A53(最高 1.4 GHz),GPU Mali-G52,NPU rknn(3.5MB librknnrt.so)
- **RAM**:1 GB(MemTotal 1015MB + zram swap 1048MB);可用 ~200MB,**自建 app 内存预算紧张**
- **屏**:**280×936** 竖长条屏(自建 UI 必须按 ~1:3.34 布局),纯 DRM/KMS,无 fbdev
- **电源**:RK817 PMIC,1522mAh 电池
- **双摄**:后摄 GC08A8(8MP,DW9714 VCM)+ 前摄 SC2356(2MP)
- **笔尖压感**:**CDS8712**(i2c 0-0050),按压触发 input event2(code 134)= head 键 = 扫描入口

### 系统真相

- **Buildroot 2021.11**(非安卓),root fs erofs 只读,A/B 双系统
- **可写分区**:`/userdata`(247MB,系统配置)+ `/userdisk`(51GB,miniapp 包)
- **miniapp 安装路径**:`/userdisk/secondary/miniapp/data/mini_app/pkg/{appid}/{a|b}/`
- **单 `miniapp` 进程**(pid 311,CPU 时间最高),所有页面共享 QuickJS 单引擎
- **48 个 miniapp** + **12 个 falcon 服务**(经 falcon:// 协议)
- **完整 GNU userland**:`sqlite3` `curl` `ffmpeg` `gdb` `strace` `gdbus` `busctl` 等

### 端侧 AI 能力(全 rknn 加速)

| 引擎 | 模型 | 大小 |
|---|---|---|
| **OCR** | libyocr.so + libYoudaoStitch.so + YOCR_DictPen3 v9.0.4.14 | 多模型(检测/识别/段落/公式) |
| **TTS** | libytts.so(6 个音色,中英日韩) | 每音色 ~25MB int8 量化 |
| **ASR** | libyasr2.so + AFE(WeNet 架构,12 层 encoder) | 47MB + 4-gram LM 23.5MB |
| **NMT** | libmini-nmt.so + libqwen2translate.so(中↔英日韩双向) | 每方向 ~53MB |
| **本地 LLM** | **libmini-llm.so + Qwen2 model.npz** | **273MB**(端侧大模型!) |

### 关键硬件直控(已真机验证)

- **笔尖白光 LED = gpio43** / **IR LED = gpio44**(`/sys/class/gpio/.../value` 写 1/0)
- ⚠️ **hal-led 配置命名与实测相反**(43=白光,44=IR;以肉眼为准)
- **hal-screen get/set [0-100]** 直控亮度
- ⚠️ **hal-motor 疑似空桩**(词典笔大概率无振动马达)
- ⚠️ **hal-press 会挂死**(产测工具,等文件)
- ⚠️ hal-camera 之后连调其他 hal 也会挂起

### 关键裁剪项(本机物理不存在)

- ❌ 无 4G modem(`/dev/ttyUSB*` 空,CMEI 空)— 虽然有 `hal-lte` 命令
- ❌ 无振动马达(无 motor/vibrator 节点)
- ❌ 无充电底座(`hal-pedestal` 报 unsupported)
- ❌ 无系统软键盘面板(运行时 `im not support`)

详见各文档。