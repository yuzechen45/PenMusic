# 03-reference/(参考文档)

| 文件 | 内容 |
|---|---|
| [lvgl-poc.md](lvgl-poc.md) | LVGL 直接自绘界面 PoC(`system/reverse/lvgl_poc/`) |
| [miniapp-ref.md](miniapp-ref.md) | 官方 miniapp 参考源码(`system/reverse/miniapp_ref/`) |

## LVGL 自绘界面 PoC

绕过 miniapp 引擎,直接用 `/usr/lib/liblvgl.so`(v8.3.x,设备已预装)做底层渲染。PoC 已成功:交叉编译的 LVGL 程序在真机独占 `/dev/dri/card0` 完整渲染。

**关键发现**:固件 `LV_USE_LARGE_COORD=1`(坐标 int32_t,非默认 int16_t)。用默认配置交叉编译会结构体错位踩栈崩溃。

**用途**:替代开机动画(早期 S01systeminit 之前的动画)的底层路线;为自定义系统级 UI 铺路。

## miniapp_ref(官方参考源码)

官方 `miniapp_ref/jsapi/src/` 含完整 JSAPI 实现范例,可作为第三方 app 调用原厂能力的参考:

- `ScanInput/ScanInput.cpp` —— 轮询 history.db 检测新词
- `JSIME.cpp` —— 自带原生拼音 IME 实现
- `softKeyboard/` —— 自建屏上键盘 UI 参考
- `langningchen.js` 桩 —— 模拟器用的 mock 模块(新工程构建产物已含)
- `Database/` —— 完整 SQLite 封装(Table/Insert/Select/Update/Delete/Size)

**注意**:设备实跑的 `device_langningchen.so` 是另一版本(`Fetch` 不在源码导出列表里)。如需用 ScanInput/Database 需真机探测 `LNC exports=[...]`。