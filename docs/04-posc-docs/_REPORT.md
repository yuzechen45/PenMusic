# POSC 文档下载与资源链接检测报告

- 源站点: https://docs.posc.net/  (docsify 站点)
- 生成时间: 2026-07-05

## 一、文档下载结果

- 侧边栏(`_sidebar.md`)共列出文档页面: **107** 个
- 成功下载为 Markdown: **105** 个
- 下载失败(404): **2** 个

### 失败页面

| 页面路径 | 状态 | 说明 |
|---|---|---|
| `quick/simple` | HTTP 404 | 该页面在侧边栏中被引用, 但服务端无对应 .md 文件 |
| `app/ui/slider` | HTTP 404 | 该页面在侧边栏中被引用, 但服务端无对应 .md 文件 |

> 另: 站点首页(README.md/index)与 `_sidebar.md` 已一并保存。

### 已下载文档目录结构

```
  (根目录)                          (3 个文件)
  app                            (3 个文件)
  app/css                        (7 个文件)
  app/css/common                 (8 个文件)
  app/event                      (5 个文件)
  app/modelUse                   (1 个文件)
  app/simulator                  (2 个文件)
  app/ui                         (14 个文件)
  debug/chrome                   (3 个文件)
  debug/memory                   (2 个文件)
  debug/performance              (2 个文件)
  debug/test                     (1 个文件)
  faq                            (2 个文件)
  jsapi                          (3 个文件)
  jsapi/bashi                    (17 个文件)
  jsapi/env                      (2 个文件)
  jsapi/ext                      (3 个文件)
  jsapi/system                   (1 个文件)
  jsapi/system/falcon            (5 个文件)
  jsapi/system/file_crypto       (5 个文件)
  opensource                     (6 个文件)
  quick                          (5 个文件)
  system_env_compile             (5 个文件)
```

## 二、资源链接可用性检测

对所有 Markdown 文档中出现的**外部网络链接**(图片、下载包、参考站点等)进行实际请求检测, 并对可疑链接(SSL/超时)做了**逐字节下载验证**。

- 检测链接总数: **51**
- 可正常访问/下载: **40**
- 不可访问/不可下载: **11**

### 不可用资源链接(重点关注)

| 资源链接 | 状态 | 说明 | 出现于 |
|---|---|---|---|
| https://en.wikipedia.org/wiki/Bézier_curve | TIMEOUT | 下载测试: 60s 超时, 0 字节 (维基百科在此环境不可达) | app/css/common/transition.md |
| https://gh.llkk.cc/https://github.com/penosext/bs_haasui/releases/download/class/studio_video_1754557085517.mp4 | 522 | GitHub代理镜像源不可用; 直链亦为404 — 视频资源不存在 | aboutfile.md |
| https://gitee.com/walosx/haasui-test-example | 403 | ct=application/json; charset=utf-8 | jsapi/bashi/bashi.md |
| https://hli.aliyuncs.com/o/config/haasui/simulator/windows_x64/haasui-simulator-windows-64_v1.4.zip | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — 模拟器无法下载 | quick/env.md |
| https://hli.aliyuncs.com/o/config/miniapp/haas-ui-simulator-ubuntu.zip | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — 模拟器无法下载 | quick/env.md |
| https://hli.aliyuncs.com/o/config/simulator/haas-ui-simulator-mac-v2.zip | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — 模拟器无法下载 | quick/env.md |
| https://hli.aliyuncs.com/xyfolder/miniapp-wasm/index.html | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — Chrome浏览器体验demo不可访问 | index.md; show.md; opensource/case1.md |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/haasui_smart_clock.zip | TIMEOUT | 下载测试超时 0 字节 (偶发可访问, 不稳定) | opensource/case2.md |
| https://vscode.cdn.azure.cn/stable/899d46d82c4c95423fb7e10e68eba52050e30ba3/VSCode-darwin-universal.zip | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — VSCode Mac 下载不可用 | quick/env.md |
| https://vscode.cdn.azure.cn/stable/899d46d82c4c95423fb7e10e68eba52050e30ba3/VSCodeUserSetup-x64-1.63.2.exe | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — VSCode Windows 下载不可用 | quick/env.md |
| https://vscode.cdn.azure.cn/stable/899d46d82c4c95423fb7e10e68eba52050e30ba3/code_1.63.2-1639562499_amd64.deb | SSL_ERROR | TLS 握手失败(unexpected eof), 0 字节 — VSCode Linux 下载不可用 | quick/env.md |

**不可用资源分类说明:**

1. **模拟器下载包(3个)** — `hli.aliyuncs.com` 上的 Windows/Ubuntu/Mac 模拟器 zip: TLS 握手失败(`unexpected eof while reading`), 实测 0 字节, **无法下载**。
2. **Chrome 浏览器体验 Demo** — `hli.aliyuncs.com/xyfolder/miniapp-wasm/index.html`(首页重点推荐): 同样 TLS 失败, **不可访问**。
3. **VSCode 安装包(3个)** — `vscode.cdn.azure.cn` 上的 Mac/Windows/Linux 安装包: TLS 握手失败, **无法下载**。
4. **演示视频** — `studio_video_1754557085517.mp4`: GitHub 直链 404, 代理镜像 `gh.llkk.cc` 返回 522, **资源不存在**。
5. **测试仓库** — `gitee.com/walosx/haasui-test-example`: 返回 403, 疑似私有仓库, **需授权访问**。
6. **智能时钟示例包** — `haasui_smart_clock.zip`: 下载超时, 偶发可访问, **不稳定**。
7. **维基百科参考链接** — `Bézier_curve`: 此环境超时不可达(非下载资源, 仅为参考链接)。

> 注: `hli.aliyuncs.com`(阿里云)与 `vscode.cdn.azure.cn`(Azure中国CDN) 的 TLS 失败可能与此沙箱网络环境有关, 在中国大陆网络下或可正常访问; 但从当前环境实测均无法下载。

### 可正常访问/下载的资源链接

| 资源链接 | 状态 | 备注 |
|---|---|---|
| http://cubic-bezier.com/ | 200 | ct=text/html; charset=utf-8 |
| http://lesscss.org/ | 200 | ct=text/html; charset=utf-8 |
| http://nodejs.cn/download/ | 200 | ct=text/html |
| https://cdn.nlark.com/yuque/0/2022/png/22926258/1655276378821-1aac2f60-6b57-4b07-aa1d-510ae45196af.png?x-oss-process=image%2Fresize%2Cw_1500%2Climit_0%2Fresize%2Cw_675%2Climit_0 | 200 | ct=image/png |
| https://cn.vuejs.org/v2/guide/components-custom-events.html | 200 | ct=text/html; charset=utf-8 |
| https://cn.vuejs.org/v2/guide/events.html | 200 | ct=text/html; charset=utf-8 |
| https://code.visualstudio.com/ | 200 | ct=text/html; charset=utf-8 |
| https://detail.tmall.com/item.htm?abbucket=1&id=666601380809&rn=3a5a2befecae663e6c7425f5974f0263&scene=taobao_shop&spm=a1z10.1-b-s.w5003-24933023705.3.679e58fdti8rfv | 200 | ct=text/html;charset=UTF-8 |
| https://detail.tmall.com/item.htm?id=649656608352&rn=9f9ed71ade0aadb9f0df71102ff1c83f&abbucket=4 | 200 | ct=text/html;charset=UTF-8 |
| https://detail.tmall.com/item.htm?id=680368334196&skuId=4878596525113&user_id=3643428960&cat_id=2&is_b=1&rn=68b03b24e8a33674c65f5e2e8ad0b861 | 200 | ct=text/html;charset=UTF-8 |
| https://developer.mozilla.org/zh-CN/docs/Web/CSS/CSS_Box_Model/Introduction_to_the_CSS_box_model?spm=a2c7j.-zh-docs-styles-common-styles.0.0.3f9560fdvh2hYM | 200 | ct=text/html |
| https://developer.mozilla.org/zh-CN/docs/Web/Guide/CSS/Using_CSS_gradients | 200 | ct=text/html |
| https://g.alicdn.com/iot_miniapp/falcon-ui-demo/0.0.13/images/gif.gif | 200 | ct=image/gif |
| https://gitee.com/WalOS/haasui-package | 200 | ct=text/plain; charset=utf-8 |
| https://gitee.com/mzrui/bs_haasui/blob/master/libjsapi_wos.so | 200 | ct=text/html; charset=utf-8 |
| https://gitee.com/mzrui/bs_haasui/tree/master/haas_ac_demo | 200 | ct=text/html; charset=utf-8 |
| https://github.com/NixOS/patchelf/releases/tag/0.12 | 200 | ct=text/html; charset=utf-8 |
| https://github.com/TryGhost/node-sqlite3/wiki/API | 200 | ct=text/html; charset=utf-8 |
| https://github.com/ratboy666/qjs-sqlite3 | 200 | ct=text/html; charset=utf-8 |
| https://haas.iot.aliyun.com/haasui | 200 | ct=text/html; charset=utf-8 |
| https://img.alicdn.com/tps/i2/TB1hRb1IXXXXXX3XVXXXQaP.pXX-87-87.jpeg | 200 | ct=image/jpeg |
| https://iotx-haas-linkin.oss-cn-shanghai.aliyuncs.com/o/config/haasui/mov/HaaS%20UI%20%E6%BC%94%E7%A4%BA%E6%95%88%E6%9E%9C%E8%A7%86%E9%A2%91.mov | 200 | ct=video/quicktime |
| https://iotx-haas-linkin.oss-cn-shanghai.aliyuncs.com/o/config/public-examples/input.zip | 200 | ct=application/zip |
| https://nodejs.org/ | 200 | ct=text/html; charset=utf-8 |
| https://nodejs.org/api/fs.html#fspromisesreadfilepath-options | 200 | ct=text/html; charset=utf-8 |
| https://nodejs.org/zh-cn/ | 200 | ct=text/html; charset=utf-8 |
| https://nodejs.org/zh-cn/download/ | 200 | ct=text/html; charset=utf-8 |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/falcon-demo-v2.zip | 200 | ct=application/zip |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/haas-ui-watch.zip | 200 | 可下载 (实测获取 512KB, application/zip; 首次检测超时为偶发) |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/haasui_air_condition.zip | 200 | ct=application/zip |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/haasui_factory_test.zip | 200 | ct=application/zip |
| https://raw.githubusercontent.com/penosext/bs_haasui/refs/heads/master/timer-examples.zip | 200 | 可下载 (实测完整获取 2963B, application/zip) |
| https://registry.npmmirror.com | 200 | ct=application/json; charset=utf-8 |
| https://vuejs.org/images/logo.png | 200 | ct=image/png |
| https://www.baidu.com | 200 | ct=text/html; charset=utf-8 |
| https://www.runoob.com/nodejs/nodejs-npm.html | 200 | ct=text/html; charset=UTF-8 |
| https://www.runoob.com/nodejs/nodejs-tutorial.html | 200 | ct=text/html; charset=UTF-8 |
| https://www.yuque.com/attachments/yuque/0/2023/pdf/1434115/1688042428435-88137554-4b0c-4be0-bc1c-b21f610a6996.pdf | 200 | ct=text/html; charset=utf-8 |
| https://www.yuque.com/wcye0k/haasui/athe1h | 200 | ct=text/html; charset=utf-8 |
| https://www.yuque.com/wcye0k/haasui/uymera | 200 | ct=text/html; charset=utf-8 |

## 三、结论

- 文档转换: 侧边栏 107 个页面中成功转换 105 个为 Markdown, 失败 2 个(服务端缺失对应文件)。
- 资源链接: 51 个外部链接中 40 个可用, 11 个不可用。
- **需重点关注**: 3 个模拟器下载包、Chrome体验Demo、VSCode安装包(共7个)因 TLS 失败无法下载; 1 个演示视频资源404 不存在。建议站点维护者核查这些资源链接。
