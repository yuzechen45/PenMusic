# 词典笔 Y02-1 上跑 LVGL —— PoC 成功记录

> 日期:2026-07-06
> 设备:有道词典笔 Y02-1(SKU `OVERHEAD_Y02-1_SKU_CHN_PLUS`,固件 4.34.0)
> 目标:验证能在这台词典笔上用 LVGL 自己画界面,为后续「UEFI 式早期开机动画」打基础
> 结论:**PoC 成功**。交叉编译的 LVGL 程序在真机上完整渲染,framebuffer 262077/262080 像素非零,两次运行完全复现。

---

## 一、最终验证结果

- `lvgl_poc` 在真机独占 `/dev/dri/card0`,跑 `lv_demo_widgets()`,完整生命周期无崩溃
- 运行时自检 `sizeof(lv_disp_drv_t)=160`,与真机 `.so` 完全一致(见下 ABI 章节)
- 退出前 dump 整块 dumb buffer 到 `/userdata/lvgl_fb.raw`,拉回主机转 PNG:
  - `lvgl_fb.png` / `lvgl_fb2.png`(两次运行,像素统计一致 262077/262080 非零)
  - 证明 LVGL 像素真切写入 framebuffer,颜色格式(XRGB8888)正确
- **关键教训**:之前肉眼「看不到画面」不是渲染失败,是**背光亮度为 0**。验证前必须先点亮背光。

---

## 二、设备显示栈(已探明)

| 项 | 情况 |
|---|---|
| LVGL | `/usr/lib/liblvgl.so` 已**预装**,v8.3.x,纯软件渲染(只有 `lv_draw_sw_*`,未接 Mali GPU),另有 `liblvgl_demos.so` |
| 显示接口 | **DRM/KMS**(`/dev/dri/card0`),**无 `/dev/fb0`**,**无 compositor**(无 Weston/Wayland) |
| 面板 | MIPI-DSI,物理 **280×936**(竖屏;正常横用即 936×280),VOP2 驱动 |
| CRTC/plane | crtc id=68,connector id=124(DSI-1),encoder id=123;VOP2 有 4 个 Esmart plane,支持 XR24/AR24 |
| DRM master | 正常运行时 **miniapp 独占 card0**;`main`(SoundPlayer)开的是 card1 |
| ABI | aarch64,glibc 2.36,Buildroot 2021.11,kernel 5.10 builtin DRM(开机即 ready) |
| 背光 | `/sys/class/backlight/backlight/brightness`,范围 0-255。**实验期间发现会被置 0** |

---

## 三、锁定的 ABI 配置(最关键的发现)

设备 `liblvgl.so` 被 strip,无版本号、无 `lv_conf.h`。通过**反汇编真机 `.so` 交叉验证**锁定配置:

```c
#define LV_COLOR_DEPTH      32   // lv_color_t = 4字节 XRGB8888,和 VOP2 XR24 直接对齐免转换
#define LV_USE_LARGE_COORD  1    // ★关键★ lv_coord_t = int32_t(不是默认 int16_t)
#define LV_USE_USER_DATA    1
#define LV_TICK_CUSTOM      1    // 真机用自定义 tick,lv_tick_inc 未编入 .so,不可调用
#define LV_USE_DEMO_WIDGETS 1    // 仅为让头文件声明出原型,函数体在 liblvgl_demos.so
```

### 验证方法与证据
反汇编 `lv_disp_drv_init`(地址 0x62258,nm+readelf 交叉确认):
```
mov x1, #0xa0          → memset(drv, 0, 160) ⇒ sizeof(lv_disp_drv_t)=160
x0=0xf0_00000140; str [x19]     → hor_res=320(off0) + ver_res=240(off4) 一次8字节写
str x0=-1, [x19,#8]             → physical_hor/ver_res=-1 (off8)
str xzr, [x19,#16]             → offset_x/y=0 (off16)
str 0xa8, [x19,#144]           → draw_ctx_size=168 (off144)
```
`hor_res@0 / ver_res@4`(间距4字节)只有在 `lv_coord_t=int32_t` 时成立 → 证明固件开了
`LV_USE_LARGE_COORD=1`。用此配置在 host 编译验证 `sizeof(lv_disp_drv_t)==160`,
6 个字段偏移全部吻合。**若用官方默认配置(int16 坐标),结构体会整体错位 8 字节,
调用真机 `lv_disp_drv_init` 会 memset 越界踩栈 → 崩溃。**

---

## 四、构建环境与依赖链

- 交叉工具链:WSL Ubuntu + `aarch64-linux-gnu-gcc 15.2.0` + `libdrm-dev`(host 头文件)
- 链接用的 sysroot(全部从设备 `/usr/lib` 拉取,运行时设备原生就有,无需 LD_LIBRARY_PATH):
  - `liblvgl.so` `liblvgl_demos.so`
  - `libdrm.so.2.4.0`
  - `libfreetype.so.6.17.4`(liblvgl 隐式依赖,非 NEEDED,运行时同进程提供)
  - `libpng16.so.16.37.0` `libz.so.1.2.11`(freetype 的下游依赖)
- LVGL 头文件:官方 v8.3.11 源码 tarball(`src/` 全套,437 文件)

编译命令核心:
```
aarch64-linux-gnu-gcc -c -I. -I<lvgl-8.3.11> -I/usr/include/libdrm drm_disp.c main.c
aarch64-linux-gnu-gcc *.o -L<sysroot> -Wl,-rpath-link,<sysroot> \
    -llvgl -llvgl_demos -ldrm -lfreetype -lpng16 -lz -o lvgl_poc
```

---

## 五、代码说明

- `drm_disp.c/.h` — 极简 DRM/KMS 显示驱动:
  - 打开 card0 → drmSetMaster → 找 connected connector/crtc → 创建 dumb buffer(bpp32)
  - drmModeAddFB(XRGB8888) → mmap → drmModeSetCrtc 绑定
  - `drm_disp_flush()`:LVGL flush 回调,按行 memcpy 到 mmap 区(色深匹配,无需转换)
  - `drm_disp_dump()`:退出前 dump framebuffer 取证
- `main.c` — lv_init → 注册 draw_buf/disp_drv(整屏单缓冲)→ lv_demo_widgets → lv_timer_handler 循环
- `lv_conf.h` — 上面锁定的配置(基于 v8.3.11 模板改)

---

## 六、DRM master 抢占的实际行为(重要)

- DRM 单 master:同一时刻只有一个进程能 commit。正常时 miniapp 占着 card0。
- 系统有 `guardian_run` 守护:`killall miniapp` 后会被 `guardian_run /usr/bin/runDictPen`
  在数秒内**自动复活**并抢回 master(表现为 `drmSetMaster: Device or resource busy`)。
- 干净独占窗口的做法:先 `kill -9 <guardian_run runDictPen 的 pid>` 切断复活,再杀 miniapp。
- 恢复设备:`guardian_run /usr/bin/runDictPen`(需带 runDictPen 内的完整 LD_LIBRARY_PATH 环境),
  或直接重启设备(最稳,S01systeminit 会完整拉起)。

### 手动运行验证的完整流程
```sh
# 1. 点亮背光(否则看不到)
echo 150 > /sys/class/backlight/backlight/brightness
# 2. 切断守护 + 杀 miniapp 拿独占窗口
kill -9 <pid of "guardian_run /usr/bin/runDictPen">
killall -9 miniapp
# 3. 跑(第2参数=运行秒数)
/userdata/lvgl_poc /dev/dri/card0 8
# 4. 恢复
/usr/bin/guardian_run /usr/bin/runDictPen &
```

---

## 七、下一步:UEFI 式早期开机动画

用户目标是「在 init.d 之前开机播自己的动画」。时序可行性已确认:
- DRM 内核 builtin,开机即 ready;DRM master 进程退出即释放
- 只要自定义 LVGL 程序在 `S01systeminit` 拉起 miniapp **之前**跑完退出,即可独占屏幕画动画

待解决的集成问题(rootfs 是 erofs 只读,`/etc/init.d` 改不了):
- **方案A**:重打包 erofs 分区,插入比 S01systeminit 更早的 `S00bootanim`(有 A/B 槽可回滚)
- **方案B**:复用设备已有的 bind-mount 机制(`/usr/bin/bluealsa`、`/etc/input-event-daemon.conf`
  就是被 p12/userdata 的文件 bind 覆盖的)在可写区放脚本,不碰系统分区(需先查清触发点是否够早)

另:早期动画应考虑先自己 `drmSetMaster` 并在结束时把屏交还,同时确保背光已点亮。

---

## 八、文件清单

| 文件 | 说明 |
|---|---|
| `drm_disp.c` / `drm_disp.h` | DRM/KMS 显示驱动 + dump |
| `main.c` | PoC 主程序(跑 lv_demo_widgets) |
| `lv_conf.h` | 锁定的 LVGL v8.3 配置 |
| `lvgl_poc` | 编译好的 aarch64 可执行文件(72848 bytes) |
| `lvgl_fb.png` / `lvgl_fb2.png` | 两次运行的 framebuffer 取证图(渲染成功证据) |
