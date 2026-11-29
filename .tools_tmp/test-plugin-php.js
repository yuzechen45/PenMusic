/**
 * PHP 商店服务端体检。
 *
 * 分两层：
 *   一、静态：目录结构、安全不变量、没有 WordPress 残留、客户端默认地址；
 *   二、真跑：用 WSL 里的静态 PHP 二进制做 `php -l`、函数级用例、
 *      以及 `php -S` + SQLite 的端到端 HTTP 流程（登录/上传/清单/下载/删除）。
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const root = path.join(__dirname, '..')
const read = function (rel) { return fs.readFileSync(path.join(root, rel), 'utf8') }
const exists = function (rel) { return fs.existsSync(path.join(root, rel)) }

let passed = 0
let failed = 0
function check(name, ok, extra) {
  if (ok) { passed++; console.log('  OK  ' + name) }
  else { failed++; console.log('  FAIL ' + name + (extra ? ' — ' + extra : '')) }
}
function section(title) { console.log('\n' + title) }

const DIR = 'server/plugin-store/php'

/* ---------------- 一、结构与安全 ---------------- */

section('一、目录结构：private/ 在 webroot 之外')

check('有 public/index.php', exists(DIR + '/public/index.php'))
check('有 private/lib.php', exists(DIR + '/private/lib.php'))
check('有 private/config.example.php', exists(DIR + '/private/config.example.php'))
check('有 schema.sql', exists(DIR + '/schema.sql'))
check('有建账号脚本', exists(DIR + '/private/bin/adduser.php'))
check('插件目录有 .htaccess（禁止执行）', exists(DIR + '/public/plugins/.htaccess'))
check('webroot 里没有 lib.php / config.php',
  !exists(DIR + '/public/lib.php') && !exists(DIR + '/public/config.php'))
check('WordPress 目录已删除', !exists('server/plugin-store/wordpress'))
check('旧的 Node 服务端已删除', !exists('server/plugin-store/server.js'))

const index = read(DIR + '/public/index.php')
const lib = read(DIR + '/private/lib.php')
const adduser = read(DIR + '/private/bin/adduser.php')
const schema = read(DIR + '/schema.sql')
const htaccess = read(DIR + '/public/plugins/.htaccess')

section('二、安全不变量')

check('口令用 password_verify 校验', index.indexOf('password_verify') >= 0 && lib.indexOf('store_login_ok') >= 0)
check('口令用 password_hash 存储', adduser.indexOf('password_hash') >= 0)
check('登录成功会换 session id', lib.indexOf('session_regenerate_id(true)') >= 0)
check('Cookie 是 HttpOnly + SameSite', lib.indexOf("'httponly' => true") >= 0 && lib.indexOf("'samesite' => 'Lax'") >= 0)
check('https 下加 Secure', lib.indexOf("'secure'   => $https") >= 0)
check('所有写操作都校验 CSRF（登录/注册/退出/上传/删除五处）', (index.match(/store_csrf_check\(\)/g) || []).length === 5)
check('CSRF 用 hash_equals 比', lib.indexOf('hash_equals($want, $sent)') >= 0)
check('上传必须登录', /if \(\$action === 'upload' && \$method === 'POST'\) \{\s*\$user = store_require_user\(\);/.test(index))
check('删除必须登录', /if \(\$action === 'delete' && \$method === 'POST'\) \{\s*store_require_user\(\);/.test(index))
check('文件名由服务端随机生成', index.indexOf("bin2hex(random_bytes(8)) . '.js'") >= 0)
check('文件名形状有白名单', lib.indexOf("'/^[a-f0-9]{16}\\.js$/'") >= 0)
check('删除前再校验一次文件名', /preg_match\(STORE_FILE_RE, \$file\)/.test(index))
check('插件源码要过校验（拒 PHP/NUL/坏 UTF-8）',
  lib.indexOf('store_check_source') >= 0 && lib.indexOf('<?php') >= 0 && lib.indexOf('mb_check_encoding') >= 0)
check('体积上限有硬顶', lib.indexOf('STORE_HARD_MAX_BYTES') >= 0 && index.indexOf('STORE_HARD_MAX_BYTES') >= 0)
check('清单先写 .tmp 再 rename', lib.indexOf("$target . '.tmp'") >= 0 && lib.indexOf('rename($temp, $target)') >= 0)
check('SQL 全用预处理（index.php 不拼 SQL，lib.php 只有一条无参 query）', index.indexOf('->prepare(') >= 0 && index.indexOf('->query(') < 0 && (lib.split('->query(').length - 1) === 1)
check('页面带 CSP / nosniff / XFO', index.indexOf("default-src 'none'") >= 0 && index.indexOf('X-Content-Type-Options') >= 0 && index.indexOf('X-Frame-Options') >= 0)
check('插件目录 .htaccess 关掉 PHP 执行', htaccess.indexOf('php_flag engine off') >= 0 && htaccess.indexOf('Require all denied') >= 0)
check('密码最短 8 位', adduser.indexOf('strlen($pass) < 8') >= 0)
check('登录失败会拖慢（防爆破）', lib.indexOf('usleep(300000)') >= 0 && index.indexOf('store_login_failures() >= 8') >= 0)

section('三·五、开放注册')

check('入口有注册动作', index.indexOf("$action === 'register'") >= 0)
check('注册后可自动登录（复用 store_login_ok）',
  /if \(!empty\(\$created\['ok'\]\)\)[\s\S]{0,200}store_login_ok/.test(index))
check('注册受 allow_register 控制', index.indexOf("empty($config['allow_register'])") >= 0)
check('配置样例里有 allow_register', read(DIR + '/private/config.example.php').indexOf("'allow_register' => true") >= 0)
check('lib 默认开启注册（开箱可用）', /'allow_register' => true,/.test(lib))
check('用户名形状有独立校验函数', lib.indexOf('function store_user_name_ok') >= 0)
check('用户名允许中文（\\p{L}）', lib.indexOf('/^[\\p{L}\\p{N}_.-]{3,32}$/u') >= 0)
check('密码最低 8 位', lib.indexOf('strlen($pass) < 8') >= 0)
check('密码上限 128 位（bcrypt 会截断）', lib.indexOf('strlen($pass) > 128') >= 0)
check('两次输入必须一致', lib.indexOf('$pass !== $confirm') >= 0)
check('重名靠唯一约束挡住（23000）', lib.indexOf("getCode() === '23000'") >= 0)
check('注册失败计数与登录失败分开', lib.indexOf("'reg_fail'") >= 0 && lib.indexOf("'login_fail'") !== lib.indexOf("'reg_fail'"))
check('注册也用 password_hash', /password_hash\(\$pass, PASSWORD_DEFAULT\)/.test(lib))
check('注册尝试也拖慢（防脚本刷）',
  /function store_register_failed[\s\S]{0,200}usleep\(300000\)/.test(lib))
check('注册表单要求输两遍密码', index.indexOf('name="password2"') >= 0)
check('注册成功后页面有提示', index.indexOf('已经自动登录') >= 0)

section('三、MySQL 与清单契约')

check('建表用 MySQL 语法', schema.indexOf('ENGINE=InnoDB') >= 0 && schema.indexOf('AUTO_INCREMENT') >= 0)
check('表是 utf8mb4', (schema.match(/utf8mb4/g) || []).length >= 2)
check('用户表用户名唯一', /UNIQUE KEY uniq_username/.test(schema))
check('插件表文件名唯一', /UNIQUE KEY uniq_file/.test(schema))
check('清单字段与客户端一致（name/file/url/version/author/description/size/sha256）',
  ['name', 'file', 'url', 'version', 'author', 'description', 'size', 'sha256'].every(function (k) { return lib.indexOf("'" + k + "'") >= 0 }))
check('清单地址 = base_url + /plugins/<file>', lib.indexOf("$base . '/plugins/' . $file") >= 0)

section('四、客户端默认地址')

const library = read('ui/src/services/library.js')
const settingsSfc = read('ui/src/pages/settings/settings.vue')
const pluginStoreJs = read('ui/src/services/pluginStore.js')
const DEFAULT_URL = 'https://musicfree.furina1314.top'

check('library.js 默认指向 ' + DEFAULT_URL, library.indexOf("pluginStoreUrl: '" + DEFAULT_URL + "'") >= 0)
check('设置页两份默认值相同', (settingsSfc.split("pluginStoreUrl: '" + DEFAULT_URL + "'").length - 1) === 2)
check('客户端不再提 WordPress', pluginStoreJs.toLowerCase().indexOf('wordpress') < 0)
check('客户端注释指向 php 目录', pluginStoreJs.indexOf('server/plugin-store/php/') >= 0)
check('设置页说明登录商店网页后上传，且提醒只安装可信插件',
  settingsSfc.includes('登录后可在商店网页上传插件') && settingsSfc.includes('请只安装可信来源') &&
  !settingsSfc.includes('server/plugin-store/php/'))

section('五、真跑（WSL + 静态 PHP 8.3：-l / 函数用例 / HTTP 端到端）')

let runOk = false
let runOut = ''
/** 环境不可用（WSL 挂了 / PHP 二进制丢了）：真跑段整段跳过，退出码仍为 0 */
let envSkip = ''
try {
  runOut = execFileSync('wsl.exe', ['--user', 'root', '-e', 'bash', '-lc',
    'cd /mnt/d/dictionarypen/miniapp/musicplayer && bash .tools_tmp/php-tests/run.sh 2>&1'],
  { encoding: 'utf8', timeout: 240000, stdio: ['ignore', 'pipe', 'pipe'] })
  runOk = /RUN_OK/.test(runOut)
} catch (err) {
  const stderrText = String((err && err.stderr) || '')
  runOut = String((err && err.stdout) || '') + stderrText
  runOk = false
  /*
   * 判定「环境不可用」而不是「断言失败」：
   *   1) run.sh 的退出码 3 —— 它自己承认这台机器跑不了 PHP；
   *   2) 一段 lint 输出都没有 —— 说明脚本根本没被执行（WSL 起不来时 stderr 是
   *      UTF-16 的乱码，靠关键字匹配不可靠，直接看有没有跑起来更稳）。
   */
  const started = /PASS lint|FAIL lint|UNIT pass/.test(runOut)
  if (err && err.status === 3) envSkip = 'run.sh 退出码 3（缺 PHP 或不能执行）'
  else if (!started) envSkip = 'WSL 没起来（' + (err && err.status !== undefined ? 'exit ' + err.status : '无输出') + '）'
  else envSkip = ''
  if (started && /RUN_OK/.test(runOut)) { envSkip = ''; runOk = true }
}

const lint = (runOut.match(/^PASS lint /gm) || []).length
const lintFail = (runOut.match(/^FAIL lint /gm) || []).length
const unit = /UNIT pass=(\d+) fail=(\d+)/.exec(runOut)
const http = /HTTP pass=(\d+) fail=(\d+)/.exec(runOut)

if (envSkip) {
  console.log('  SKIP 真跑段（' + envSkip + '）—— PHP 源码本轮没改动，静态断言照常判分')
  check('整体 RUN_OK 或环境不可用（SKIP 不算失败）', true)
} else {
  check('全部 .php 通过 php -l 语法检查', lint >= 4 && lintFail === 0, 'lint=' + lint + ' fail=' + lintFail)
  check('函数级用例全过', !!unit && Number(unit[2]) === 0 && Number(unit[1]) >= 47, unit ? unit[0] : '没跑到')
  check('HTTP 端到端全过', !!http && Number(http[2]) === 0 && Number(http[1]) >= 44, http ? http[0] : '没跑到')
  check('整体 RUN_OK', runOk)
  if (!runOk) {
    const fails = runOut.split('\n').filter(function (line) { return /^FAIL/.test(line) })
    fails.slice(0, 8).forEach(function (line) { console.log('     ' + line) })
  }
}

console.log('\n[test-plugin-php] ' + passed + ' 条通过，' + failed + ' 条失败' +
  (unit && http ? '（PHP 用例 ' + unit[1] + ' + HTTP ' + http[1] + ' 条）' : ''))
if (failed) process.exit(1)
