# 99-archive/(归档区)

本目录存放 **被替代 / 自我声明过期 / 过程产物** 的 MD 文档。**信息保留可回查,但不推荐常规阅读**——日常查阅请优先使用 [docs/01-hardware-research/](../01-hardware-research/) 和 [docs/02-reverse-engineering/](../02-reverse-engineering/)。

## 三个子目录

### [2026-07-05-initial-research/](2026-07-05-initial-research/)

2026-07-05 第一轮早期调研的 3 份报告,被后续 2026-07-08~07-10 的细粒度报告完全覆盖。

| 原文件名 | 新文件名 | 被替代为 |
|---|---|---|
| `system/ADB设备研究报告.md` | [adb-device-research.md](2026-07-05-initial-research/adb-device-research.md) | [../01-hardware-research/system-architecture.md](../01-hardware-research/system-architecture.md) + [hardware-dynamic.md](../01-hardware-research/hardware-dynamic.md) + [interfaces.md](../01-hardware-research/interfaces.md) |
| `system/miniapp小程序体系研究.md` | [miniapp-system-research.md](2026-07-05-initial-research/miniapp-system-research.md) | [../01-hardware-research/interfaces.md](../01-hardware-research/interfaces.md) + [../04-posc-docs/INDEX.md](../04-posc-docs/INDEX.md) |
| `system/小P老师逆向分析.md` | [xiaop-reverse.md](2026-07-05-initial-research/xiaop-reverse.md) | [../02-reverse-engineering/master-analysis.md](../02-reverse-engineering/master-analysis.md) |

### [superseded-by-newer/](superseded-by-newer/)

3 份自我声明过期或被新版取代的报告。

| 原文件名 | 新文件名 | 被替代为 |
|---|---|---|
| `system/reverse/EXPERIMENT_camera_capture_20260709.md` | [camera-capture-OLD.md](superseded-by-newer/camera-capture-OLD.md) | [../01-hardware-research/dual-camera.md](../01-hardware-research/dual-camera.md)(早期 336×216 GRAY8 误判 → 168×288 NV12) |
| `system/reverse/HANDOFF_TO_CURSOR.md` | [handoff-to-cursor-OLD.md](superseded-by-newer/handoff-to-cursor-OLD.md) | [../02-reverse-engineering/handoff.md](../02-reverse-engineering/handoff.md)(最新交接 supersede 旧进度) |
| `system/reverse/newmini/HANDOFF.md` | [newmini-handoff-OLD.md](superseded-by-newer/newmini-handoff-OLD.md) | [../02-reverse-engineering/newmini-summary.md](../02-reverse-engineering/newmini-summary.md) + [ocr-implementation.md](../02-reverse-engineering/ocr-implementation.md) |

### [subagent-investigation-logs/](subagent-investigation-logs/)

7 份子代理调查**过程日志**(原始对话记录,含思考/搜索/工具调用),**结论已整合到正式报告**。仅作"为什么之前那样写"回查用。

| # | 原文件名 | 新文件名 | 整合到 |
|---|---|---|---|
| 01 | `system/reverse/newmini/查_addUseOcrAppId_与_OCR_路由机制___general_subagent_.md` | [01-addUseOcrAppId-OCR-Routing.md](subagent-investigation-logs/01-addUseOcrAppId-OCR-Routing.md) | [../02-reverse-engineering/master-analysis.md](../02-reverse-engineering/master-analysis.md) §6.4 |
| 02 | `system/reverse/newmini/查_littlePManager_原生模块与结果通道___general_subagent_.md` | [02-littlePManager-Native-Module.md](subagent-investigation-logs/02-littlePManager-Native-Module.md) | [../02-reverse-engineering/master-analysis.md](../02-reverse-engineering/master-analysis.md) §6.5 |
| 03 | `system/reverse/newmini/查ocrStopChanged事件注册与取文本___general_subagent_.md` | [03-ocrStopChanged-Event-Registration.md](subagent-investigation-logs/03-ocrStopChanged-Event-Registration.md) | [../02-reverse-engineering/master-analysis.md](../02-reverse-engineering/master-analysis.md) §6.5 |
| 04 | `system/reverse/newmini/逆向有道词典扫描取词流程___general_subagent_.md` | [04-YoudaoDict-Scan-Workflow-Reverse.md](subagent-investigation-logs/04-YoudaoDict-Scan-Workflow-Reverse.md) | [../02-reverse-engineering/ocr-implementation.md](../02-reverse-engineering/ocr-implementation.md) |
| 05 | `system/reverse/newmini/逆向压制查词页的开关___general_subagent_.md` | [05-Suppress-Dictionary-Page-Toggle.md](subagent-investigation-logs/05-Suppress-Dictionary-Page-Toggle.md) | [../02-reverse-engineering/master-analysis.md](../02-reverse-engineering/master-analysis.md) §7.5 |
| 06 | `system/reverse/newmini/OCR_交接材料确认与部署脚本.md` | [06-OCR-Handoff-and-Deploy-Scripts.md](subagent-investigation-logs/06-OCR-Handoff-and-Deploy-Scripts.md) | [../02-reverse-engineering/ocr-implementation.md](../02-reverse-engineering/ocr-implementation.md) §3 |
| 07 | `system/reverse/newmini/反编译libfalcon_so实现动态开机动画.md` | [07-libfalcon-Boot-Animation-Reverse.md](subagent-investigation-logs/07-libfalcon-Boot-Animation-Reverse.md) | [../02-reverse-engineering/newmini-report.md](../02-reverse-engineering/newmini-report.md) §10 |

---

## 归档原则

- **永不删除**:所有归档文件均保留,移出主目录以避免污染,但信息完整可回查
- **被替代关系明确**:每份归档文件都有"被替代为"指针,便于追踪权威版本
- **改名理由**:子代理日志文件名原本是中文混合 unicode,改为英文 kebab-case 便于命令行列出/grep;原中文含义在内容中保留

## 如果你想把某份归档恢复到主目录

```bash
# 例:把 camera-capture-OLD.md 恢复到 reverse/
mv docs/99-archive/superseded-by-newer/camera-capture-OLD.md system/reverse/EXPERIMENT_camera_capture_20260709.md
```

不建议做——文档已被新报告 supersede,恢复只会造成内容重复。