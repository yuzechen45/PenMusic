# newmini 交接文档

小P老师首页克隆版 miniapp。目标:在有道词典笔 Y02-1 上运行,通过小米 MiMo API 直接问答。

---

## 1. 项目结构

```
newmini/
├── package.json              # appid=8001783248989431, appName=我的新应用
├── src/
│   ├── app.js                # 入口
│   ├── pages/
│   │   ├── index/index.vue   # 【主页面】小P老师首页 + MiMo 问答逻辑
│   │   └── page/page.vue     # 脚手架自带的第二页(未用到)
│   └── assets/
│       ├── icons/            # 左侧按钮:back.png / setting.png / clock.png
│       └── xiaop/            # 原版资源(从固件提取的12张图)
├── api-mock/
│   └── langningchen.js       # 【仅模拟器用】原生模块的桩,真机构建不使用
├── sim-proxy.js              # 【仅模拟器用】https 转发代理
├── haasui-sim/               # HaaS UI Windows 模拟器(appx.exe)
└── HANDOFF.md                # 本文档
```

---

## 2. 真机构建 & 安装(最终目标,与模拟器无关)

模拟器只是开发时的预览工具。真正上设备用这条路:

```bash
# 构建 .amr(注意:aiot-cli 在 Node24 下会崩,必须用 shim)
cd D:/project/dictpen/system/reverse/newmini
node D:/project/dictpen/system/reverse/aiot.js -q -p     # 相当于 build:bin
```

- 真机构建**不使用** `api-mock/` 和 `sim-proxy.js`,它们只在模拟器 mock 构建时生效。
- 真机上 `import { Fetch } from 'langningchen'` 用的是注入的原生 .so。
- .so 注入 / .amr 安装流程见记忆文件 `native_jsapi_build_facts.md` 和 `install_pipeline_facts.md`。

---

## 3. 页面代码要点(src/pages/index/index.vue)

- **API 配置**(第 83-85 行):
  ```js
  const MIMO_URL   = 'https://api.xiaomimimo.com/v1/chat/completions'
  const MIMO_KEY   = 'sk-...'          // ⚠️ 硬编码的 API key 在这里,别提交到公开仓库
  const MIMO_MODEL = 'mimo-v2.5'
  ```
- **网络请求**:`Fetch.request({url, method, headers, body, timeout})` → `Promise<{status, body}>`,timeout 单位是**秒**。
- **问答流程**:`askQuestion(q)` → 组装 messages → Fetch → `parseAnswer(raw)` 取 `choices[0].message.content`。
- **调试日志**:`hlog()` 用 `console.warn('[HBTEST] ...')`(设备上只有 warn 才落盘)。
- **自动提问**:`onShow` 在 1.5 秒后自动问第一个问题(方便验证联网)。
- **布局**:纯 flex,外层 row = 左按钮列 + 主区;主区 column 三段(顶栏/主体/底栏)。答案区和问题列表用 `<scroller>` 支持滚动。

---

## 4. PC 模拟器预览(可选,开发时用)

### 为什么这么绕
模拟器有三个坑,依次叠加(全部已解决):

| 坑 | 现象 | 解法 |
|----|------|------|
| 1. 缺原生模块 | 窗口全白 | `api-mock/langningchen.js` 桩(mock 构建时替换 langningchen) |
| 2. libcurl 无 SSL | https 发不出,报 `Protocol "https" not supported` | `sim-proxy.js` 本地明文中转到真实 https |
| 3. data 双重序列化 | 中文 body 返回 400 | 桩里 `data` 传对象而非字符串,模拟器自己序列化 |

> 换带 SSL 的 libcurl 会让 appx.exe 崩溃(ABI 冲突),此路不通,别试。

### 启动步骤(需两个常驻进程)

**终端 1 — 起代理**(保持开着):
```bash
cd D:/project/dictpen/system/reverse/newmini
node sim-proxy.js
# 看到 [proxy] listening http://127.0.0.1:8787 即成功
```

**终端 2 — 起模拟器**:
```bash
cd D:/project/dictpen/system/reverse/newmini
node D:/project/dictpen/system/reverse/aiot.js simulator ./
```

- 改 `src/` 下文件 → 自动热重载。
- 改 `api-mock/` 下文件 → 需手动重启模拟器(不在 watch 范围)。

### 验证代理是否通(不依赖模拟器)
```bash
cd /tmp && printf '%s' '{"model":"mimo-v2.5","messages":[{"role":"user","content":"1+1=?"}],"stream":false}' > t.json
curl -s -X POST "http://127.0.0.1:8787/v1/chat/completions" \
  -H "X-Target-Host: api.xiaomimimo.com" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <MIMO_KEY>" \
  --data-binary @t.json
# 返回带 "content":"2" 即代理正常
```

### 常见故障
- **窗口空白** → 检查 `.falcon_/index.js` 开头是不是桩内容(`grep MOCK .falcon_/index.js`)。若还是裸 `import ... langningchen`,说明没走 mock 构建。
- **点问题没反应/一直"思考中"** → 看代理终端日志有没有 `[proxy] POST ...`;没有=模拟器没发出请求,有 `status=400`=body 问题,有 `upstream error`=代理连不上外网。
- **appx 一发请求就退出(exit 1)** → 多半是 libcurl.dll 被换过。确认 `haasui-sim/haasui-simulator-windows-64/libcurl.dll` 是原版(大小 410624),被换过就 `cp libcurl.dll.orig libcurl.dll` 还原。
- **cygwin `Resource temporarily unavailable` / 残留 appx** → 后台进程太多耗尽 fork。用 `taskkill //IM appx.exe //F` 清理。

### 模拟器限制
- 只能预览 UI + 验证联网链路。真机行为(原生 Fetch、设备屏幕旋转、触摸)仍需上设备验证。
- 模拟器物理逻辑分辨率与设备一致(936×280 横屏画布)。

---

## 5. 相关文件位置

- **aiot.js shim**:`D:/project/dictpen/system/reverse/aiot.js`(绕过 Node24 破坏 aiot-cli 的 http_parser 依赖)
- **libcurl 备份**:`haasui-sim/haasui-simulator-windows-64/libcurl.dll.orig`
- **设备抓屏工具**:`D:/project/dictpen/system/reverse/drmshot_free.c`(真机验证渲染用)
- **记忆文件**:`C:/Users/xusih/.claude/projects/D--project-dictpen-system/memory/`(各主题的踩坑真相)

---

## 6. 待办 / 用户自己接手的部分

- [ ] 语音条"有问题尽管问我"(`src/assets/xiaop/speak.png`)—— 用户想自己改样式/换图。
- [ ] 三张自定义图待替换:标题艺术字、P老师形象、提示条(目前是占位)。
