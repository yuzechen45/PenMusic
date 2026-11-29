# 实验:笔尖摄像头抓真图端到端验证(2026-07-09)—— 过程记录,含已被纠正的误判

> ⚠️ **本文两处结论已被 `DEVICE_CAMERA_DUAL_20260709.md` 纠正,以那份为准**:
> 1. COCR/CaptureFrame 的图来自**前摄 SC2356(video22)**,不是后摄 GC08A8。
> 2. COCR 格式是 **288×168 NV12**(v4l2 权威),不是 336×216 GRAY8;那张"皮肤纹理"证据图是把带 stride/重排的数据凑到近似宽度的**误读**,不是正确渲染。
> 本文保留作为过程记录(出流三要素、COCR 定位等仍有效)。
>
> 研究人:Cursor AI(hwprobe worker)。设备 SN MF53000010611244,固件 4.34.0,root。
> 原"结论先行"(已纠正):~~真图落在 COCR,格式 336×216 GRAY8~~。真图确在 COCR,但格式/来源见上。

---

## 1. 关键纠正:真图在 COCR,不在 COID

| 共享内存 | key | 大小 | 内容(实测) |
|---|---|---|---|
| COID | `0x434f4944` | 1161760 B | **恒全零**(72576B 首帧仅 57 个非零字节),无论是否使能/预览/取像。之前"video22→COID"的推断在"取真图"这点上**是错的**。 |
| COCR | `0x434f4352` | 18587680 B | **取像触发时写入真图**。每帧 72576B、步长 72592B(16B 帧头+72576B 数据),首帧数据从偏移 4112。全局头魔数 ASCII "COCR"(`52 43 4f 43`)。取像期实测每帧 72571/72576 字节非零。 |

`/dev/shm/` 里的 POSIX 信号量 `sem.ShareRing_434f4944` / `sem.ShareRing_434f4352` 印证这两块都是环形帧缓冲。

## 2. 出流三要素(缺一不可,全部实测)

CaptureFrame(pid 常驻,`guardian_run runCapFrame` 看护)持有 video22(rkisp_mainpath 288×168 NV12)、v4l-subdev2、/dev/rga、event2、POSIX shm `cam_ctrlmsg_camera_ctrlmsg`(控制通道)。它默认**空闲**(CPU 2s 内 0 jiffies),要出流必须:

1. **使能相机**:后台跑 `/usr/bin/hal-camera`(它通过 `libydubus`/ctrlmsg 发 `camera_enable`)。
   - 只发 `preview_on`(`cam_ctrlmsg_test_sender -t 0`)不够:CaptureFrame 日志回 **`Preview is not enable, skip preview`**。必须先 `camera_enable`,而 test_sender 只支持 `-t 0/1`(preview on/off),发不了 enable → 用 hal-camera。
2. **触发取像**:向 `/dev/input/event2`(内核名 `led_control`,即笔尖头键 **code=134**)注入按键按下事件。CaptureFrame 日志随即出现 `capture button press` → `capture path frame recv N (≈90 FPS)`,真帧写入 COCR。
   - 注入用直写 `struct input_event`(aarch64:16B timeval + u16 type + u16 code + s32 value = 24B):`pack("q q S S l",0,0,type,code,val)`。
   - `miniapp_cli injectKey 134` 与 `send_event`(报 "unkown button")在本实验**没触发** CaptureFrame 的取像键回调;直写 event2 才行。
3. **补光**:`/usr/bin/len_onoff.sh on` 点白光(暗环境否则偏黑)。该脚本内部对 RK3562_Y02-1 也走 gpio 补光灯。

## 3. 帧几何定标(行差分法,非臆测)

对首帧 72576B 用"相邻行平均差分最小 = 正确宽度"扫描:

```
w=252  rowdiff=3009      w=288  rowdiff=2846
w=336  rowdiff=157   ← 最小,正确      w=384  rowdiff=3799
w=504  rowdiff=305      w=576  rowdiff=6758
```

→ **336×216 单通道灰度(GRAY8)**。ffmpeg `-pix_fmt gray -s 336x216` 渲染出清晰图(见证据图)。
(注:CaptureFrame 日志里 `Camera calibration 640x360@75,152`、`SC2356 get window 640x360` 是 ISP 裁剪窗口的中间量,与最终写入 COCR 的 336×216 不是同一层,勿混。)

## 4. app 内可行性(hwprobe 已集成)

以上全是 shell 命令,`global.execShell` 能在页面 scope 跑(只是拿不到 stdout;png 落盘后用 `stitch.imageFileToBase64` 上屏)。
- `reverse/hwprobe/src/hw.js` → `cmdGrabHeadCam(raw,png,log)`:一条命令串完成 使能→补光→注入头键→读 COCR→ffmpeg 转 png→收尾(关相机/灭灯)。
- `reverse/hwprobe/src/pages/index/index.vue` → 摄像头卡片「抓真图」按钮调用之,`stitch.imageFileToBase64(png)` 上屏;「关相机/复位」按钮 pkill hal-camera + 灭灯 + rebind led_control。
- 真机复核(不依赖点击,直跑同款命令序列):COCR 首帧 nz=72555,png 33830B,渲染为可辨认灰度图。✅

app 内 `headCamera.controlCameraPreview(true)` / `startCaptureHeadCamera()` 均返回 undefined 且**不出流**(单独调用不满足上面三要素)。故 hwprobe 走 shell 路径,不依赖 headCamera 模块方法。

## 5. ⚠️ 现场状态与遗留(重要)

- **led_control 驱动当前未绑定**。补光灯测试(unbind led_control 抢 gpio43/44)+ 本实验后,运行时 `echo led_control > .../bind` **失败 EBUSY(-16)**(dmesg:`led_control: probe of led_control failed with error -16`,并残留 input10/input11)。已 `unexport` gpio43/44,再 bind 仍 -16。
  - 影响(推测,未逐一实测):笔尖头键(code 134)自动补光/触发扫描的原生链路可能失效,直到重启。
  - **确定性恢复 = 重启设备**(led_control 在 boot 时由 pinctrl 正常绑定)。本 worker 未擅自重启(用户在用设备)。**建议用户方便时重启一次**以复位 led_control。
- 相机已复位:hal-camera 已 pkill(0 进程),补光灯 gpio43/44=0(灭)。
- 证据图与原始数据留档:`reverse/hwprobe/shots/`(PROOF_camera_real_capture_336x216.png、headcam.png、cocr.bin 等)。
- 设备端临时脚本 `/tmp/_cam_*.sh` 已清;本地临时脚本已清。

## 6. 下一步(可选)

1. 重启后确认 led_control 恢复(笔尖按压自动补光正常)。
2. 若要 app 内一键抓图:当前 hwprobe「抓真图」已可用,但注入头键 code=134 是"取像"关键——确认在别的前台 app 场景下 event2 直写是否仍有效。
3. COCR 帧头 16B 结构(每帧序号/时间戳)可进一步反 CaptureFrame 定标,用于连续取流。
