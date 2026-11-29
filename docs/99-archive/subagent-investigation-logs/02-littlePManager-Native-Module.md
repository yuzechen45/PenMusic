# 查 littlePManager 原生模块与结果通道 (@general subagent)

*2026-07-06 20:14:41*

## 👤 You (20:14:41)

我在逆向词典笔（讯飞/科大 AIoT，QuickJS 字节码反汇编成 .qdis）的 OCR 取词机制。已确认原版小P（appid 8001707294117702）拿 OCR 结果的真实通道不是 $falcon.on，而是一个原生模块的 onRequestDataResult 回调，判 requestResultType === "SyncGetOcrEndImageFinished"。

我需要你精确回答几个问题，用于让我从零搭的 miniapp（appid 8001783248989431）复现这个通道。

搜索目录：
- D:\project\dictpen\system\reverse\disasm\  （原版小P反汇编 .qdis 文件）

请重点阅读这些文件（用 grep + read）：
1. index-f0f95477.qdis  —— 重点看 L11015 附近的 onRequestDataResult 定义、L11290-11540 的 mounted 注册段、L10460-10480 的 doOcrSubmit、L11077-11082 的 handleOcrEndImageResult 调用、L11015-11200 的完整结果处理
2. LittlePConstants-b277d123.qdis —— 所有 local/interface/ 开头的命令常量
3. globalManager-3d6cf71e.qdis 和任何名字含 littlePManager / LittlePManager 的文件 —— 找 A.onRequestDataResult 里的 A 到底是哪个模块，它 require 的原生模块名是什么
4. handleOcrEndImageResult 和 handleOcrUpdateImageResult 的完整实现 —— OCR 文本从 response 的哪个字段取出来
5. requestData 方法 —— A.requestData({...}) 的完整参数结构（那些 local/interface/getOcrEndImage 之类命令怎么用）

我需要的答案：
A. onRequestDataResult 回调的宿主模块（如 littlePManager）的 require 名——就是 JS 里 require('???') 或 import 的那个原生模块标识符。它和 global 是不是同一个原生模块？
B. onRequestDataResult(requestResultType, taskId, response) 三个参数的完整含义，response 的结构，OCR 最终文本从哪个字段取。
C. 从这个模块拿 OCR 结果，除了监听 onRequestDataResult，是否还需要主动调用 requestData 去"拉取"结果？完整的一问一答流程是什么。
D. mounted 里注册 onRequestDataResult 和 onScanStatusResult 的完整代码（.on(...) 那几行），我要照抄注册方式。
E. 这个模块的所有可用方法名列表（从 disasm 里能看到的 A.xxx 调用）。

请给出文件名、行号、反汇编字符串证据。纯研究，不改任何文件。

## 🤖 Assistant (20:14:41)

我来分析这些反汇编文件。先看看目录结构和标文件。

PowerShell 环境。我用专用工具来查。先列目录，确认目标文件都在。

好，文件都在。开始重点阅读。先看几个核心文件。

globalManager 引入原生模块 `global`，`getGlobalManager` 返回 `new Global()`。看其他 manager 文件和常量。

OCR 相关命令是 `local/interface/getOcrImage` 和 `local/interface/getOcrEndImage`。现在读核心的 index-f095477.qdis 相关行。先定位 onRequestDataResult。

ripgrep 有问题。用 bash 的 Select-String 代替。

现在读关键区域。先看 onRequestDataResult 的完整定义（L11015 附近）和 mounted 注册段（L11290-11540）。

核心回调已看到。现在读 mounted 注册段（L11290-11540）和 handleOcr* 实现。

mounted 段完整了。现在读 handleOcrEndImageResult 和 handleOcrUpdateImageResult 的完整实现（L2483, L2491 define_method，但需找实现函数体）。先看 doOcrSubmit（L10460 附近）。

现在找 doOcrSubmit 方法本体和 requestData 调用。搜索 requestData、doOcrSubmit、getOcrEndImage 的位置。

现在读文件头部（模块 require 和 getLittlePManager/getGlobalManager 定义）和 onRequestDataResult 的注册位置（L1316, L2680）。

这是 AppBackground 组件。真正的 littleP 组件在别处。变量映射已明确：`A = getLittlePManager()`（原生模块 `LittleP`），`_ = getGlobalManager()`（原生模块 `Global`）。

现在读 onRequestDataResult 注册的位置 L1316 和 L2680，确认注册到哪个模块。

注意：L1300 段属于 AppBackground 组件的 mounted，用的是 `A`（getLittlePManager）。但真正的 little-p 主组件 mounted 段在 L11477，那里注册 onScanStatusResult 用 `X`。需要确认 `X` 是什么，以及 little-p 主组件里 onRequestDataResult 注册在哪。

让我看 L11477 附近的 X 和整个组件顶部定义。先搜 var_ref X 定义和 little-p 组件的 methods 里 onRequestDataResult。

让我读 L1630-1680 区域，看 Y, Z, X 三个 var_ref 的定义（它们是模块 manager）。

我需要看 L1634-1665（var_ref Y, Z, X 定义处的实际字节码），即 disasm 行号 423-431。让我读那段的 <eval> 部分。

确认了变量映射：
- `X = getLittlePManager()` → 原生模块 `LittleP`（在 index 主组件里）
- `ee = getGlobalManager()` → 原生模块 `Global`
- `Z = getSystemInfoManager()`

注意 index 主组件（`name: "index"`）用的是 `X` 和 `ee`。而 L1300 那段（AppBackground 组件）用的是 `A`（也是 getLittlePManager）和 `_`（getGlobalManager）。两个组件都各自 `getLittlePManager()`，指向同一个原生模块 `LittleP`。

现在关键问题：index 主组件里 onScanStatusResult 注册用 `X`（L11489-11494）。但 onRequestDataResult 在主组件的注册在哪？前面 L1316 的注册是 AppBackground 组件的。我需要在主组件里找 `X.onRequestDataResult.on`。让我搜整个文件里 onRequestDataResult 附近的 X/A 引用。上面 grep 显示 onRequestDataResult 的 on 注册只在 L1318（用 A，AppBackground）和 off 在 L2680。

那 index 主组件的 onRequestDataResult 注册呢？让我搜 littlePIndexMixin，因为主组件混入了 mixins。

onRequestDataResult 定义和注册都在 littlePIndexMixin 里。读头部、注册处（L4900, L5065）和定义（L154）。

littlePIndexMixin 里 `f = getLittlePManager()`, `m = getGlobalManager()`。现在看 onRequestDataResult 注册（L4900, L5065）和定义（L154, 即 define_method 处 disasm L154 →需找函数体）。

（内容重复，我已看完 L4870-5081）。注册处 L4899-4904 确认：`f.onRequestDataResult.on(this.onRequestDataResult)`，`f = getLittlePManager()`。off 处 L5064-5069 对称。

现在读 onRequestDataResult 定义本体（disasm L154 = define_method，需找函数体）和 handleOcrEndImageResult/handleOcrUpdateImageResult 本体。这些在 index-f0f95477.qdis。之前 grep 显示 handleOcrUpdateImageResult 定义 L642(disasm行=define_method位于字节码 2483)，handleOcrEndImageResult L644(2491)。onRequestDataResult 定义 L660(2555)。这些是 define_method 语句；函数体是 fclosure 引用的独立函数。回调本体我已经在 L11015 读到了（3 args: e=requestResultType, t=taskId, s=response）。

现在读 handleOcrEndImageResult 和 handleOcrUpdateImageResult 的函数体。搜索它们的实现（含 ocrResult 字段提取）。

handle 函数体是独立匿名函数。L4132 附近有 get_field text，可能是 OCR 结果处理。读 L4100-4200。

这段是 loginScenarioMixin 无关内容。handleOcrEndImageResult 本体我得直接找它带 `handleOcrEndImageResult` 的字节码上下文。它作为 fclosure 定义，函数体紧邻 define_method 之前的 cpool。更快的办法：搜 `SyncGetOcr` 之外的 OCR 文本字段名，例如 `ocrResult`、`content`、`result` 在处理函数里。

先看 handleOcrUpdateImageResult / handleOcrEndImageResult 定义所在 methods 块附近（disasm L642-644），然后找它们绑定的 fclosure 函数体。让我读 L636-660 附近确认 cpool 索引。

onRequestDataResult 本体是 cpool[143]（L11015 已读）。handleOcrEndImageResult=cpool[135]、handleOcrUpdateImageResult=cpool[134]，函数体按 cpool 顺序排在文件里，应在 L11015 之前。搜索 OCR 结果处理相关字符串。

handleOcr* 函数体应在 L11015 之前。读 L10690-11015 区间。

（内容重复，已完整看到 dispatchSSEMessage）。handleOcr* 函数体在 L11015 之前但不在 10690-11015 这段（这里是 dispatchSSEMessage、handleTikuRenderSignal 等）。cpool 顺序说明 handleOcrUpdateImageResult(134)、handleOcrEndImageResult(135) 在更前面。搜索它们更精确的处理逻辑，找 zhiyunOCR、ocr result 相关字段。

handleOcrEndImageResult 本体应在 L10344 附近（"处理OCR扫描完成结果失败" 提示）。读 L10250-10460。

我看到 handleOcrUpdateImageResult（L10197）和 handleOcrEndImageResult（L10238）本体。

关键发现：
- **handleOcrUpdateImageResult**（L10197）：`JSON.parse(arg0)` → 取 `.path`，若 path.length>0 存入 `this.scanFileInfo`。
- **handleOcrEndImageResult**（L10238）：`JSON.parse(arg0)` 存入 `this.scanFileInfo`，取 `.path` 作为 base64 存入 scanImgs。

注意这里的 OCR 结果 response 是**图片路径**，不是文本。这跟"取词"的文本 OCR 不同。这个 index 是"小P对话"页，OCR 是扫描拼图。让我再确认 response 的字段结构，并查 doOcrSubmit 和 requestData 参数。读 L516 (doOcrSubmit 定义 body) 和 requestData 调用点。

先读 doOcrSubmit 本体 — 它在 methods 中 disasm L516，函数体需定位。搜索 doOcrSubmit 字符串附近的 requestData。

这段是 doSubmitScan/requestGetAppDisplaySplicedImage。我看到了 requestData 的用法模式：

`this.getAppDisplaySplicedImageTaskId = X.requestData(g.getAppDisplaySplicedImage, {})` （L5875-5881）

`g` 是 LittlePConstants 命令常量对象。requestData(命令, 参数对象) → 返回 taskId。

现在读 doOcrSubmit 本体（disasm L516，位于 methods 定义），找它的 fclosure。搜 doOcrSubmit 附近 requestData 调用，即 L6577/6591。

（内容重复，已看到 clearScanImages/clearSplicedImages 的 requestData 用法）。现在读 doOcrSubmit 本体。它在 methods 定义 disasm L516（字节码位置 1979）。doOcrSubmit 的调用点是 L10476: `this.doOcrSubmit(true, this.zhiyunOCRImageInfo)`。让我搜它的函数体，含 getOcrEndImage 命令使用的地方。

现在读 requestResetArticle 本体、getBase64String request/response、setScanEnabled、loadData 的 requestData 用法。

现在看 requestData 的更多用法和 getBase64StringDataFromFile 的 response 处理（L1471, L1552, L1564）。

这段是 AppBackground 组件（用 `A`）的 requestData 用法，命令是 `g.enableHandwritten` / `g.disableHandwritten`。

现在我基本掌握了全貌，但要确认 handleOcrEndImageResult 里的 response 结构（OCR "文本"来自哪）。目前看到的是图片路径（path 作base64）。让我再确认这个"取词"通道是不是文本。

关键点：这是**小P对话页的扫描拼图 OCR**，`getOcrEndImage` 返回的 response 是 `{path, scanImgs...}` 图片信息，不是纯文本。真正的文本识别在后续 `doOcrSubmit` → 智云OCR。

但用户说的是"OCR 取词"。让我查 `getOcrImage`（对应 handleOcrUpdateImageResult 的 `SyncGetOcrUpdateImageFinished`）和 doOcrSubmit 里怎么处理 zhiyunOCRImageInfo → 文本。先看 doOcrSubmit 本体 及 requestResetArticle。

我已看到 requestOpenApiCut / aladdin_cut_question。现在读 doOcrSubmit 本体（disasm L516，字节码 1979，需找匹配函数）。它调用 zhiyunOCR。搜索 doSubmitScan 和 doOcrSubmit 的实际函数体。doSubmitScan 定义 L520。让我读 methods 定义区 L510-525 找 cpool 号，然后定位函数体。

现在搜索 getOcrImage / getOcrEndImage 命令在哪里被 requestData 调用（这是主动拉取 OCR 的关键）。

现在看 ocrStartChanged 本体（触发 OCR 采集的关键），以及 doOcrSubmit 本体。先定位 ocrStartChanged。

（重复内容）。我看到 beforeDestroy 里 `X.onScanStatusResult.off(...)`（L12377-12382）。我已有足够信息，但要补充 doOcrSubmit 本体，确认它是否触发 getOcrEndImage 拉取。读 doOcrSubmit 函数体，它是 cpool[71]。让我读 L6800 附近（zhiyunOCRImageInfo → doOcrSubmit调用）以及 doOcrSubmit 本体。

让我读 handleImageInfoForOcr 本体和确认是否有主动调用 getOcrEndImage 拉取。

现在读 handleImageInfoForOcr 的开头（L10530-10690）看它怎么调 getOcrEndImage/getOcrImage 拉取（前面 grep 显示 requestData 用命令列表中没有 getOcrEndImage，说明 getOcrEndImage 是 onScanStatusResult→ocrStartChanged 触发的原生自动流程）。让我确认 ocrStartChanged 本体。

我已经收集到足够信息，但还需确认两个关键点：`ocrStartChanged` 的定义（cpool[0]，在 mounted 里第一个绑定），以及 `getOcrImage`/`getOcrEndImage` 究竟由谁触发。让我读 ocrStartChanged 本体和 mounted cpool[0]/cpool[1] 对应函数。ocrStartChanged 在 mounted L11485 put_field。让我找 ocrStartChanged 的独立函数体。

getOcrImage/getOcrEndImage 命令在 index 里没被 requestData 调用。让我在整个目录搜谁调用这两个命令，以及 ocrStartChanged 本体和 littlePScanControl。

`getOcrImage`/`getOcrEndImage` 命令常量存在，但在整个反汇编中**从未被 requestData 主动调用**。这证明 OCR 结果是原生模块自动推送的。让我确认剩余两个 requestData 调用点（L6229, L8085）和 ocrStartChanged 本体。

现在读 ocrStartChanged 本体和 mounted 里绑定的 cpool[0] 函数。ocrStartChanged 在 L11969 被调用（onScanStatusResult 里）。让我找它的定义函数体。搜 littlePScanControl 和 ocrStartChanged 附近。

我已经收集到全部所需信息。让我再读一处关键：确认 `X.requestData` 的返回值（taskId）用法已明确。现在我有完整证据链，可以回答了。

让我最后确认 onScanStatusResult 的注册与 `X`（getLittlePManager）的关系，以及 mounted cpool[1] 就是 onScanStatusResult 本体（L11918 那个函数）。已确认。

现在给出完整答案。

---

## 逆向结论：小P OCR 取词通道（原生 LittleP 模块的 onRequestDataResult）

先说最关键的一句：**这个通道的宿主原生模块叫 `LittleP`（不是 global）**，OCR 结果不需要主动"拉取"，是原生自动推送的。下面逐条回答。

---

### A. onRequestDataResult 回调的宿主模块 require 名

**原生模块标识符是 `LittleP`。** 它跟 `global`（Global）是**两个不同的原生模块**。

证据链（三层封装）：

`littleP-fc7c9a65.qdis:1-14` — 这个 wrapper 模块 `require: ['littleP']`，导出 `getLittlePManager()`，其实现就是 `new LittleP()`：
```
2: # requires: ['littleP']
5: get_field LittleP
9: call_constructor n=0          // new LittleP()
11: set_name getLittlePManager
```

对比 `globalManager-3d6cf71e.qdis:1-14` —— `require: ['global']`，`new Global()`。二者 require 名不同（`littleP` vs `global`），是独立原生模块。

在 index 主组件里的变量绑定 `index-f0f95477.qdis:428-434`：
```
428: get_var_ref_check e
429: get_field2 getLittlePManager
430: call_method n=0
431: put_var_ref X               // X = getLittlePManager()  → LittleP 实例
432: get_var_ref_check t
433: get_field2 getGlobalManager
434: call_method n=0
435: put_var_ref ee              // ee = getGlobalManager()  → Global 实例
```

注册回调时用的正是 LittleP 实例。真正的注册在 mixin 里 `littlePIndexMixin-32b928cb.qdis:25-31`（`f = getLittlePManager()`）+ `:4899-4904`：
```
4899: get_var_ref_check f            // f = LittleP 实例
4900: get_field onRequestDataResult
4901: get_field2 on
4902: get_loc0                // this
4903: get_field onRequestDataResult  // this.onRequestDataResult (组件方法)
4904: call_method n=1                // f.onRequestDataResult.on(this.onRequestDataResult)
```

对应源码约等于：
```js
import { getLittlePManager } from './littleP.js'   // require('littleP')
const littleP = getLittlePManager()                // new LittleP()
littleP.onRequestDataResult.on(this.onRequestDataResult)
```

注意 `onRequestDataResult` 是 LittleP 实例上的一个 **EventEmitter 型属性**（有 `.on(...)` / `.off(...)` 方法），不是直接传函数。

（补充：`AppBackground` 子组件也各自 `getLittlePManager()` 拿到 `A`，同样监听 `A.onRequestDataResult.on(...)`，见 `index-f0f95477.qdis:1317-1322`。两个组件拿到的是同一原生模块。）

---

### B. onRequestDataResult(requestResultType, taskId, response) 三参数含义

回调本体在 `index-f0f95477.qdis:11015`，函数签名 `(3 args, locals=['e','t','s','this'])`，即 **`e`=arg0, `t`=arg1, `s`=arg2**：

```
11020: push_atom_value ll== 网络请求完成 === taskId:
11022: get_arg1                        // t = taskId← 第2参
11023: push_atom_value , requestResultType:
11024: get_arg0                        // e = requestResultType ← 第1参
```

**注意参数顺序：反汇编里 arg0 是 requestResultType，arg1 是 taskId，arg2 是 response。** 所以实际签名是：

```js
onRequestDataResult(requestResultType, taskId, response)
```
- **arg0 `requestResultType`**：字符串状态标识。先跟状态枚举比对：`c.OK` / `c.Failed`（`c` = LittlePConstants 的第一个枚举 `{OK:1, Failed:2, Offline:4}`，见 `LittlePConstants:277-284`）。`11028: get_var_ref_check c; get_field OK; get_arg0; strict_eq`。**但注意**：在 OK 分支内，它又拿 arg1（taskId）去跟 `"SyncGetOcrEndImageFinished"` / `"SyncGetOcrUpdateImageFinished"` 比较——见下。
- **arg1 `taskId`**：字符串。**关键：OCR 场景下这个"taskId"字段承载的其实是结果类型字符串**（`SyncGetOcrEndImageFinished` 等），而非普通任务号。
- **arg2 `response`**：结果数据（OCR 场景下是 JSON 字符串）。

分发逻辑（`11033-11085`）：
```
11033: push_atom_value SyncGetOcrEndImageFinished
11034: push_atom_value SyncGetOcrUpdateImageFinished
11035: array_from n=2
11036: get_field2 includes
11037: get_arg1                // [两者].includes(taskId)
...
11068: push_atom_value SyncGetOcrUpdateImageFinished
11069: get_arg1
11070: strict_eq                       // taskId === "SyncGetOcrUpdateImageFinished"
11072: get_loc0; get_field2 handleOcrUpdateImageResult
11074: get_arg2                        //   → this.handleOcrUpdateImageResult(response)
...
11077: push_atom_value SyncGetOcrEndImageFinished
11078: get_arg1
11079: strict_eq                       // taskId === "SyncGetOcrEndImageFinished"
11081: get_loc0; get_field2 handleOcrEndImageResult
11083: get_arg2                        //   → this.handleOcrEndImageResult(response)
```

等价源码：
```js
onRequestDataResult(requestResultType, taskId, response) {
  if (requestResultType === c.OK) {
    if (taskId === "SyncGetOcrUpdateImageFinished")
      return this.handleOcrUpdateImageResult(response);
    if (taskId === "SyncGetOcrEndImageFinished")
      return this.handleOcrEndImageResult(response);
    // ... 其它 taskId 走 SSE / 拼图 / 字典 等分支
  } else if (requestResultType === c.Failed) {
    this.handleRequestFailure(taskId, response);
    if (taskId === "SyncGetOcrEndImageFinished")
      this.handleOcrEndImageResult(response);   // 失败也补一次，见 11180-11189
  }
}
```

**OCR 文本/结果从 response 的哪个字段取**：

`handleOcrEndImageResult` 本体在 `index-f0f95477.qdis:10238`（`1 arg = response`）：
```
10262: get_loc2                // this
10263: get_var JSON; get_field2 parse
10265: get_arg0                        // JSON.parse(response)
10267: put_field scanFileInfo          // this.scanFileInfo = JSON.parse(response)
...
10275: get_field scanImgs; get_field2 push
10276: object
10277: get_field scanFileInfo; get_field path   // scanFileInfo.path
10279: define_field base64                       // { base64: scanFileInfo.path, ... }
10280: get_loc_check e; define_field scanImageId // { ..., scanImageId: createMessageId() }
```

`handleOcrUpdateImageResult` 本体在 `index-f0f95477.qdis:10197`：
```
10202: get_var JSON; get_field2 parse; get_arg0   // JSON.parse(response)
10207: get_field path                // .path
10214: get_length; push_0; gt                // path.length > 0
10222: put_field scanFileInfo                      // this.scanFileInfo = 解析结果
```

**重要结论**：这个 `SyncGetOcrEndImageFinished` 通道推送的 **response 是 JSON 字符串，字段是 `{ path, imageSize, ... }`——`path` 是拼接后图片的路径（用作 base64 图源），不是识别出来的文字**。也就是说：LittleP 的 OCR 通道负责的是"取图/拼图"，真正的**文字识别**是拿到 `path` 后再走 `doOcrSubmit` → 智云 OCR（zhiyunOCR）/ SSE 完成的。

- `handleImageInfoForOcr`（`10378`）把 `{path, imageSize, patterns, ...}` 存进 `this.zhiyunOCRImageInfo`（`10468: put_field zhiyunOCRImageInfo`），然后 `this.doOcrSubmit(false, this.zhiyunOCRImageInfo)`（`10476`）。
- 若你要的"取词文本"，最终来自 `doOcrSubmit → requestSSE(...)` 之后 SSE 消息里的文本字段，或 `getAppDisplaySplicedImage` 流程。纯 OCR 文本不在 `onRequestDataResult` 的 response 里。

---

### C. 是否需要主动 requestData 拉取结果？完整一问一答流程

**不需要为 OCR 结果本身主动调 requestData 去"拉"。** 证据：全目录搜索 `getOcrImage` / `getOcrEndImage` 两个命令常量，**除了在 `LittlePConstants` 里被定义，从未在任何地方被 `requestData(...)` 调用**：
```
LittlePConstants-b277d123.qdis:301  push_atom_value local/interface/getOcrImage
LittlePConstants-b277d123.qdis:304  push_atom_value local/interface/getOcrEndImage
```
（index 里所有 `X.requestData(...)` 调用点：`enableHandwriten`、`disableHandwritten`、`getAppDisplaySplicedImage`、`clearScanImages`、`clearSplicedImages`、`stitchImages`、`resetSSE`、`setScanEnabled`、`loadData`——没有一个是 getOcrImage/getOcrEndImage。见 requestData 调用点 grep 结果 L1471/1552/1564/2687/5876/5963/6229/6577591/8085/11953/12145。）

所以 OCR 结果是**原生 LittleP 模块在扫描过程中自动 push 到 `onRequestDataResult`** 的（`taskId="SyncGetOcrEndImageFinished"`）。

完整的一问一答流程（页面侧要做的）：

1. **准备阶段（mounted）**：`littleP.onRequestDataResult.on(this.onRequestDataResult)` 注册结果回调；`global.onScanStatusResult.on(...)`（注意 onScanStatusResult 挂在 **LittleP 实例 `X`** 上，不是 global，见下 D）监听扫描状态。
2. **启用取词**：`littleP.requestData(g.enableHandwritten, {})` / 或 `g.setScanEnabled, {scanEnabled: "enabled"}` 打开扫描（`index:11952-11959`）。
3. **原生自动扫描**：笔尖扫描时，原生模块先通过 `onScanStatusResult` 推 `{status:"start"}`，页面在 `ocrStartChanged` 里做数量校验（`index:11918-11970`）。
4. **原生自动推 OCR 结果**：原生模块 OCR 完成后，**主动**调用 `onRequestDataResult("OK"/c.OK, "SyncGetOcrUpdateImageFinished"|"SyncGetOcrEndImageFinished", JSON字符串)`。页面在回调里 `JSON.parse(response)` 拿 `path` 等。
5. **（可选）后续处理**：拿到 `path` 后页面自己调 `stitchImages` / `getAppDisplaySplicedImage`（用 requestData，会返回一个真正的 taskId 存起来，后续结果也从同一 `onRequestDataResult` 回来，靠 `taskId === this.xxTaskId` 匹配），再 `doOcrSubmit` 走文字识别。

一句话：**监听即可得 OCR 图片结果，requestData 只用于"发起"拼图/识别等后续动作，并靠返回的 taskId 与回调里的 taskId 对齐。**

关于 requestData 返回值与 taskId 匹配的证据（`index:5875-5881`）：
```
5875: get_var_ref_check X
5876: get_field2 requestData
5877: get_var_ref_check g; get_field getAppDisplaySplicedImage
5879: object                // {}
5880: call_method n=2                // X.requestData(g.getAppDisplaySplicedImage, {})
5881: put_field getAppDisplaySplicedImageTaskId   // 存返回的 taskId
```
之后在 `onRequestDataResult` 里 `11086-11089`：`arg1(taskId) === this.getAppDisplaySplicedImageTaskId` 命中就 `handleAppDisplaySplicedImage(response)`。这就是"异步任务对齐"模式。

---

### D. mounted 里注册 onRequestDataResult / onScanStatusResult 的完整代码

**这两个监听分处两个地方**（因为 index 用了 mixin）：

**onScanStatusResult** — 在 index 主组件自身的 mounted，`index-f0f95477.qdis:11477-11495`：
```
11484: fclosure8 cpool[0]
11485: put_field ocrStartChanged           // this.ocrStartChanged = <fn>
11487: fclosure8 cpool[1]
11488: put_field onScanStatusResult        // this.onScanStatusResult = <fn>
11489: get_var_ref_check X                // X = getLittlePManager() 实例
11490: get_field onScanStatusResult        // X.onScanStatusResult  (EventEmitter属性)
11491: get_field2 on
11492: get_loc8 this
11493: get_field onScanStatusResult        // this.onScanStatusResult
11494: call_method n=1                      // X.onScanStatusResult.on(this.onScanStatusResult)
```

**onRequestDataResult** —— 在 `littlePIndexMixin`（作为 mixin 混入 index）的 mounted，`littlePIndexMixin-32b928cb.qdis:4899-4904`：
```
4899: get_var_ref_check f                  // f = getLittlePManager() 实例
4900: get_field onRequestDataResult        // f.onRequestDataResult (EventEmitter属性)
4901: get_field2 on
4902: get_loc0                             // this
4903: get_field onRequestDataResult        // this.onRequestDataResult
4904: call_method n=1                      // f.onRequestDataResult.on(this.onRequestDataResult)
```

照抄的注册写法（`littleP` 与 `X`/`f` 都是同一 `getLittlePManager()` 返回的 LittleP 实例）：
```js
mounted() {
  const littleP = getLittlePManager();   // require('littleP') → new LittleP()

  // OCR 结果通道
  this.onRequestDataResult = (requestResultType, taskId, response) => { /* B 节逻辑 */ };
  littleP.onRequestDataResult.on(this.onRequestDataResult);

  // 扫描状态通道
  this.onScanStatusResult = (payload) => { /* parse payload.status === "start" 等 */ };
  littleP.onScanStatusResult.on(this.onScanStatusResult);
}
```

对称的解绑（务必照抄，避免重复回调）：
- `littlePIndexMixin:5064-5069`：`f.onRequestDataResult.off(this.onRequestDataResult)`
- `index-f0f95477.qdis:12377-12382`：`X.onScanStatusResult.off(this.onScanStatusResult)`

`onScanStatusResult` 本体（`index:11918`）会 `JSON.parse(arg0)`，判 `status === "start"`（`11933-11936`），再 `X.requestData(g.setScanEnabled, {scanEnabled: t})` 回写扫描开关（`11952-11959`），并做 `scanImgs.length < maxScanCount` 校验后调 `this.ocrStartChanged()`。

---

### E. LittleP 原生模块的可用方法/属性清单

从反汇编能确证的 LittleP 实例（`X`/`f`/`A`）成员：

**属性（EventEmitter，用 .on/.off 注册回调）**：
| 成员 | 证据 |
|---|---|
| `onRequestDataResult`（.on/.off） | `littlePIndexMixin:4900,5065`；`index:1318,2680` |
| `onScanStatusResult`（.on/.off） | `index:11490,12378` |

**方法**：
| 方法 | 证据 | 说明 |
|---|---|
| `requestData(command, paramsObj)` → taskId | `index:1471,1552,1564,2687,5876,5963,6229,6577,6591,8085,11953,12145` | 核心方法，第1参是 LittlePConstants 命令字符串，返回 taskId |
| `createMessageId()` → id | `index:10268-10270` | 生成消息/图片 id |

**LittleP 静态常量**（`C.LittleP` 之类，`C` 是 `index-4dad18a9.js`）用于 appId 比对，非本模块方法：`C.LittleP` / `C.TopPanel` / `C.VideoPlayer`（`index:2082,2187,1542`）。这属于另一个原生枚举模块，别混淆。

`requestData` 的**命令常量全集**（`LittlePConstants-b277d123.qdis` 第一个枚举对象，即 index 里的 `g`）——`local/interface/*` 是走原生本地接口的，其余 `/teacherp/*` `/zhiyun/*` 是走 HTTP 的：

本地原生接口命令（`local/interface/...`，与取词/扫描相关）：
```
cropPicture, enableHandwritten, disableHandwritten, resetArticle, loadData,
getOcrImage(=local/interface/getOcrImage), getOcrEndImage(=local/interface/getOcrEndImage),
delOcrImage, clearScanImages, getBase64StringDataFromFile, clearSplicedImages,
clearTTSFiles, getAppDisplaySplicedImage, resetSSE, setScanEnabled,
scanImagesRemoveLine, stitchImages, getDictResult
```
（完整定义见 `LittlePConstants:286-332` 的 `push_atom_value local/interface/xx`。）

实测在 index 中被 `requestData` 用到的命令（其余多为 SSE/HTTP，走 requestData 但值是 URL）：
`enableHandwritten`（1473/1554）、`disableHandwriten`（1566/2689）、`getAppDisplaySplicedImage`（5878/5965）、`clearScanImages`（6579）、`clearSplicedImages`（6593）、`stitchImages`（6231）、`resetSSE`（8087）、`setScanEnabled`（11955）、`loadData`（12147）。

---

### 复现到你的 miniapp 的要点总结

1. require 的原生模块名是 **`littleP`**（不是 `global`）；实例通过 `new LittleP()` 得到（你的 wrapper 里 `getLittlePManager`）。
2. `LittleP` 实例上有 `onRequestDataResult`、`onScanStatusResult` 两个 **EventEmiter 属性**，用 `.on(fn)` 注册、`.off(fn)` 注销。
3. 回调签名 **`(requestResultType, taskId, response)`**；OCR 图片结果判 `taskId === "SyncGetOcrEndImageFinished"`（还有 `SyncGetOcrUpdateImageFinished` 增量）；`response` 是 JSON 字符串，`JSON.parse(response).path` 是拼接图路径。
4. **无需为 OCR 结果主动 requestData 拉取**——原生自动 push；requestData 只用于开关取词（`enableHandwritten`/`setScanEnabled`）和后续拼图/识别，且靠返回 taskId 与回调 taskId 对齐。
5. 你 appid 从 800170729411702 换成 8001783248989431 不影响这套原生模块接口（接口是设备侧固件提供的，与 miniapp appid 无关），只要你的 miniapp 有权限 require `littleP` 原生模块即可。

如果你要的是**纯识别文字**而不是扫描图路径，那不在 `onRequestDataResult` 里——需要继续跟 `doOcrSubmit` → `requestSSE` 之后的 SSE 文本流（`index:5810-5833` 的 `requestSSE(...)` 及 `handleSSEResponse`/`dispatchSSEMessage`）。要的话我再深挖那条链路。
