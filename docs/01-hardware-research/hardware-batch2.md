# 词典笔硬件实测·第二批(触摸/蓝牙/扬声器/SARADC) — 2026-07-09

> 研究人:Cursor AI(hwprobe worker)。设备 SN MF53000010611244,固件 4.34.0,root,adb 已解锁。
> 方法:root adb 侧只读/低副作用命令(evtest/hciconfig/btmgmt/aplay/sysfs)。
> 铁律·禁止臆测:凡『为什么/机理』无实测或无驱动/devicetree 依据的,均标『推测』或不写。

---

## 0. 一句话结论

四项里 **触摸屏、蓝牙扫描、扬声器出声** 三项实测打通(扬声器已由用户耳听确认"嘟"一声出声);**SARADC** 8 通道原始值读到了,但**每通道接什么在 devicetree 里没有 io-channel 消费者声明**,故不臆测各通道用途。电池不走 SARADC,走 PMIC RK817 电量计(附带实测)。

---

## 1. 触摸屏(sitronix SPI)✅

- 设备节点:**`/dev/input/event4`**,name `sitronix_ts_spi`,bus `0x1c`(SPI),挂 `ff220000.spi/spi0.0`。
- 属性:`INPUT_PROP_DIRECT`(直接触摸屏,非触摸板)。
- **坐标范围(evtest 实读 ABS 轴)**:

| 轴 | code | Min | Max |
|---|---|---|---|
| ABS_MT_POSITION_X | 53 | 0 | **279** |
| ABS_MT_POSITION_Y | 54 | 0 | **935** |
| ABS_MT_SLOT | 47 | 0 | **1** |
| ABS_MT_TRACKING_ID | 57 | 0 | 2 |
| ABS_MT_TOUCH_MAJOR | 48 | 0 | 255 |
| ABS_MT_PRESSURE | 58 | 0 | 255 |

- **与屏幕对应**:触摸 X∈[0,279]、Y∈[0,935] 与屏幕 **280×936** 严格 1:1(逐像素),无需缩放。
- **多点**:ABS_MT_SLOT max=1 → **2 点触控**(slot 0/1)。
- 附带:该触摸节点还上报一组 EV_KEY(KEY_W/E/U/O/S/L/Z/C/V/M、方向键 UP/DOWN/LEFT/RIGHT、KEY_POWER、BTN_TOUCH)。这些按键码由触摸驱动一并注册(手势/边缘键的具体映射未实测,不臆测)。

---

## 2. 蓝牙(Bestechnic UART HCI)✅

- Controller:**`hci0`**,BD Address **`44:33:CB:04:A8:3A`**,Bus **UART**。
- 芯片厂商:**Bestechnic(Shanghai),Ltd (688)**;HCI/LMP **5.2**。
- 名称:`YDPen:MF53000010611244`;Class `0x480000`(Service: Capturing, Telephony)。
- BlueZ 用户态版本:**5.58**(`bluetoothctl`/`btmgmt` 均 5.58)。**`bluetoothd` 未安装/未跑**(ps 无、`bluetoothd --version` not found)→ 用 `btmgmt`(直连 mgmt socket)而非 bluetoothctl 扫描。
- **扫描实测(`btmgmt find`,BR/EDR+LE)**:秒级抓到大量 BLE 周边设备,链路确通。样例(MAC / 名字 / RSSI):

| MAC | 名字/类型 | RSSI |
|---|---|---|
| 34:FA:1C:35:27:79 | **Mijia Scale S400 2779** (LE Public) | -68 |
| D1:14:5A:27:96:95 | **BYD BLE3** (LE Random) | -87 |
| 10:23:81:45:0E:ED | **LX79408914** (LE Public) | -85 |
| 62:F6:79:01:CB:18 | (LE Random, eir 62B) | -50 |
| 65:2B:10:B5:09:0F | (LE Random, eir 62B) | -50 |
| 70:5F:F2:C6:D8:4A | (LE Random, eir 63B) | -87 |

- 经典 inquiry(`hcitool scan`)本次无返回(周边无可被发现的经典设备,不代表链路问题);`hcitool lescan` 报 `Set scan parameters failed: I/O error`(推测:内核 mgmt 已接管 LE 扫描,旧式 hci ioctl 被拒——**推测**,未深究);**`btmgmt find` 正常**。
- 还原:扫描进程超时退出后 discovery 自动停止;`btmgmt info` 复查 `current settings: powered bondable ssp br/edr le secure-conn`——与开测前一致,**未新增 discoverable、未改 power 状态**。

---

## 3. 扬声器(AW883xx 智能功放)✅ 用户耳听确认出声

- `aplay -l`:**card 0 `rockchipaw883xx`**(rockchip-aw883xx),device 0 `dailink-multicodecs aw883xx-aif-1-34-0`。播放设备号 **`hw:0,0`**。
- 混音器(card0)关键控件:`Speaker Switch`(实测 **on**)、`aw_dev_0_switch`(**1**)、`aw_dev_0_rx_volume`(INTEGER 0–1023,实测值 0)、`Master`/`Headphone`/`Headset Mic`/`Main Mic Switch` 等。
- 测试:`sox` 生成 3s / 48kHz / 立体声 / 16bit / 1kHz 正弦(gain -6dB)→ `aplay -D hw:0,0` 播放。aplay 正常识别并 `Playing WAVE ... Rate 48000 Hz, Stereo`,进程正常结束(RC ok)。
- **未改任何混音器值**(只读取、未 set),播放后 `Speaker Switch` 仍 on。
- ✅ **用户耳听确认出声**(2026-07-09):用户反馈听到"嘟的一声"1kHz 测试音 → 扬声器播放链路(card0 `hw:0,0` AW883xx)实测打通,**当前混音器默认值即可出声**(`aw_dev_0_rx_volume` 读到 0 但仍有声 → 0 非静音;其确切增益语义未在驱动确认,不臆测)。

---

## 4. SARADC(RK3562 8 通道)✅ 读到值,通道用途不臆测

- 节点:**`ff730000.saradc`**(devicetree `saradc@ff730000`),iio `iio:device0`,8 路 `in_voltage0..7_raw`。
- **scale = 1.7578125 mV/LSB**(=1800/1024)→ 10bit、VREF≈1.8V(由 scale 反推,算术)。
- 两次读数(raw,间隔数秒):

| 通道 | 读1 | 读2 | ≈电压(read2×scale) |
|---|---|---|---|
| ch0 | 556 | 554 | 974 mV |
| ch1 | 465 | 459 | 807 mV |
| ch2 | 553 | 553 | 972 mV |
| ch3 | 464 | 456 | 802 mV |
| ch4 | **969** | **971** | **1707 mV** |
| ch5 | 474 | 469 | 824 mV |
| ch6 | 472 | 465 | 817 mV |
| ch7 | 472 | 425 | 747 mV |

- **各通道接什么 = 未声明**:遍历 `/sys/firmware/devicetree/base` **没有任何 `io-channels`/`io-channel-names` 消费者节点**(既无 `adc-keys` 按键 ADC,也无 `adc-battery`)。因此**不臆测**「哪个通道是电池/按键/耳检」。仅可观察:多数通道读数在 425–556 间小幅漂动(读2 相对读1 普遍下降几个 LSB),ch4 稳定偏高(~970)。这些是现象,不推断成因。
- 电池**不经 SARADC**:见 §5。

---

## 5. 附带实测:电池 / 电源(PMIC RK817 电量计)

- `/sys/class/power_supply/`:`ac` / `battery` / `usb` 三个。
- **battery**:type Battery,**capacity 100%**,**voltage_now 4357000 µV(4.357V)**,status Full。
- 充电路径:dmesg `rk817-bat` 大量日志 → 电量计是 **PMIC RK817**(i2c-0 `0-0020`)内置,`voltage_k=70 voltage_b=14`,`ac_online=0, usb_online=1`(当前 USB 供电)。**非 SARADC 采样**——这解释了为什么 SARADC 没有电池 io-channel 消费者。

---

## 6. 现场还原与遗留

- 蓝牙:未改 power/discoverable,扫描已停,状态同开测前。
- 音频:未改任何混音器值;测试 wav 已删。
- SARADC/触摸/电池:纯只读。
- 设备端临时脚本 `/tmp/_hwprobe2*.sh`、测试音 `/tmp/_sine1k.wav` 已删;本地临时脚本已删。
- 未碰 led_control(保持其当前未绑定状态)、未重启、未 killall。
- 扬声器出声已由用户耳听确认(见 §3),无遗留。

---

## 7. 下一步(可选)

1. SARADC 通道用途:如需确认,可在插拔耳机/充电/按键时逐通道 diff 观察哪路跳变(行为实测,仍不写死机理),或反 `hal-*`/原厂 so 里对 iio 通道的引用。
3. 触摸手势键(KEY_W 等)映射:实际划动时 evtest 抓 code 序列。
