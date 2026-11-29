# 系统键盘 / 输入法调用方法 (2026-07-09)

> 研究人:Cursor AI。设备 SN MF53000010611244,固件 4.34.0,root。
> 方法:反汇编官方 IME app + falcon-ui/miniapp_ref 源码 + libfalcon.so 符号/字符串 + probeapp 真机实测。
> 铁律·禁止臆测:机理无实测或无代码依据的,标『推测』。
>
> **一句话结论:这台机器(Y02-1 / 4.34.0)运行时的系统软键盘面板处于「未启用」状态**——开机即报 `No IM panel app in local_packages.json, im not support`。第三方(乃至任何)miniapp 的 native `<input>` 能聚焦、有原生文本方法,但**聚焦不会自动弹出系统输入法面板**。要文字输入,得自建键盘 UI(官方参考实现 langningchen 正是这么做的)。

---

## 1. 平台的输入元素与输入法框架(libfalcon.so 实测)

native `<input>` / `<textarea>` 是 **falcon 运行时的核心渲染元素**(不是 `require` 模块——`require('input')` 第三方返回 null 是另一回事,指的是 falcon 框架模块 `input`,与元素标签无关)。

libfalcon.so 里的实现类与方法(strings 实测):
- **`InputElmApi`**(`<input>` 元素原生后端)导出方法:`inputMethod` / `commitText` / `appendText` / `commitComplete` / `getCursorPosition` / `setCursorPosition` / `popBack` / `unFocus`。`<textarea>` 有对应 `TextareaElmApi`。
- **`greenui::InputMethodProxy`**(软键盘代理,单例):`showSoftInput` / `hideSoftInput` / `updateText` / `appendText` / `getSoftInputHeight` / `connect` / `disconnect` / `setHostInstance`。
- 即:软键盘面板本身是 **greenui 原生组件**,由「IM panel app」驱动。元素聚焦 → `InputElmApi::inputMethod` → `InputMethodProxy::showSoftInput` 拉起面板 → 面板把文字经 `commitText`/`updateText`/`appendText` 写回聚焦的元素。这是**设计上的**调用链(符号齐全)。

## 2. 系统输入法 = 一个独立 miniapp(有道输入法)

- **appid `8001666679481944`**(有道输入法),是 miniapp,已装(`/userdisk/secondary/miniapp/data/mini_app/pkg/8001666679481944/b/`)。
- 在 `/oem/secondary/etc/miniapp/resources/local_packages.json` 注册,**`"Category": "IM_PANEL_DICT"`**,Path `resources/presetpkgs/8001666679481944.amr`。
- 反汇编:`imeManager` `requires: ['ime']`(用原生 `ime` 模块做拼音);主体是 `InputPage`(31KB,输入面板 UI + `editFinished`/`editConfirmed` 事件回传文本)。

## 3. ⚠️ 关键:本机运行时「不支持」系统输入法面板(实测)

开机日志(applog,16:55:06):
```
ERROR miniapp: No IM panel app in local_packages.json, im not support.
```
libfalcon.so 另有字符串:`IM panel app start ignore.` / `greenui::_im_panel`。

**现象(实测)**:运行时启动时查找「IM panel app」失败 → 判定 `im not support`。尽管 `local_packages.json` 里有输入法 app,但其 Category 是 `IM_PANEL_DICT`,运行时那次查找**没匹配上**。
- **为什么没匹配**=**推测**:可能运行时要精确的 `IM_PANEL` 类别,而本机只有 `IM_PANEL_DICT`;也可能该功能在 Y02-1 平台被 gate 关掉。没在代码里看到判定分支的直接证据,故标推测,不写死。

## 4. 第三方 app native `<input>` 真机实测(probeapp)

给 probeapp 加了个 `<input autofocus @focus @attachInputMethod @input>`,装后观察 applog:

| 事件 | 是否触发 | 说明 |
|---|---|---|
| `focus` | ✅ 触发(`[IME] <input> focus fired`) | native `<input>` 在第三方 app 里能渲染、能获焦 |
| `attachInputMethod` | ❌ 未触发 | 运行时没有为该输入拉起 IME(与 §3 "im not support" 一致) |
| `input`(文本变化) | ❌ 未触发 | 无键盘面板 → 无从输入 → 无文本回调 |
| 系统输入法面板 | ❌ 未出现 | 无 `showSoftInput` / IME app 实例化日志 |

→ **native `<input>` 元素第三方可用(能获焦、有 `commitText`/`appendText` 等原生方法),但系统软键盘面板不会自动弹出**(本机 im not support)。官方 app(BottomBar/ScanPage 等)用的也是 native `<input>` + `focus`/`attachInputMethod`,同一套元素——面板可用与否取决于运行时 IM panel 是否启用,与 app 是否官方无关(**推测**,未在官方 app 现场复现面板)。

## 5. 官方 app 的两种输入形态(反汇编)

- **native `<input>` + attachInputMethod**:词典/取词类页面(BottomBar/ScanPage/HelpPage)用 native `<input>`,`focus` 时走 `focusEnterInput`。依赖运行时 IM 面板(本机未启用)。
- **navTo 到自建输入页**:如 `scantransl` 用 `$falcon.navTo('horizontalInput', {...})` 跳到专门的输入页 + `startTextEdit`,不依赖系统面板。
- 官方参考 miniapp(`miniapp_ref`,langningchen)**完全自建**:`softKeyboard.vue` 页 + `softKeyboardUtils` + 自编译 native 拼音 IME(`JSIME.cpp`),`navTo` 到键盘页、`$falcon.trigger`/`on` 事件回传文本。**这正是"系统键盘不可靠/不可用"的旁证**——第三方开发者绕开系统 IME 自建。

## 6. 给 newmini 的建议(文字输入)

系统输入法本机不可依赖(§3/§4)。可行路径:
1. **自建屏上键盘页**(推荐,已有范本 `miniapp_ref/ui/src/pages/softKeyboard/`):native `<input>` 当文本缓冲(用其 `commitText`/`appendText`/`popBack`/`setCursorPosition` 原生方法)+ 自绘按键;`navTo` 键盘页或同页浮层,`$falcon.trigger`/事件回传。
2. **中文拼音**:需自带引擎(langningchen 把拼音 IME 编进自注入 native 库;newmini 已有 langningchen.so 注入通道可复用思路)。
3. **规避文字输入**:优先用已打通的 **ASR 语音**(录音识别)、**OCR 扫描取词** 作输入源,减少键盘依赖。

## 7. 证据与留档

- 反汇编:`reverse/_ime_dump/`(imeManager.qdis / InputPage.qdis / index.qdis / local_packages.json)。
- libfalcon 符号:`InputElmApi::*` / `greenui::InputMethodProxy::*` / `No IM panel app ... im not support`(strings 实测)。
- 真机:probeapp `<input>` 探针 → 仅 `focus` 触发,无面板(applog `[IME] <input> focus fired`;开机 `im not support`)。
- probeapp `src/pages/index/index.vue` 保留了 `<input>` IME 探针(`imeFocus`/`imeAttach`/`imeInput`),作实验留档。

## 8. 下一步(可选,未做)

1. 若想启用系统面板:试在 local_packages.json 让输入法 app 以运行时期望的类别注册(**改配置有风险**,且可能被云端/校验覆盖,未尝试;违背"不改原厂"需谨慎)。
2. 反 libfalcon 里读取 IM panel 类别的判定分支,坐实 §3 的"为什么没匹配"(现为推测)。
