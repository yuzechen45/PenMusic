# docs/ 文档总览

按主题分五个区,信息密度从高到低:

## 01-hardware-research/(硬件研究,7 篇)

针对 Y02-1 设备的硬件/系统/服务接口的深度研究,均基于真机 root adb 只读侦察 + `strings`/反汇编。每篇独立成文,可按需查阅。

| 文件 | 主题 |
|---|---|
| [system-architecture.md](01-hardware-research/system-architecture.md) | 整机架构(OS / 进程 / 库 / AI 能力 / 服务) |
| [interfaces.md](01-hardware-research/interfaces.md) | 硬件/软件接口全景(input/摄像头/音频/电源/分区/`miniapp_cli` 命令/Falcon 服务协议) |
| [services-and-database.md](01-hardware-research/services-and-database.md) | Falcon 服务反汇编级协议 + 系统 SQLite 数据库 |
| [hardware-dynamic.md](01-hardware-research/hardware-dynamic.md) | 硬件动态实测(电源/CPU/DVFS/HAL 命令/背光/传感器/摄像头/音频) |
| [hardware-batch2.md](01-hardware-research/hardware-batch2.md) | 硬件第二批(触摸/蓝牙/扬声器/SARADC) |
| [dual-camera.md](01-hardware-research/dual-camera.md) | 双摄 + 连续取流(纠正早期 336×216 GRAY8 误判) |
| [system-keyboard.md](01-hardware-research/system-keyboard.md) | 系统键盘/输入法调用方法(本机 im not support) |

## 02-reverse-engineering/(逆向工程,7 篇)

针对小P老师/有道词典/自建 miniapp 的逆向分析与实现记录。

| 文件 | 用途 | 推荐顺序 |
|---|---|---|
| [handoff.md](02-reverse-engineering/handoff.md) | 2026-07-10 工作交接(最权威,新人首选) | 1 |
| [master-analysis.md](02-reverse-engineering/master-analysis.md) | 逆向全链路权威分析(OCR/网络/小P/自建 app 网络能力/历史记录) | 2 |
| [native-modules-api.md](02-reverse-engineering/native-modules-api.md) | 原生 JS 模块 API 全表(19 个 core 模块 + 方法详表) | 3 |
| [newmini-report.md](02-reverse-engineering/newmini-report.md) | newmini 逆向综合报告(2026-07-07) | 4 |
| [newmini-summary.md](02-reverse-engineering/newmini-summary.md) | newmini 项目总结(接手即用,2026-07-07) | 5 |
| [ocr-implementation.md](02-reverse-engineering/ocr-implementation.md) | OCR 扫描取词实现专项交接(2026-07-07) | 6 |
| [falcon-service-auth.md](02-reverse-engineering/falcon-service-auth.md) | Falcon 服务授权边界(第三方能用 `$service_proxy` 客户端) | 7 |

## 03-reference/(参考文档,2 篇)

| 文件 | 内容 |
|---|---|
| [lvgl-poc.md](03-reference/lvgl-poc.md) | LVGL 直接自绘界面 PoC(替代开机动画的底层路线) |
| [miniapp-ref.md](03-reference/miniapp-ref.md) | 官方 miniapp 参考源码(JSAPI 实现范例) |

## 04-posc-docs/(第三方文档)

完整的 POSC Falcon 框架开发文档(105 个页面),从原 `system/posc-docs/` 整目录搬迁。包含 UI 组件/CSS/事件/JSAPI/调试/系统环境等所有章节。

入口: [04-posc-docs/INDEX.md](04-posc-docs/INDEX.md)

## 99-archive/(归档区)

不推荐常规阅读,仅在需要回查"为什么之前那样写"时查阅:

| 子目录 | 内容 |
|---|---|
| [2026-07-05-initial-research/](99-archive/2026-07-05-initial-research/) | 2026-07-05 早期调研 3 篇(被后续细粒度报告替代) |
| [superseded-by-newer/](99-archive/superseded-by-newer/) | 自我声明过期或被新版取代的 3 篇 |
| [subagent-investigation-logs/](99-archive/subagent-investigation-logs/) | 7 份子代理调查过程日志(结论已整合到正式报告) |

详见 [99-archive/README.md](99-archive/README.md)。