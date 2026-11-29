# 实验:第三方自建 app 与 falcon 服务 —— 边界修正 (2026-07-08)

> **结论修正**:不能把「第三方无法用 falcon」一棒子打死。要区分 **「注册/启动自己的 falcon 服务」** 与 **「作为客户端连接已有系统服务」** —— 这是两条不同的授权路径。

---

## 1. 实验矩阵(真机 SN MF53000010611244, 固件 4.34.0)

| 操作 | 命令/代码 | 第三方 app | 官方 app | 日志/现象 |
|---|---|---|---|---|
| **启动自己的服务** | `miniapp_cli startService 8001783413637201 probe-svc` | ❌ `not authorized` | N/A | 服务 `.js.bin` 已落盘,但 `onCreate` 未跑,零 `[HBSVC]` |
| **启动官方服务** | `miniapp_cli startService 8080292157485624 history` | ✅ CLI `ret:0` | ✅ | `history: onCreate` 出现 |
| **页面 require 代理** | `require('$service_proxy')` (probeapp/newmini 页面 scope) | ✅ | ✅ | newmini: `reg $service_proxy ok`; probeapp: `[FALCON] require ok` |
| **连接系统服务** | `new Proxy(); proxy.connect('falcon://8080282263329158/userCenter')` | ✅ 无 throw | ✅ | `[FALCON] connect(...) called` |
| **发服务命令** | `proxy.sendCommand('isLogin', '', cb)` | ⚠️ 待完善 | ✅(官方) | `dispatched` 有,**回调未观测到**(可能需 `onConnected` 先触发/单连接限制/命令名) |
| **原生捷径** | `new UserCenterCommon().isLogin()` | ✅ 返回 `true` | ✅ | 不经 `$service_proxy` 也能读登录态 |

---

## 2. 硬边界(已验证):第三方不能 **startService 自己的服务**

probeapp 实验(`services/probe-svc.js` + app.json `services` 声明):

- 构建/打包/安装 ✅ → `.../a/services/probe-svc.js.bin` 就位
- `miniapp_cli startService 8001783413637201 probe-svc` → CLI `{"ret":0}` 但引擎报错:

```
ERROR miniapp[311]: startService(8001783413637201, probe-svc) not authorized
```

libfalcon.so 字符串:`startService(%s, %s) not authorized`、`JSAms::checkPermission`、`permissionIds`。

**与 `libs/` 目录无关**:官方服务型 app 有 `libs/libjsapi_*.so`;probeapp 无 libs(安装报 harmless 警告),但授权失败发生在实例化前,补空 libs 不能解。

**与先 start 页面无关**:先 `miniapp_cli start probeapp` 再 startService → 仍 `not authorized`。

---

## 3. 新发现(推翻旧推论):第三方 **可以** 用 `$service_proxy` 客户端

### 3.1 页面 scope `require('$service_proxy')` 不崩

旧笔记(§5.10)称 falcon 五模块含 `$service_proxy` 预加载即白屏 —— **对 `$service_proxy` 不准确**。

2026-07-08 实测:
- **newmini** `index.vue` → `[HBTEST] reg $service_proxy ok`
- **probeapp** `runFalconProxyProbe` → `[FALCON] require ok typeof=function`

仍可能崩的是 **`pm` / `$am` / `$updater` / `input`**(未在本轮重测,保持谨慎)。

### 3.2 connect 系统已有服务 —— 客户端路径未拦

probeapp 页面 scope:

```javascript
const proxy = new (require('$service_proxy'))()
proxy.connect('falcon://8080282263329158/userCenter')  // OK
proxy.sendCommand('isLogin', '', cb)                    // dispatched, cb 待观测
```

**无** `not authorized` / `Permission denied` 日志(对比 startService 自建服务)。

注意:`$service_proxy` 实例**同时只连一个** falcon URI;连第二个 URI 时 `isConnected()` 已为 true(仍连着第一个)。

### 3.3 sendCommand 回调 —— ✅ 已打通(2026-07-09)

**第三方 app 页面 scope 完整调用系统服务成功**,回调正常返回:
```
[FALCON] connect(falcon://8080282263329158/userCenter) called
[FALCON] onConnected fired isConnected=true
[FALCON] sendCommand(isLogin) after onConnected
[FALCON] isLogin CALLBACK code=0 r=true      ← 回调返回,已登录
```
- **关键:`sendCommand` 必须在 `proxy.onConnected` 回调里发**(connect 是异步的)。之前"未见 CALLBACK"的根因就是连接还没建立(`isConnected()` 还是 false)就发了命令,而非授权拦截。
- 正确调用序:`p = new (require('$service_proxy'))()` → `p.onConnected = () => { p.sendCommand('isLogin','',(code,r)=>{...}) }` → `p.connect('falcon://8080282263329158/userCenter')`。回调签名 `(code, result)`,`code=0` 成功。
- 这与官方 history 服务反汇编里连 userCenter 的写法**完全一致**(`svc_dump/history.qdis`:`new service_proxy` → `connect` → 设 `onConnected` → `sendCommand('isLogin', '', cb)`,cb 收 `(n,o)` 即 code/result)。
- **第三方 app 与官方 app 用的是同一套客户端 API,无授权差异**(startService 才有授权闸;客户端 connect+sendCommand 无)。

### 3.4 原生模块捷径:userCenterCommon

probeapp 同轮探针:`userCenterCommon.isLogin() = true` —— 部分「个人中心」能力**不必**绕 falcon 服务。

---

## 4. 对 newmini 路线的影响(修正)

| 路线 | 旧判断 | 修正后 |
|---|---|---|
| ship 自建 service + startService | ❌ 不通 | ❌ **仍不通**(授权闸) |
| 页面 `$service_proxy` connect+sendCommand+回调 | cb 待观测 | ✅ **完整打通**(onConnected 里发命令,回调 `(code,r)` 正常) |
| 页面 `$service_proxy` 连 `record-service` 做 ASR | ❌ require 崩 | ⚠️ **require/connect/sendCommand 机制已通**,`startSpeech`+asr 事件待具体实测 |
| 页面 `$service_proxy` 连 `history` 写 `addHistory` | ❌ 需自建 service | ⚠️ **机制已通**(客户端路径),`addHistory` 具体参数待实测 |
| `userCenterCommon` 读登录/用户信息 | 未强调 | ✅ 已验证 `isLogin()` |
| root adb `sqlite3` 直写 | ✅ | ✅ 仍是最稳研究路径 |

**结论更新:newmini 的 asr.js / 持久化可走页面 scope `$service_proxy` 客户端路径**(不必搬进 service 上下文,也不受 startService 授权闸限制)。通用调用序已验证:`new Proxy → 设 onConnected(内发 sendCommand) → connect(falcon://官方appid/svc)`。剩下的是各服务具体 action 的参数/事件实测(record-service 的 startSpeech + asrResultChanged;history 的 addHistory 数组参数)。

---

## 5. libfalcon 授权模型(推测,待逆)

```
startService(callerAppId, serviceName)
  → ServiceStack::startService
  → JSAms::checkPermission / pm::checkPermission
  → 若 targetAppId==callerAppId 且 caller 非官方授权 appid → "not authorized"

$service_proxy.connect("falcon://官方appid/官方服务")
  → 走客户端代理栈,**不经过** startService 同名检查(至少 userCenter 无拒)
```

云侧痕迹仍在:`aiot_mqtt_connect not authorized`、`dynreg`/`ds` —— 可能影响更深的能力,但不阻止基础 connect。

---

## 6. 工程留档

- 探针代码:`reverse/probeapp/src/pages/index/index.vue` → `runFalconProxyProbe()`
- 自建服务(不可启动):`reverse/probeapp/src/services/probe-svc.js`
- 设备实验脚本:`reverse/_svc_experiment.sh` 等(临时,可删)

---

## 7. 下一步(优先级)

1. 精简 falcon-only 小页面(或 probe 优先跑 falcon),`onConnected` 后 `isLogin` / `addHistory` 实测回调
2. newmini 真机点语音按钮,看 `[HBTEST] asr connect/startSpeech` 与 `asrResultChanged`
3. 区分 `pm`/`$am`/`$updater`/`input` 是否仍预加载崩
4. 不尝试改 libfalcon.so(铁律)
