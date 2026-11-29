<?php
/**
 * 创建 / 重设商店账号（命令行用）。
 *
 *   php bin/adduser.php <用户名> [密码]
 *   php bin/adduser.php <用户名> --reset        # 交互式输入新密码并覆盖
 *
 * 密码不给的话会提示输入（不回显）。账号是「谁能上传」的唯一凭据，
 * 所以只做命令行创建，不在网页上开放注册。
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__) . '/lib.php';

$args = array_slice($argv, 1);
$name = trim((string) array_shift($args));
if ($name === '' || !preg_match('/^[A-Za-z0-9_.-]{3,32}$/', $name)) {
    fwrite(STDERR, "用法：php bin/adduser.php <用户名> [密码]\n用户名只能字母数字下划线点横线，3~32 位。\n");
    exit(1);
}

$reset = in_array('--reset', $args, true);
$pass = '';
foreach ($args as $arg) {
    if ($arg !== '' && $arg[0] !== '-') {
        $pass = $arg;
        break;
    }
}

if ($pass === '') {
    fwrite(STDOUT, '密码（不回显）：');
    if (function_exists('shell_exec')) {
        shell_exec('stty -echo');
    }
    $pass = trim((string) fgets(STDIN));
    if (function_exists('shell_exec')) {
        shell_exec('stty echo');
    }
    fwrite(STDOUT, "\n");
}

if (strlen($pass) < 8) {
    fwrite(STDERR, "密码至少 8 位。\n");
    exit(1);
}

$hash = password_hash($pass, PASSWORD_DEFAULT);
$pdo = store_db();

$find = $pdo->prepare('SELECT id FROM store_users WHERE username = ? LIMIT 1');
$find->execute(array($name));
$row = $find->fetch();

if ($row) {
    if (!$reset) {
        fwrite(STDERR, "用户 $name 已存在。要重设密码请加 --reset。\n");
        exit(1);
    }
    $update = $pdo->prepare('UPDATE store_users SET pass_hash = ? WHERE id = ?');
    $update->execute(array($hash, (int) $row['id']));
    fwrite(STDOUT, "已重设 $name 的密码。\n");
    exit(0);
}

$insert = $pdo->prepare('INSERT INTO store_users (username, pass_hash) VALUES (?, ?)');
$insert->execute(array($name, $hash));
fwrite(STDOUT, "已创建账号 {$name}。\n");
