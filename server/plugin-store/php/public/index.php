<?php
/**
 * PenMusic 音源商店 —— 单文件入口。
 *
 * 路由（都指到本文件）：
 *   GET  index.php                 登录页 / 管理页（看登录态）
 *   POST index.php?a=login         登录
 *   POST index.php?a=register      注册（配置里 allow_register 为 true 时开放）
 *   POST index.php?a=logout        退出
 *   POST index.php?a=upload        上传插件（要登录）
 *   POST index.php?a=delete        删除插件（要登录）
 *
 * 静态文件：
 *   manifest.json                  每次增删后由本程序重写
 *   plugins/<16 位十六进制>.js      插件源码，直接由 Web 服务器当静态文件发
 */

declare(strict_types=1);

require dirname(__DIR__) . '/private/lib.php';

$config = store_config();
$action = (string) ($_GET['a'] ?? '');
$method = (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET');

/* ---------------------------------------------------------------- 动作 */

if ($action === 'login' && $method === 'POST') {
    store_csrf_check();
    if (store_login_failures() >= 8) {
        store_flash('试得有点多，过一会儿再来。');
        store_redirect('index.php');
    }

    $name = trim((string) ($_POST['username'] ?? ''));
    $pass = (string) ($_POST['password'] ?? '');
    $stmt = store_db()->prepare('SELECT id, username, pass_hash FROM store_users WHERE username = ? LIMIT 1');
    $stmt->execute(array($name));
    $row = $stmt->fetch();

    if ($row && password_verify($pass, (string) $row['pass_hash'])) {
        store_login_ok((int) $row['id'], (string) $row['username']);
        store_flash('已登录');
        store_redirect('index.php');
    }

    store_login_failed();
    store_redirect('index.php');
}

if ($action === 'register' && $method === 'POST') {
    store_csrf_check();
    if (empty($config['allow_register'])) {
        store_flash('本站没有开放注册。');
        store_redirect('index.php');
    }
    if (store_register_failures() >= 10) {
        store_flash('注册试得有点多，过一会儿再来。');
        store_redirect('index.php');
    }

    $created = store_create_user(
        (string) ($_POST['username'] ?? ''),
        (string) ($_POST['password'] ?? ''),
        (string) ($_POST['password2'] ?? '')
    );
    if (!empty($created['ok'])) {
        /* 注册完直接登录：少一步操作，也避免用户以为没注册上又注册一遍 */
        store_login_ok((int) $created['id'], (string) $created['name']);
        store_flash('账号已创建，已经自动登录。');
        store_redirect('index.php');
    }

    store_register_failed();
    store_flash((string) ($created['error'] ?? '注册失败'));
    store_redirect('index.php');
}

if ($action === 'logout' && $method === 'POST') {
    store_csrf_check();
    store_logout();
    store_redirect('index.php');
}

if ($action === 'upload' && $method === 'POST') {
    $user = store_require_user();
    store_csrf_check();

    $code = '';
    if (isset($_FILES['plugin']) && is_array($_FILES['plugin'])) {
        $file = $_FILES['plugin'];
        if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            store_flash('上传失败（错误码 ' . (int) ($file['error'] ?? -1) . '）');
            store_redirect('index.php');
        }
        if (!is_uploaded_file((string) $file['tmp_name'])) {
            store_flash('上传的文件不对劲');
            store_redirect('index.php');
        }
        $code = (string) file_get_contents((string) $file['tmp_name']);
    } else {
        /* 也支持直接粘贴源码 */
        $code = (string) ($_POST['code'] ?? '');
    }

    $limit = min((int) $config['max_bytes'], STORE_HARD_MAX_BYTES);
    if (strlen($code) > $limit) {
        store_flash('文件超过 ' . round($limit / 1024) . ' KB 了');
        store_redirect('index.php');
    }

    $problem = store_check_source($code);
    if ($problem !== '') {
        store_flash('这个文件收不了：' . $problem);
        store_redirect('index.php');
    }

    /* 文件名完全由服务端生成，和用户输入无关 */
    $name = store_clean($_POST['name'] ?? '', 64);
    if ($name === '') {
        $name = '未命名插件 ' . gmdate('m-d H:i');
    }

    $dir = store_plugin_dir();
    $file = bin2hex(random_bytes(8)) . '.js';
    $target = $dir . '/' . $file;
    if (file_put_contents($target, $code, LOCK_EX) === false) {
        store_flash('写不进去，检查 plugins/ 目录权限');
        store_redirect('index.php');
    }
    @chmod($target, 0644);

    $stmt = store_db()->prepare(
        'INSERT INTO store_plugins (file_name, name, version, author, description, size, sha256, uploader)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $stmt->execute(array(
        $file,
        $name,
        store_clean($_POST['version'] ?? '', 16),
        store_clean($_POST['author'] ?? '', 32) !== '' ? store_clean($_POST['author'] ?? '', 32) : (string) $user['username'],
        store_clean($_POST['description'] ?? '', 160),
        strlen($code),
        hash('sha256', $code),
        (string) $user['username'],
    ));

    store_write_manifest();
    store_flash('上传成功：' . $name);
    store_redirect('index.php');
}

if ($action === 'delete' && $method === 'POST') {
    store_require_user();
    store_csrf_check();

    $file = (string) ($_POST['file'] ?? '');
    if (!preg_match(STORE_FILE_RE, $file)) {
        store_flash('文件名不合法');
        store_redirect('index.php');
    }

    $path = store_plugin_dir() . '/' . $file;
    if (is_file($path) && !unlink($path)) {
        store_flash('删不掉文件，检查权限');
        store_redirect('index.php');
    }

    $stmt = store_db()->prepare('DELETE FROM store_plugins WHERE file_name = ?');
    $stmt->execute(array($file));

    store_write_manifest();
    store_flash('已删除 ' . $file);
    store_redirect('index.php');
}

/* ---------------------------------------------------------------- 视图 */

$user = store_user();
$plugins = store_plugins();
$flash = store_flash_take();
$csrf = store_csrf();
$manifestPath = (string) $config['manifest'];
$manifestTime = is_file($manifestPath) ? (int) filemtime($manifestPath) : 0;

header('Content-Type: text/html; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");

?><!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title><?= e($config['site_name']) ?></title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 18px 64px; background: #0f0f11; color: #fff;
         font: 15px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 28px 0 10px; color: #b9b9c0; font-weight: 600; }
  p.hint { margin: 0 0 20px; color: #888890; font-size: 13px; }
  .card { background: #1a1b1f; border: 1px solid rgba(255,255,255,.08); border-radius: 14px;
          padding: 16px; margin: 0 0 14px; }
  label { display: block; font-size: 13px; color: #b9b9c0; margin: 10px 0 4px; }
  input[type=text], input[type=password], input[type=file], textarea {
    width: 100%; padding: 9px 11px; border-radius: 10px; border: 1px solid rgba(255,255,255,.12);
    background: #101114; color: #fff; font: inherit; }
  textarea { min-height: 120px; resize: vertical; font-family: ui-monospace, Consolas, monospace; font-size: 13px; }
  button, .btn { display: inline-block; margin: 14px 8px 0 0; padding: 9px 16px; border: 0; border-radius: 999px;
           background: #4fe0c4; color: #06201b; font: inherit; font-weight: 700; cursor: pointer; }
  button.ghost { background: #232428; color: #b9b9c0; font-weight: 500; }
  button.danger { background: #3a1d21; color: #ff9aa6; font-weight: 500; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; }
  .row > div { flex: 1 1 180px; }
  .list { list-style: none; margin: 0; padding: 0; }
  .list li { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between;
             padding: 12px 0; border-top: 1px solid rgba(255,255,255,.07); }
  .list li:first-child { border-top: 0; }
  .meta { color: #888890; font-size: 12px; }
  .name { font-weight: 600; }
  code { font-family: ui-monospace, Consolas, monospace; font-size: 12px; color: #b9b9c0; }
  .flash { background: #14231f; border-color: rgba(79,224,196,.35); color: #b6f2e6; }
  a { color: #4fe0c4; }
</style>
</head>
<body>
<main>
<?php if ($flash !== '') : ?>
  <div class="card flash"><?= e($flash) ?></div>
<?php endif; ?>

<?php if ($user === null) : ?>
  <h1><?= e($config['site_name']) ?></h1>
  <p class="hint">登录后才能上传插件。没有账号可以<?= !empty($config['allow_register']) ? '直接在下面注册' : '找站长要（本站没有开放注册）' ?>。</p>
  <form class="card" method="post" action="index.php?a=login">
    <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
    <label for="u">用户名</label>
    <input id="u" type="text" name="username" autocomplete="username" required maxlength="32">
    <label for="p">密码</label>
    <input id="p" type="password" name="password" autocomplete="current-password" required>
    <button type="submit">登录</button>
  </form>
<?php if (!empty($config['allow_register'])) : ?>
  <h2>注册</h2>
  <form class="card" method="post" action="index.php?a=register">
    <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
    <label for="ru">用户名</label>
    <input id="ru" type="text" name="username" autocomplete="username" required
           maxlength="32" minlength="3">
    <p class="meta">3–32 个字符，可以用字母、数字、下划线、点或连字符（中文名也行）。</p>
    <label for="rp">密码</label>
    <input id="rp" type="password" name="password" autocomplete="new-password" required minlength="8">
    <label for="rp2">再输一次密码</label>
    <input id="rp2" type="password" name="password2" autocomplete="new-password" required minlength="8">
    <p class="meta">至少 8 位。密码只保存哈希，忘了只能重设。</p>
    <button type="submit">注册并登录</button>
  </form>
<?php endif; ?>

<?php else : ?>
  <h1><?= e($config['site_name']) ?></h1>
  <p class="hint">
    已登录：<strong><?= e($user['username']) ?></strong> ·
    清单地址 <a href="manifest.json">manifest.json</a>
    <?= $manifestTime > 0 ? '（' . e(date('Y-m-d H:i', $manifestTime)) . ' 更新）' : '（还没生成）' ?>
    <form method="post" action="index.php?a=logout" style="display:inline">
      <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
      <button class="ghost" type="submit">退出</button>
    </form>
  </p>

  <h2>上传插件</h2>
  <form class="card" method="post" action="index.php?a=upload" enctype="multipart/form-data">
    <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
    <label for="f">插件文件（.js，最大 <?= e((string) round(min((int) $config['max_bytes'], STORE_HARD_MAX_BYTES) / 1024)) ?> KB）</label>
    <input id="f" type="file" name="plugin" accept=".js,text/javascript">
    <div class="row">
      <div>
        <label for="n">显示名</label>
        <input id="n" type="text" name="name" maxlength="64" placeholder="例如 网易云音乐">
      </div>
      <div>
        <label for="v">版本</label>
        <input id="v" type="text" name="version" maxlength="16" placeholder="0.1.0">
      </div>
      <div>
        <label for="a">作者</label>
        <input id="a" type="text" name="author" maxlength="32" placeholder="留空用登录名">
      </div>
    </div>
    <label for="d">说明</label>
    <input id="d" type="text" name="description" maxlength="160" placeholder="一句话介绍">
    <label for="c">或者直接粘贴源码</label>
    <textarea id="c" name="code" spellcheck="false" placeholder="module.exports = { platform: 'xxx', ... }"></textarea>
    <button type="submit">上传并更新清单</button>
  </form>

  <h2>已在架上的插件（<?= e((string) count($plugins)) ?>）</h2>
  <div class="card">
    <?php if (count($plugins) === 0) : ?>
      <p class="hint" style="margin:0">还没有插件。</p>
    <?php else : ?>
      <ul class="list">
      <?php foreach ($plugins as $row) : ?>
        <li>
          <div>
            <div class="name"><?= e($row['name']) ?><?= $row['version'] !== '' ? ' <span class="meta">v' . e($row['version']) . '</span>' : '' ?></div>
            <div class="meta">
              <?= e($row['author']) ?> · <?= e((string) round(((int) $row['size']) / 1024, 1)) ?> KB ·
              <?= e($row['created_at']) ?>
            </div>
            <?php if ($row['description'] !== '') : ?>
              <div class="meta"><?= e($row['description']) ?></div>
            <?php endif; ?>
            <div class="meta"><code><?= e($row['sha256']) ?></code></div>
          </div>
          <form method="post" action="index.php?a=delete"
                onsubmit="return confirm('确定删除「<?= e($row['name']) ?>」？');">
            <input type="hidden" name="csrf" value="<?= e($csrf) ?>">
            <input type="hidden" name="file" value="<?= e($row['file_name']) ?>">
            <button class="danger" type="submit">删除</button>
          </form>
        </li>
      <?php endforeach; ?>
      </ul>
    <?php endif; ?>
  </div>
<?php endif; ?>
</main>
</body>
</html>
