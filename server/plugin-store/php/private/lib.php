<?php
/**
 * PenMusic 音源商店 —— 公共函数（配置、数据库、会话、清单生成）。
 *
 * 设计约束：
 *   1. 只用 PHP 自带扩展（pdo_mysql / json / mbstring 可选），不依赖 composer；
 *   2. 任何写文件的名字都由服务端生成，HTTP 参数永远不进文件路径；
 *   3. 清单是先写临时文件再 rename，读的一端不会读到半个 JSON。
 */

declare(strict_types=1);

/** 单个插件的体积上限（同时受 config 的 max_bytes 约束） */
const STORE_HARD_MAX_BYTES = 4194304;

/** 插件文件名的形状：16 位十六进制 + .js */
const STORE_FILE_RE = '/^[a-f0-9]{16}\.js$/';

/** 读配置（config.php 缺失时直接报错退出，别静默跑起来） */
function store_config(): array
{
    static $config = null;
    if ($config !== null) {
        return $config;
    }

    /* 测试时可以用环境变量指一份别的配置，生产环境不要设它 */
    $override = (string) getenv('PENMUSIC_STORE_CONFIG');
    $path = $override !== '' ? $override : __DIR__ . '/config.php';
    if (!is_file($path)) {
        http_response_code(500);
        header('Content-Type: text/plain; charset=utf-8');
        echo "缺少 config.php：请把 config.example.php 复制成 config.php 并填好数据库口令。\n";
        exit;
    }

    $config = require $path;
    if (!is_array($config)) {
        http_response_code(500);
        exit("config.php 必须 return 一个数组。\n");
    }
    $config += array(
        'site_name'  => 'PenMusic 音源商店',
        'base_url'   => '',
        'max_bytes'  => 1048576,
        'plugin_dir' => dirname(__DIR__) . '/public/plugins',
        'manifest'   => dirname(__DIR__) . '/public/manifest.json',
        /* 网页自助注册。关掉之后只有站长能用 bin/adduser.php 建账号 */
        'allow_register' => true,
    );
    return $config;
}

/** PDO 单例（失败时给一条能看懂的话，别把栈打给浏览器） */
function store_db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $config = store_config();
    try {
        $pdo = new PDO(
            (string) $config['dsn'],
            (string) $config['db_user'],
            (string) $config['db_pass'],
            array(
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
            )
        );
    } catch (Throwable $err) {
        error_log('[plugin-store] db: ' . $err->getMessage());
        http_response_code(500);
        header('Content-Type: text/plain; charset=utf-8');
        echo "数据库连不上，检查 config.php 里的 dsn / db_user / db_pass。\n";
        exit;
    }
    return $pdo;
}

/** HTML 转义 */
function e($value): string
{
    return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

/** 跳转（相对地址，避免被 Host 头带偏） */
function store_redirect(string $path): void
{
    header('Location: ' . $path, true, 303);
    exit;
}

/** 开会话（Cookie 只给同站、不给 JS、https 下加 Secure） */
function store_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    session_set_cookie_params(array(
        'lifetime' => 0,
        'path'     => '/',
        'httponly' => true,
        'secure'   => $https,
        'samesite' => 'Lax',
    ));
    session_name('penmusic_store');
    session_start();
}

/** 当前登录用户（不存在返回 null） */
function store_user(): ?array
{
    store_session();
    $id = (int) ($_SESSION['uid'] ?? 0);
    if ($id <= 0) {
        return null;
    }
    $row = store_db()->prepare('SELECT id, username FROM store_users WHERE id = ? LIMIT 1');
    $row->execute(array($id));
    $user = $row->fetch();
    return $user ?: null;
}

/** 必须登录，否则回登录页 */
function store_require_user(): array
{
    $user = store_user();
    if ($user === null) {
        store_redirect('index.php');
    }
    return $user;
}

/** CSRF token（每个会话一个） */
function store_csrf(): string
{
    store_session();
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(20));
    }
    return (string) $_SESSION['csrf'];
}

/** 校验 CSRF（不一致就 400，不玩「静默忽略」） */
function store_csrf_check(): void
{
    store_session();
    $sent = (string) ($_POST['csrf'] ?? '');
    $want = (string) ($_SESSION['csrf'] ?? '');
    if ($want === '' || !hash_equals($want, $sent)) {
        http_response_code(400);
        header('Content-Type: text/plain; charset=utf-8');
        echo "页面过期了，刷新一下再提交。\n";
        exit;
    }
}

/** 只留一层换行、去掉控制字符，并按字数截断 */
function store_clean($value, int $limit): string
{
    $text = (string) $value;
    $text = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]+/u', '', $text) ?? '';
    $text = preg_replace('/[\r\n\t]+/u', ' ', $text) ?? '';
    $text = trim(preg_replace('/ {2,}/u', ' ', $text) ?? '');
    if (function_exists('mb_substr')) {
        return mb_substr($text, 0, $limit, 'UTF-8');
    }
    return substr($text, 0, $limit);
}

/** 插件目录（不存在就建，权限 0755） */
function store_plugin_dir(): string
{
    $dir = (string) store_config()['plugin_dir'];
    if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
        http_response_code(500);
        exit("插件目录建不出来：$dir\n");
    }
    return rtrim($dir, '/');
}

/** 清单里的绝对下载地址（base_url 没配就退成相对地址） */
function store_plugin_url(string $file): string
{
    $base = rtrim((string) store_config()['base_url'], '/');
    if ($base === '') {
        return 'plugins/' . $file;
    }
    return $base . '/plugins/' . $file;
}

/** 数据库里的插件列表（新的在前） */
function store_plugins(): array
{
    $rows = store_db()
        ->query('SELECT file_name, name, version, author, description, size, sha256, uploader, created_at FROM store_plugins ORDER BY id DESC')
        ->fetchAll();
    return is_array($rows) ? $rows : array();
}

/**
 * 重新生成 manifest.json。
 *
 * 写成 `<清单>.tmp` 再 rename —— 同一文件系统内 rename 是原子的，
 * 词典笔那边拉清单时不会读到写了一半的内容。
 */
function store_write_manifest(): void
{
    $config = store_config();
    $plugins = array();
    foreach (store_plugins() as $row) {
        $file = (string) $row['file_name'];
        if (!preg_match(STORE_FILE_RE, $file)) {
            continue;
        }
        $plugins[] = array(
            'name'        => (string) $row['name'],
            'file'        => $file,
            'url'         => store_plugin_url($file),
            'version'     => (string) $row['version'],
            'author'      => (string) $row['author'],
            'description' => (string) $row['description'],
            'size'        => (int) $row['size'],
            'sha256'      => (string) $row['sha256'],
        );
    }

    $payload = array(
        'name'      => (string) $config['site_name'],
        'generated' => gmdate('c'),
        'plugins'   => $plugins,
    );
    $json = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($json === false) {
        throw new RuntimeException('清单编不出来：' . json_last_error_msg());
    }

    $target = (string) $config['manifest'];
    $temp = $target . '.tmp';
    if (file_put_contents($temp, $json . "\n", LOCK_EX) === false) {
        throw new RuntimeException('清单写不进去：' . $temp);
    }
    @chmod($temp, 0644);
    if (!rename($temp, $target)) {
        @unlink($temp);
        throw new RuntimeException('清单改名失败：' . $target);
    }
}

/**
 * 校验上传的插件源码，返回错误文案（空串 = 通过）。
 *
 * 只做「能不能安全地当静态 .js 发出去」这一件事：
 * 必须是合法 UTF-8、不能有 NUL、不能是 PHP、得有 JS 该有的字符。
 */
function store_check_source(string $code): string
{
    if ($code === '') {
        return '文件是空的';
    }
    if (strlen($code) > STORE_HARD_MAX_BYTES) {
        return '文件太大';
    }
    if (strpos($code, "\0") !== false) {
        return '不是文本文件（含 NUL 字节）';
    }
    $isUtf8 = function_exists('mb_check_encoding')
        ? mb_check_encoding($code, 'UTF-8')
        : (bool) preg_match('//u', $code);
    if (!$isUtf8) {
        return '不是 UTF-8 文本';
    }
    if (stripos($code, '<?php') !== false || stripos($code, '<?=') !== false) {
        return '里面出现了 PHP 标签';
    }
    if (!preg_match('/[=;(){}\[\]]/', $code)) {
        return '看着不像 JavaScript（没有标识符）';
    }
    return '';
}

/** 记一条一次性提示（下个页面显示完就没了 —— 防止刷新重放） */
function store_flash(string $text): void
{
    store_session();
    $_SESSION['flash'] = $text;
}

/** 取出提示并清掉 */
function store_flash_take(): string
{
    store_session();
    $text = (string) ($_SESSION['flash'] ?? '');
    unset($_SESSION['flash']);
    return $text;
}

/** 登录失败次数（会话级；真正的限流交给前面的反向代理） */
function store_login_failures(): int
{
    store_session();
    return (int) ($_SESSION['login_fail'] ?? 0);
}

function store_login_failed(): void
{
    store_session();
    $_SESSION['login_fail'] = store_login_failures() + 1;
    usleep(300000);
}

function store_login_ok(int $uid, string $name): void
{
    store_session();
    session_regenerate_id(true);
    $_SESSION['uid'] = $uid;
    $_SESSION['name'] = $name;
    $_SESSION['login_fail'] = 0;
    $_SESSION['csrf'] = bin2hex(random_bytes(20));
}

function store_logout(): void
{
    store_session();
    $_SESSION = array();
    session_destroy();
}

/* ---------------------------------------------------------------- 注册 */

/**
 * 用户名是否合法。
 *
 * 宽松但能挡住「看不见的名字」：3–32 个字符，只允许字母/数字/下划线/点/连字符。
 * 用 `\p{L}\p{N}` 而不是 `a-zA-Z0-9`，中文名也能注册（这不是问题，
 * 名字只是登录凭据的一部分，落库用的仍然是预处理参数）。
 * 空格与斜杠天然被排除 —— 它们是小写化/路径/日志里最容易出岔子的字符。
 */
function store_user_name_ok(string $name): bool
{
    return preg_match('/^[\p{L}\p{N}_.-]{3,32}$/u', $name) === 1;
}

/** 注册尝试次数（会话级，跟登录失败分开计） */
function store_register_failures(): int
{
    store_session();
    return (int) ($_SESSION['reg_fail'] ?? 0);
}

function store_register_failed(): void
{
    store_session();
    $_SESSION['reg_fail'] = store_register_failures() + 1;
    /* 与登录失败同样睡一下：挡住「脚本狂刷注册」这类最基本的暴力 */
    usleep(300000);
}

/**
 * 建一个账号。**只接受已校验过形状的输入**，其余在这一层再兜一次。
 *
 * @return array{ok:bool,error:string,id:int,name:string}
 */
function store_create_user(string $name, string $pass, string $confirm): array
{
    $fail = function (string $why): array {
        return array('ok' => false, 'error' => $why, 'id' => 0, 'name' => '');
    };

    $name = trim($name);
    if (!store_user_name_ok($name)) {
        return $fail('用户名要是 3–32 个字符，只能用字母、数字、下划线、点或连字符');
    }
    if (strlen($pass) < 8) {
        return $fail('密码至少 8 位');
    }
    /* 128 位是 bcrypt 的实现上限之后会截断，不如在这里直接拒掉，
     * 免得用户以为自己的长密码被完整保存了 */
    if (strlen($pass) > 128) {
        return $fail('密码太长了（最多 128 位）');
    }
    if ($pass !== $confirm) {
        return $fail('两次输入的密码不一样');
    }

    $hash = password_hash($pass, PASSWORD_DEFAULT);
    try {
        $stmt = store_db()->prepare(
            'INSERT INTO store_users (username, pass_hash, created_at) VALUES (?, ?, ?)'
        );
        $stmt->execute(array($name, $hash, time()));
    } catch (PDOException $err) {
        /* 23000 = 违反唯一约束；别的错误也按「没建成」处理，但不把 SQL 细节吐给用户 */
        if ((string) $err->getCode() === '23000') {
            return $fail('这个名字已经被用了，换一个吧');
        }
        return $fail('建账号失败，请稍后再试');
    }

    return array('ok' => true, 'error' => '', 'id' => (int) store_db()->lastInsertId(), 'name' => $name);
}
