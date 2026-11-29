# 词典笔双摄 + 连续取流研究 (2026-07-09)

> 研究人:Cursor AI。设备 SN MF53000010611244,固件 4.34.0,root,adb 已解锁。
> 方法:root adb 侧 `media-ctl`/`v4l2-ctl`/`dmesg`/perl 读 SysV shm + PC 端 ffmpeg 渲染。
> 铁律·禁止臆测:凡『为什么/机理』无实测或无驱动/devicetree 依据的,均标『推测』或不写。
>
> **本文修正了 `EXPERIMENT_camera_capture_20260709.md` 的两处早期误判**(见 §0),那份仍留档作为过程记录。

---

## 0. 关键修正(推翻早期结论)

早期实验(EXPERIMENT_camera_capture_20260709.md)有两点是**误判**,本轮用 v4l2/media 拓扑 + dmesg 实证纠正:

| 早期结论 | 实测纠正 | 证据 |
|---|---|---|
| CaptureFrame/COCR 的图来自**后摄 GC08A8** | 实际来自**前摄 SC2356**(video22) | media 拓扑 video22←rkcif-mipi-lvds←`m00_f_sc2356`;CaptureFrame `/proc/<pid>/fd` 持有 video22;取像期 dmesg 只有 `sc2356 s_stream` | 
| COCR 帧是 **336×216 GRAY8** | 实际是 **168×288 NV12**(CaptureFrame 把 video22 的 288×168 转置成竖向 168×288 写入 COCR) | v4l2 报 video22=288×168 NV12;COCR 帧按 168×288 NV12 渲染出连贯图(Y平面行差分 W=168 rowdiff 0.96 断档最低);336×216 是 168×2 半对齐+NV12当GRAY8 的误读 |

**教训**:字节数相等(288×168×1.5 = 336×216×1 = 72576)时,靠"行差分"猜宽度不可靠。应以 v4l2 驱动报告的格式为准,渲染验证要用多个候选交叉比对,别拿一张"看着像"的就下结论。

---

## 1. 双摄拓扑(media-ctl / v4l2 实测)

设备**两颗摄像头**,各自独立 ISP 虚拟管线:

| 摄像头 | 传感器 subdev | i2c | ISP 管线 | 采集 video 节点 | 分辨率/格式(v4l2) | 用途(推测) |
|---|---|---|---|---|---|---|
| **前摄** | `m00_f_sc2356`(2MP) | 5-0030 | rkcif-mipi-lvds → rkisp-vir0 | **/dev/video22**(mainpath) | **288×168 NV12** | CaptureFrame 常驻拉流(预览/手势?**推测**) |
| **后摄** | `m01_b_gc08a8`(8MP)+ DW9714 VCM 对焦 | 2-0031 | csi2 → rkisp-vir1 | **/dev/video29**(mainpath) | **3264×2448 NV12**(native 8MP) | 笔尖 OCR(**推测**,与高分辨率+对焦一致) |

- 4 个 media 节点:media0/media1(csi2/rkcif 前端),media2=rkisp-vir0(video22-26),media3=rkisp-vir1(video29-33)。
- subdev 命名 `_f_`/`_b_` = front/back(驱动命名,非实测物理朝向;物理哪个朝笔尖未拆机确认→**推测**后摄=笔尖)。

---

## 2. 前摄 SC2356 连续取流(COCR)✅

- CaptureFrame(常驻,`guardian_run runCapFrame` 看护)默认空闲,出流三要素同早期实验:后台 `hal-camera` 使能 + 直写 `/dev/input/event2`(code=134)触发 + `len_onoff.sh on` 补光。
- **COCR SysV shm**(key `0x434f4352`,总 **18,587,680 B**):
  - 4096B 全局头,魔数偏移 16 为 ASCII **"COCR"**(`52 43 4f 43`)。实测全局头字段(LE u32):off0/off4 = 一对计数/读写指针(每次读都在变),off8=`0x00011b90`=72592(帧步长),off12=`0x012c0100`,off32=`0x1020`=4128、off36=`0x10`=16、off40=`0x00011b80`=72576(帧数据大小)。
  - 帧步长 72592B(16B 帧头 + 72576B 数据);(18587680−4096)/72592 ≈ **256 帧环形缓冲**。
- **连续取流已证实(live)**:
  - 全局头 off0 计数器随每次触发推进(实测序列 47→237→20→61→101,mod 256 回绕)。
  - 连续抓 3 帧数据 diff:f0≡f1(读太快同帧),**f1 vs f2 差 17,518 / 72,576 字节(≈24%)** → 画面在实时变化,不是冻结帧。
  - 证据:`hwprobe/shots/stream_f0.png`、`stream_f2.png`(两帧内容不同)。
- ✅ **几何已解出:COCR 帧 = 168×288 NV12(竖向,宽高相对 video22 转置)**。
  - v4l2 video22 报 288×168 NV12(landscape,bytesperline=288),但 CaptureFrame 写进 COCR 时**转置成 168 宽 × 288 高**(正好对应竖长条屏方向)。
  - **判据(行差分,非臆测)**:对 Y 平面(前 48384B)按整除宽度扫相邻行差,**W=168 → rowdiff 0.96**(近乎完美行相关,断档第一);次低 W=336(=168×2)rowdiff 1.44 是半对齐假象;288 反而 rowdiff 26.7。
  - 按 **168×288 NV12** 渲染 → **连贯自然灰度图**(皮肤纹理/平滑过渡,无条纹)。证据 `hwprobe/shots/PROOF_sc2356_front_168x288_NV12.png`。
  - 早期"336×216 GRAY8 皮肤纹理图"是误读(336=168×2 半对齐 + 把 NV12 当 GRAY8 → 底部灰带其实是 CbCr 平面)。
  - 帧数据从 COCR 槽偏移 4112 起读 72576B(=168×288×1.5),标准 NV12,可直接 ffmpeg `-pix_fmt nv12 -s 168x288`。

---

## 3. 后摄 GC08A8 直接抓帧(video29)✅

- 不经 CaptureFrame,直接 `v4l2-ctl -d /dev/video29 --set-fmt-video=3264x2448 NV12 --stream-mmap --stream-count=3 --stream-to=...`:
  - 成功抓到 **3 帧 @ 3264×2448 30fps**(dmesg 见 gc08a8 stream on),单帧 11,985,408 B(=3264×2448×1.5,标准 NV12)。
  - ffmpeg 按 3264×2448 NV12 渲染 → **正常自然图像**(偏暗+右侧补光渐变,因镜头当时对着近处无焦点物;是真传感器帧,非全零非噪声)。
  - 证据:`hwprobe/shots/gc08a8_back_8MP_816x612.png`(缩放版)。
- **结论**:后摄 GC08A8 可经 v4l2 标准路径独立取流,格式是**标准 NV12**,直接可用;不依赖 CaptureFrame/COCR、不依赖 event2 触发。这条路比前摄 COCR 干净得多。

---

## 4. 现场还原与遗留

- 相机已复位:hal-camera 已 pkill(0 进程),补光灯 gpio43/44=0(实测)。
- 未碰 led_control(保持其未绑定状态)、未重启、未 killall miniapp。
- 设备端临时脚本 `/tmp/_cam*`、本地临时脚本已清。
- 证据图:`hwprobe/shots/`(stream_f0/f2.png=前摄连续两帧;gc08a8_back_8MP_816x612.png=后摄8MP;多几何测试图 g_*/nv12_*/y_* 供对照)。

---

## 5. 下一步(可选)

1. **前摄 COCR 像素排布**:反 CaptureFrame(`/oem` 下取像进程)看它写 COCR 前做了什么重排;或对 288×168 NV12 试各种 stride(如 line stride 对齐到 320/336)逐一渲染,定出正确排布。当前只差"排布"这一步就能出前摄正常图。
2. **后摄连续流**:video29 已能单帧,`--stream-count=N` 即连续;可做对焦(DW9714 VCM,i2c 2-0031 或 v4l2 focus 控件)扫描测试。
3. **OCR 真实路径**:确认笔尖 OCR 到底走后摄 video29 还是另有 universalscan 服务通道(与本文取流实验独立)。
