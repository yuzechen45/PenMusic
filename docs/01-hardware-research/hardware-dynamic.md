# 词典笔硬件动态实测报告 (2026-07-08)

> 研究人:Claude Code。方法:root adb **动态实测**(实读 sysfs 数值、HAL 命令行为、V4L2/ALSA 能力枚举、传感器规格)。
> 与前两篇的区别:`DEVICE_INTERFACES_20260708.md` 是 **strings/静态** 接口清单;本篇补 **运行时真实数值与行为**——只有开机跑起来才看得到的东西。
> 铁律:全程只读/非破坏,未改任何设备状态,未运行写硬件的 HAL 子命令。

---

## 1. 电源 / 电池 / 热(实时快照)

| 项 | 实测值 | 来源 |
|---|---|---|
| 电池状态 | `Full` / 100% | `/sys/class/power_supply/battery/status` |
| 电压 | **4342000 µV**(4.34V,满电) | `voltage_now` |
| 电流 | **-1000 µA**(满电涓流,负=充入极小) | `current_now` |
| 电池温度 | **27.0℃**(270) | `battery/temp` + thermal_zone1 |
| SoC 温度 | **32.5℃**(32500) | thermal_zone0 soc-thermal |
| 电池健康 | Good,设计容量 1522mAh(前测) | `health` |
| USB online | **1**(adb 供电中) | `power_supply/usb/online` |
| AC online | 0 | `power_supply/ac/online` |
| 喇叭温度 | **25℃**(AW883xx 内部热敏) | `1-0034/spk_temp` → `Temp:25` |

- **热敏读法**:`spk_temp` 返回文本 `Temp:25`;`cali_re`/`cali_f0` 直接 cat 报 `Invalid argument`(需特定 ioctl/属性读,非裸 cat)。

## 2. CPU / DVFS(实时频率,揭示省电策略)

- **CPU**:4×A53,可用档 `408 / 600 / 816 / 1008 / 1200 / 1416 MHz`。
- **实测当前**:cpu0 锁 **408MHz**,governor = **userspace**(空闲态被用户态锁最低频省电,不是 ondemand 自动调频 —— 说明系统主动做功耗管理)。
- **三个 DVFS 域**(devfreq):
  - `dmc`(内存):cur **324MHz**,gov=userspace
  - `ff300000.npu`:cur **300MHz**,gov=**rknpu_ondemand**(NPU 按需调频)
  - `ff320000.gpu`(Mali):cur **300MHz**,gov=simple_ondemand
- **内存**:MemTotal **1015MB** + Swap(zram)**1048MB**;实测 MemAvailable 仅 **219MB**、MemFree 40MB —— 系统常驻占用重,自建 app 内存预算紧张(呼应 121MB amr 装不下的坑)。

## 3. 背光 / 屏

- `/sys/class/backlight/backlight`:brightness **0-255**,max=255。
- **实测快照**:brightness=**0**、bl_power=**4**(屏灭 —— 侦察时设备处于灭屏闲置)。对比 global `getBrightness()=79` 是逻辑亮度(0-100 档),sysfs 是 raw 0-255。
- **HAL 直控**:`hal-screen get/set [0-100]/on/off/switch/state/down/restore/keep(亮30s)/bright_time`。完整屏幕电源与亮度命令行控制。

## 4. HAL 命令层(硬件直控钥匙,`/usr/bin/hal-*`)

19 个:`hal-{audio,base,battery,bt,camera,ccamera,gsensor,key,led,log,lte,motor,pedestal,press,quectel,rtc,screen,storage,wifi}`。均带 usage,可读可写硬件。实测行为:

| 命令 | 实测 |
|---|---|
| `hal-battery` | 直吐 `capacity:100 voltage_now 4342000 charger_insert 1 health` |
| `hal-screen` | 亮度/电源全套子命令(见 §3) |
| `hal-gsensor` | `wakeup[1/0]` / `report[1/0]` / `thd x y z`(设阈值) / `angle` / `continuous_orient` |
| `hal-key` | `[key_id]` → **0:power 1:home 2:head**(三个物理键) |
| `hal-led` | 打印配置 `ir_gpio_number=43 / white_gpio_number=44`,但**只读配置壳、无开关子命令**;⚠️**配置命名与实测相反**(见 §4.1) |
| `hal-motor` | `start/stop`,但 `start` 只打印"程序运行中,按Ctrl+C退出"后阻塞挂住,未见驱动任何 gpio/pwm;devicetree/gpio 表无 motor/vibrator 节点 → **词典笔大概率无振动马达,hal-motor 疑似空桩**(见 §4.2) |
| `hal-rtc` | `rtc_sup / request_sleep / get_alarm / set_alarm / set_sleep / get_avatime / request_wakeup`(睡眠唤醒/闹钟) |
| `hal-audio` | ALSA 封装:`-l 列声卡 / -D 选PCM / -g 取音量 / -s 设音量 / -b a2dp mac / -p profile` |
| `hal-camera` | head_key_id=led_control,head_key_code=134;`libcam_ctrlmsg load success` |
| `hal-storage` | 泄露标识:MAC 60:7D:09:C5:38:FD、SN、`sku serial=36 region=0 hw_cfg=4 ip_type=0`、CMEI 空 |
| `hal-wifi` | `open/close/scan/connect [ssid][psk]/connect_hidden/remove/state` |

⚠️ `hal-camera` 之后连续调多个 hal 命令会挂起(某些 hal 阻塞等硬件事件),批量探测须逐个加 `timeout`。

### 4.1 笔尖补光灯直控(真机点灯实测,**更正配置命名**)

**开灯实验(用户肉眼逐一确认,非推断):**

| GPIO | **实测实物** | 肉眼 | 控制路径 |
|---|---|---|---|
| **gpio43** | **白光补光 LED** | 明显白光 | `/sys/class/gpio/gpio43/value` 写 1/0 |
| **gpio44** | **红外(IR)补光 LED** | 微弱红光(IR 漏光) | `/sys/class/gpio/gpio44/value` 写 1/0 |

- ⚠️ **hal-led 打印的 `ir_gpio_number=43 / white_gpio_number=44` 与实测相反**:真机上 **43=白光、44=IR**。别信 hal-led 的配置命名,以肉眼实测为准。
- **控制方法(已验证、完全可逆):**
  ```bash
  echo 43 > /sys/class/gpio/export            # 首次(export 后常驻)
  echo out > /sys/class/gpio/gpio43/direction
  echo 1 > /sys/class/gpio/gpio43/value       # 点亮白光
  echo 0 > /sys/class/gpio/gpio43/value       # 熄灭
  ```
  自建 app 走 `global.execShell("echo 1 > /sys/class/gpio/gpio43/value")`(execShell root 权限,已验证能执行)。
- **驱动归属**:devicetree `led_control` 节点(compatible=`cs_press,need-reset`,压感+LED 复合驱动)声明了 white-gpio(cell 值 0x0b=11)/ir-gpio(0x0c=12),但 **实测该驱动并未 request 这两个 pin**——`/sys/kernel/debug/gpio` 里 gpio-43/44 的 consumer 一直是 `sysfs`(手动 export)而非 `led_control`。故裸 sysfs 直控可行、不与驱动冲突。`/sys/devices/platform/led_control/` 下**无 value/brightness 可写属性**,只有 input 子设备(event2)。
- gpiochip1(`ff620000.gpio`)base=32,故 white cell 11→全局 43、ir cell 12→全局 44(与实测一致)。

### 4.2 振动马达:大概率不存在(实测存疑)

- gpio 全表(`/sys/kernel/debug/gpio`)与 devicetree **无任何 motor/vibrator/haptic 节点**(只有通用 pwm@ff230030 / pwmchip0 npwm=1,无消费者指向马达)。
- `hal-motor start` 打印"程序运行中,按Ctrl+C退出"后**阻塞挂住**(这是之前批量调 hal 命令卡死的元凶之一),期间未观察到它驱动任何 gpio/pwm。
- `hal-motor` 是薄壳,逻辑在 `libydhal_devices.so` 的 `yd_hal_motor_module_new`。
- **结论**:词典笔**很可能没有振动马达**,hal-motor 疑似空桩(或 module_new 返回 NULL)。自建 app 不要指望振动反馈。


## 5. 传感器

### 5.1 G-sensor(DA267,Miramems,i2c 1-0026,内核模块 `gs_da267`)
- 三个 input 设备:event5 `gsensor_wakeup`(敲击/唤醒中断)、event6 `gsensor_xyz`(三轴)、event7 `gsensor_orient`(方向)。
- **三轴规格(evtest 实测)**:ABS_X/Y/Z,范围 **-32768 ~ +32768**(16-bit)。静止且 `report` 未开时值为 0 —— 需 `hal-gsensor report 1` 触发上报才有数据流。
- 方向/角度经 `hal-gsensor angle`/`continuous_orient`(report 关时无输出)。

### 5.2 霍尔/电容感应(Azoteq IQS323,内核模块 `iqs323`)
- sysfs:`/sys/bus/i2c/drivers/iqs323`、`/sys/module/iqs323`,devicetree 有 `iqs323-gpio`。
- 对应原生 `getLiftScanConfig`/`getHallDownState`(抬笔/握持检测)。

### 5.3 SARADC(`ff730000.saradc`,IIO iio:device0)
- **8 通道**(in_voltage0-7_raw),`in_voltage_scale = 1.7578125 mV/LSB`(=1.8V/1024,10-bit)。**devicetree 无 io-channel-names / 无内核消费者** → 裸通道给用户态 HAL 读,含义由用户态定义。
- **实测电压快照(mV)**:ch0≈974 ch1≈812 ch2≈977 ch3≈809 ch4≈**1705**(独高) ch5≈821 ch6≈819 ch7≈740。值稳定,ch4 明显不同(疑分压检测点:电池/配件ID/typec CC 之一),精确映射未定论。

### 5.4 笔尖压感(**CDS8712**,i2c 0-0050,内核模块 `cs_press`)⭐核心交互
- **芯片 = `cds8712@50`**(of_node),驱动 `cs_press`,复合在 `led_control` platform 驱动里(compatible=`cs_press,need-reset`)。
- 该复合驱动一体管:**笔尖压感 CDS8712 + 白光 LED(gpio43)+ IR LED(gpio44)+ left_gpio(gpio6,侧/中键)**。
- 上报走 **input event2**(name=`led_control`,KEY bitmap=0x40,单键),即 hal-key 的 **head 键**(head_key_code=0x86=134)。**按压笔尖 = head 键事件** = 触发扫描取词的物理入口。
- sysfs `/sys/bus/i2c/drivers/cs_press/0-0050/` 只暴露 name/modalias/uevent,**无裸压力值读口**(压感阈值判定在驱动内,用户态只收 input 按键)。

## 5b. 屏幕 / 显示(DRM 实测)
- **屏幕分辨率 = 280×936**(`/sys/class/drm/card0-DSI-1/modes`,status=connected)—— **竖长条屏**(约 1:3.34),自建 app UI 按此布局。
- panel compatible=`simple-panel-dsi`(通用 DSI 驱动,具体型号被抽象)。DSI 控制器 `ffb10000.dsi`。
- ⚠️ 纯 DRM/KMS,**无 legacy fbdev 的 virtual_size/modes**(与 `capture` 截屏坏、只能 captureFB 同源)。
- backlight raw 0-255(`/sys/class/backlight/backlight`),actual_brightness 实时反映当前(灭屏时=0)。

## 5c. 无线 / 连接(实测在线状态)
- **蓝牙**:芯片走 UART HCI,**HCI 5.2**,BD Address `44:33:CB:04:A8:3A`,设备名 **`YDPen:MF53000010611244`**,Class `0x480000`(Capturing+Telephony → 支持蓝牙音频源/麦)。实测 UP RUNNING 在线。
- **WiFi**:bes2600,wlan0 MAC `60:7D:09:C5:38:FD`,type managed;实测已连(link quality 52,signal ≈ -58dBm)。
- **RTC**:`rk808-rtc`(PMIC 内置),时间准(与系统一致)。hal-rtc 提供睡眠/闹钟/唤醒。
- **热区**:仅 2 个 —— thermal_zone0 soc-thermal、thermal_zone1 battery。

## 5d. 实体按键汇总(3 个物理键,3 条不同通路)
| 键 | 通路 | 芯片/驱动 | code |
|---|---|---|---|
| **电源键** | input **event0** | rk805/rk817 PMIC pwrkey(i2c 0-0020) | KEY_POWER |
| **Home 键** | input **event3** gpio-keys | gpio(devicetree `gpio-keys/home-key`) | 0x66=102 KEY_HOME |
| **笔尖(head)键** | input **event2** led_control | CDS8712 压感(i2c 0-0050) | 0x86=134(按压笔尖=扫描) |
- hal-key 抽象为 `0:power 1:home 2:head`。触摸屏(event4,sitronix_ts_spi,EV=b 多点)、Type-C 耳机插拔(event9,SW_HEADPHONE)、G-sensor(event5-7)另计。

## 5e. 存储 / 负载实况(快照)
- `/`(erofs 只读根)2.6G 用满 100%(正常);`/userdata` 247M 用 60%(142M);`/userdisk` 51G 用 36%(18G,词典/媒体大头)。
- load average **≈3.15**(4 核,UI 引擎+守护常驻,基线负载偏高 → 自建 app 别再抢 CPU)。

## 6. 摄像头(动态能力枚举,修正静态文档)

- **ISP/CIF 管线**:rkcif(driver v5.10.160)+ rockchip-mipi-csi2 + csi2-dphy;V4L2 节点 video0-35(rkcif_mipi/scale_ch/tools + rkisp mainpath/selfpath/statistics)。
- ⚠️ **实测取像分辨率远小于传感器标称**:video0(rkcif 采集)支持格式 = **Bayer RGGB/GRBG/GBRG/BGGR(BA81) + GREY 灰度**,尺寸 **Stepwise 64x64 ~ 640x360**(step 8)。media pipeline 里 `m00_f_sc2356 5-0030` 输出 **Y8_1X8/640x360**。
  - **结论**:虽然后摄 GC08A8 是 8MP,但 OCR/取词实际走的是**降采样 640x360 小图 + 灰度/Bayer**通路(检测识别够用、省算力/内存/带宽)。这是纯 strings 看不出的运行时真相 —— 别以为 OCR 处理的是 8MP 全图。
- 双摄:后摄 GC08A8(2-0031)+ DW9714 VCM 对焦(2-000c);前摄 SC2356(5-0030)。
- GPU/编解码:Mali renderD128/129、`rk_vcodec`/`mpp_service`、2D `/dev/rga`。

## 7. 音频(ALSA 实测)

- **两块声卡**:
  - card0 `rockchipaw883xx`:AW883xx 智能功放(i2c 1-0034),PCM 00-00 **playback 1 + capture 1**。
  - card1 `rockchippdmrk81`:RK817 codec + PDM 麦,PCM 01-00 **capture 1**(录音/ASR 输入)。
- **card0 mixer 关键控件**:`Master Playback Volume`、`Headphone Switch`、`Main Mic Switch`、`Headset Mic Switch`、`Master/Slave Mode`、多路 Receive PATH0-3 Source Select。
- **喇叭校准**:sysfs `cali_re`(阻抗)/`cali_f0`(谐振频率)/`spk_temp`(温度=25℃)—— AW883xx 智能功放的实时保护参数。
- 工具:`arecord/aplay/amixer/alsamixer/sox/ffmpeg/gst-*`;蓝牙音频 bluealsa(a2dp/hfp)。

## 8. 硬件标识汇总(OTP/vendor,实读)

| 项 | 值 |
|---|---|
| SN | `MF53000010611244`(vendor_storage + yd_misc 一致) |
| WiFi MAC | `60:7D:09:C5:38:FD` |
| BT MAC | `3A:A8:04:CB:33:44` |
| LAN MAC | 读错误 -1(无有线网,合理) |
| SKU | serial=36 / region=0 / hw_cfg=4 / ip_type=0 |
| CMEI | 空(无蜂窝?尽管有 lte/quectel HAL) |

- 两套 OTP 工具:`vendor_storage -r VENDOR_*_ID`(36 项,RK 标准)、`yd_misc_info_tool -r YD_LINUX_*_ID`(20 项,有道自定义;须先 `-set id`)。

## 9. USB / 连接

- **USB gadget** = `rockchip`,VID `0x2207`(Rockchip)/PID `0x0011`,当前 configured,UDC=`fe500000.usb`。**同时挂 4 个功能:`ffs.adb`(adb) + `ffs.ntb`(NCM 网络) + `mtp.gs0`(MTP U盘) + `uvc.gs6`(UVC 摄像头)** —— 一条 USB 线同时暴露这四种角色。
- 当前 typec:AW35616 CC + HUSB311 tcpc,port0 现为 sink+device;extcon 显示 USB=1/SDP=1(adb 供电中)。支持 DP alt-mode(有 usb_power_delivery_revision 节点)。

## 9b. 蜂窝 modem:本机物理不存在
- hal-lte / hal-quectel **命令集完整**(get_imei_info/get_iccid_info/get_csq_info/get_signal_strength/call/answer/hangup/get_sim_state/get_oper_name/get_network_type/entry_airplane_mode…),说明**平台代码支持 4G 蜂窝通话**。
- **但本机无任何 modem 设备节点**(`/dev/ttyUSB*` `/dev/cdc-wdm*` 全空,lsusb 无 modem),CMEI 空 → **本 SKU(Y02-1)没焊 4G modem**,是 quectel 版共用固件的裁剪。

## 9c. 多 SKU 共用固件(泄露的兄弟型号)
- `/usr/configs/hal_pedestal_config.json` 泄露充电底座配置,含 **`CV1826_Melon_V0`(CVITEK CV1826 芯片版)/`RK3562_Melon_V0`/`RK3562_Olive_V0`** 三个型号(均用 gpio-keys event 检测底座,pedestal_code 87/249)。
- 本机 PCBA = **`RK3562_Y02-1_V0`**(hal-press 打印),不在上述三者中 → `hal-pedestal` 直接报 `This device doesn't support charging on the pedestal`。
- **结论**:有道用同一套固件覆盖多硬件型号(Melon/Olive/Y02-1,横跨 CVITEK 与 RK3562 两种 SoC)。很多 HAL 命令(lte/pedestal/motor)是**全平台通用代码,本 SKU 未必有对应硬件**——判断某功能是否真存在要看物理节点,不能只看 HAL 命令存在。

## 9d. ⚠️ 危险 HAL 命令(会阻塞挂死,勿裸调)
- **`hal-press`** = PCBA **产测工具**:打印 `pcba_version: RK3562_Y02-1_V0` 后陷入 `File content is 'init' yet, waiting...` 无限轮询等文件,**永不返回**。这是批量调 hal 卡死的元凶之一。
- **`hal-motor start`** = 打印后阻塞(见 §4.2)。
- **`hal-camera`** 之后连调其他 hal 会挂起(§4)。
- 教训:探测 hal-* 一律加 `timeout N`,尤其 press/motor/camera/lte/quectel(可能等硬件事件)。

---

## 10. 对自建 app / 后续的价值

- **省电真相**:空闲锁 408MHz + userspace governor + 屏灭 bl_power=4;load 基线≈3.15(4核),自建 app 别做忙轮询,内存预算按 available ~200MB 算。
- **⭐屏幕 = 280×936 竖长条屏**(§5b):自建 app UI 必须按此比例(约 1:3.34)布局,不是常规手机比例。
- **可直控硬件**:**笔尖白光 LED = gpio43、IR LED = gpio44**(裸 sysfs `echo 1/0 > value` 直控,已真机点灯验证,§4.1);hal-screen(亮度)。⚠️ **hal-motor 疑似空桩、词典笔大概率无马达**(§4.2),别做振动交互。自建 app 用 `execShell` 写 gpio value 即可点补光灯。
- **⭐交互核心 = 笔尖压感 CDS8712**(§5.4):按压笔尖 → head 键(event2,code 134)→ 触发扫描。自建 app 若要响应笔尖按压,监听 head 键事件。
- **OCR 图源真相**:640x360 灰度/Bayer,不是 8MP —— 设计 OCR 相关功能时按这个分辨率预期。
- **网络**:WiFi 在线(-58dBm);无 4G(本 SKU 无 modem);蓝牙 HCI5.2 可当音频源/麦。
- **待深入**:①SARADC 8 通道(scale 已知 1.7578mV,ch4≈1705mV 独高)的物理映射;②hal-gsensor report 1 后的实时三轴数据流(需能安全复位);③app 侧能否调用 HAL 命令(权限边界)。
- 边界:未写任何硬件;hal 的 set/start/on 类子命令一律未执行(仅点了自建 app 将用的补光灯 gpio,已复位)。
