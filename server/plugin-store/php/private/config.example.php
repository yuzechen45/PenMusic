<?php
/**
 * PenMusic 音源商店 —— 配置样例。
 *
 * 复制成同目录的 `config.php` 再改。`config.php` 里是数据库口令，
 * 别提交、别放进公开可读的目录（见 README 的部署说明）。
 */

return array(
    /* 商店对外地址（不带末尾斜杠）。清单里的 url 字段由它拼出来。 */
    'base_url' => 'https://musicfree.furina1314.top',

    /* 页面标题 */
    'site_name' => 'PenMusic 音源商店',

    /* MySQL 连接。数据库建议单独建一个，只给这个站点用。 */
    'dsn'      => 'mysql:host=127.0.0.1;dbname=penmusic_store;charset=utf8mb4',
    'db_user'  => 'penmusic',
    'db_pass'  => 'change-me',

    /* 单个插件源码上限（字节）。词典笔那边下载超时是 12 秒，别放太大。 */
    'max_bytes' => 1048576,

    /* 网页自助注册：true = 任何人都能在首页注册并自动登录；
     * false = 只留站长用 bin/adduser.php 建的账号。
     * 开放的站点建议配一个验证码或反向代理层的限流（见 README）。 */
    'allow_register' => true,

    /* 插件文件目录与清单文件（默认就在本目录下） */
    'plugin_dir' => dirname(__DIR__) . '/public/plugins',
    'manifest'   => dirname(__DIR__) . '/public/manifest.json',
);
