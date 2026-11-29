# POSC 开发文档 (Markdown 版) 导航索引

> 源站点: https://docs.posc.net/  |  转换时间: 2026-07-05
> 共转换 **105** 个文档页面为 Markdown(2 个页面服务端缺失, 见 [检测报告](_REPORT.md))。

## 介绍
- [文档介绍](aboutfile.md)
- [Falcon 小程序框架介绍](index.md)
- [垂直产品演示效果](show.md)

## 快速开始
- [简单上手流程](quick/simple.md) ⚠️(404, 服务端缺失)
- [开发环境安装](quick/env.md)
- [更多支持](quick/addts.md)
- [开发插件](quick/vscode.md)
- [命令行工具](quick/commandline.md)
- [miniapp_cli 指令介绍](quick/cli.md)

## 应用开发
- [应用生命周期](app/life.md)
- [全局&应用对象](app/global.md)

### UI 组件
- [前端基础组件](app/ui/base.md)
- [\<div>](app/ui/div.md) · [\<text>](app/ui/text.md) · [\<image>](app/ui/image.md) · [\<scroller>](app/ui/scroller.md)
- [\<image-frame>](app/ui/image-frame.md) · [\<input>](app/ui/input.md) · [\<textarea>](app/ui/textarea.md)
- [\<slider>](app/ui/slider.md) ⚠️(404) · [\<richtext>](app/ui/richtext.md) · [\<canvas>](app/ui/canvas.md)
- [\<lottie>](app/ui/lottie.md) · [\<qrcode>](app/ui/qrcode.md) · [\<modal>](app/ui/modal.md) · [\<seekbar>](app/ui/seekbar.md)
- [图片扩展功能](app/pic.md)

### CSS 样式
- [通用样式](app/css/common/common.md) · [盒模型](app/css/common/box.md) · [Flexbox](app/css/common/flex.md)
- [Transition](app/css/common/transition.md) · [Transform](app/css/common/transform.md) · [线性渐变](app/css/common/line_grad.md)
- [阴影 box-shadow](app/css/common/shadow.md) · [其它基本样式](app/css/common/other.md)
- [文本样式](app/css/text.md) · [字库配置](app/css/font.md) · [CSS单元](app/css/css-base.md)
- [CSS动画](app/css/css-animation.md) · [Less支持](app/css/less.md) · [CSS切换-多主题](app/css/theme.md)
- [多分辨率自适应机制](app/css/css-screen.md)

### 事件
- [通用组件事件](app/event/common.md) · [页面跳转](app/event/jump.md) · [全局事件](app/event/global.md)
- [模块事件](app/event/model.md) · [左滑事件](app/event/touch.md)

### 模拟器
- [模拟器介绍](app/simulator/intro.md) · [模拟器注意事项](app/simulator/attention.md)

### 模块调用
- [如何使用页面模块](app/modelUse/use.md)

## JSAPI
- [系统级别 JSAPI](jsapi/system/system.md)

### 文件 & 加解密
- [fs-文件操作](jsapi/system/file_crypto/fs.md) · [storage-kv存储](jsapi/system/file_crypto/storage-kv.md)
- [sqlite-数据库](jsapi/system/file_crypto/sqlite.md) · [zip-压缩/解压](jsapi/system/file_crypto/zip.md) · [crypto-加解密](jsapi/system/file_crypto/crypto.md)

### 容器框架服务
- [nav-页面导航](jsapi/system/falcon/nav.md) · [应用和页面管理](jsapi/system/falcon/pages.md) · [am-应用栈管理](jsapi/system/falcon/am.md)
- [pm-应用包管理](jsapi/system/falcon/pm.md) · [updater-应用升级](jsapi/system/falcon/updater.md)

### Walos 扩展 JSAPI
- [总览](jsapi/bashi/bashi.md) · [算法](jsapi/bashi/algm.md) · [文件操作扩展](jsapi/bashi/file.md) · [音视频](jsapi/bashi/mpp.md)
- [本地视频播放](jsapi/bashi/mplayer.md) · [网络](jsapi/bashi/nm.md) · [gpio](jsapi/bashi/gpio.md) · [串口](jsapi/bashi/uart.md)
- [mqtt](jsapi/bashi/mqtt.md) · [http](jsapi/bashi/http.md) · [httpserver](jsapi/bashi/httpserver.md) · [刷卡](jsapi/bashi/nfc.md)
- [身份证](jsapi/bashi/pid.md) · [看门狗](jsapi/bashi/wdt.md) · [时间](jsapi/bashi/time.md) · [其它](jsapi/bashi/misc.md) · [webrtc](jsapi/bashi/webrtc.md)

### JSAPI 扩展方案 v2
- [hello模块封装讲解](jsapi/ext/hello.md) · [入参和解析](jsapi/ext/params.md) · [如何编译](jsapi/ext/compile.md)

### 容器框架服务 / 其它
- [容器全局信息](jsapi/env/main.md) · [容器全局信息2](jsapi/env/global.md)
- [模拟器混入 mkck jsapi 代码](jsapi/mock_jsapi.md) · [JSAPI私有库与共享库使用说明](jsapi/jsapi_use_mode.md)
- [编译不同arch架构下私有库的amr包方案](jsapi/arch.md)

## 开源案例
- [公版案例](opensource/case1.md) · [智能闹钟](opensource/case2.md) · [智能空调](opensource/case3.md)
- [时钟](opensource/case4.md) · [智能手表](opensource/case5.md) · [厂测案例](opensource/case6.md)

## 优化 & 调试
### Chrome 调试
- [App调试技巧](debug/chrome/app.md) · [使用chrome浏览器调试](debug/chrome/chrome.md) · [DOM节点调试](debug/chrome/dom.md)

### 性能优化
- [性能调试分析](debug/performance/analysis.md) · [卡片圆角性能损耗](debug/performance/loss.md)

### 内存调试
- [内存泄漏分析](debug/memory/leak.md) · [应用内存泄漏问题排查一](debug/memory/leak_screen.md)

### 测试相关
- [monkey测试](debug/test/monkey.md)

## 系统环境 & 编译
- [系统配置](system_env_compile/sys_conf.md) · [不同系统适配要求](system_env_compile/ui_fit.md) · [Linux系统库依赖](system_env_compile/linux.md)
- [设备预置包配置说明](system_env_compile/preset.md) · [应用更新](system_env_compile/update.md)

## FAQ
- [开发环境](faq/env.md) · [配置alias目录别名](faq/alias.md)

---

## 附加文件
- [侧边栏源文件](_sidebar.md) — 原站导航结构
- [检测报告](_REPORT.md) — 文档下载与资源链接可用性完整报告
- [_link_report.json](_link_report.json) — 链接检测结果(机器可读)
- [_download_manifest.json](_download_manifest.json) — 下载清单(机器可读)
