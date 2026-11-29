# PenMusic 音源商店服务端（PHP + MySQL）

PenMusic 设置页里的「MusicFree → 音源商店」读的就是这里生成的 `manifest.json`。
词典笔只需要两个地址：

| 地址 | 作用 |
| --- | --- |
| `https://你的域名/manifest.json` | 插件清单（谁在架上、下载地址、校验和） |
| `https://你的域名/plugins/<16位十六进制>.js` | 插件源码本身（纯静态文件） |

商店**不托管第三方代码**，也不做转发：上传的人自己就是发布者，装不装由用户点。

---

## 1. 目录结构

```
php/
├── public/                 ← Web 根目录指到这里
│   ├── index.php           登录 / 注册 / 上传 / 列表 / 删除（唯一入口）
│   ├── manifest.json       自动生成，别手改
│   ├── .htaccess           Apache 的兜底规则（Nginx 见 §6）
│   └── plugins/
│       ├── .htaccess       禁止执行任何脚本，只当静态文件发
│       └── <16位hex>.js     自动生成
├── private/                ← Web 根目录之外，浏览器访问不到
│   ├── config.php          你的配置（从 config.example.php 复制，含数据库口令）
│   ├── config.example.php  样例
│   ├── lib.php             公共函数
│   └── bin/adduser.php     命令行建账号（关掉网页注册时的唯一途径）
└── schema.sql              MySQL 建表脚本
```

`private/` 必须在 webroot 之外 —— 这是本项目的安全前提，不是建议。

---

## 2. 部署

要求：PHP **8.0+**（只用 `pdo_mysql`、`json`、`mbstring`，都是发行版自带），MySQL **5.7+ / 8.0**。

```bash
# 1) 放文件（路径随意，下面以 /srv/penmusic-store 为例）
git clone <本仓库> /srv/penmusic-store        # 或者只拷 server/plugin-store/php 这一层
cd /srv/penmusic-store/server/plugin-store/php

# 2) 建库建表
mysql -uroot -p -e "CREATE DATABASE penmusic_store DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci;"
mysql -uroot -p -e "CREATE USER 'penmusic'@'localhost' IDENTIFIED BY '换成强口令';"
mysql -uroot -p -e "GRANT ALL ON penmusic_store.* TO 'penmusic'@'localhost';"
mysql -u penmusic -p penmusic_store < schema.sql

# 3) 写配置
cp private/config.example.php private/config.php
vi private/config.php      # 填 dsn / db_user / db_pass / base_url

# 4) 网页注册默认是开着的：打开站点首页就能注册并自动登录。
#    想只留命令行账号，把 config.php 里的 allow_register 改成 false，然后用：
php private/bin/adduser.php 你的用户名
#   重设密码：php private/bin/adduser.php 你的用户名 --reset

# 5) 权限：Web 用户要能写 plugins/ 和 public/manifest.json
chown -R www-data:www-data public/plugins
chmod 755 public/plugins
touch public/manifest.json && chown www-data:www-data public/manifest.json
chmod 640 private/config.php
```

`base_url` 要写成**用户实际访问的地址**（带 `https://`、不带末尾斜杠），清单里的 `url` 字段由它拼出来。

---

## 3. Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name musicfree.example.com;
    root /srv/penmusic-store/server/plugin-store/php/public;

    # 插件与清单：纯静态
    location / {
        try_files $uri $uri/ =404;
    }

    location /plugins/ {
        types { application/javascript js; }
        add_header Cache-Control "public, max-age=3600";
    }

    location = /manifest.json {
        types { application/json json; }
        add_header Cache-Control "public, max-age=60";
    }

    # 私有目录根本不在 webroot 里，这里再兜一层
    location ~ ^/(private|schema\.sql) { deny all; }

    client_max_body_size 2m;      # 与 config.php 的 max_bytes 对齐
    add_header X-Content-Type-Options nosniff;
    add_header Referrer-Policy no-referrer;

    location ~ \.php$ {
        include fastcgi_params;
        fastcgi_pass unix:/run/php/php8.2-fpm.sock;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
    }
}
```

Apache 用 `public/.htaccess` 已经够了（`AllowOverride All`）。

> `plugins/` 只发 `.js`：Nginx 下没有 `php_flag` 可关，但因为没有 `\.php$` 的解析规则，
> 目录里就算混进 `.php` 也只会被当静态文件下载。两边的 `.htaccess` 是给 Apache 的额外保险。

---

## 4. 用法

打开 `https://你的域名/index.php`：

1. 打开首页，在「注册」那张卡里填用户名与两遍密码（注册完自动登录），
   或者用已有的账号登录（连续失败 8 次会被拖慢，会话内注册超过 10 次也会被拦）；
2. 选一个 `.js` 文件上传，或直接把源码粘进文本框；
3. 填「显示名 / 版本 / 作者 / 说明」，点「上传并更新清单」；
4. 词典笔那边：设置 → MusicFree → 音源商店，地址填 `https://你的域名`，点「刷新清单」。

删除同理，删完清单会立刻重写。

---

## 5. 安全上做了什么

| 项 | 做法 |
| --- | --- |
| 谁能上传 | 只有登录用户；可以网页注册（`allow_register` 可关），也可以命令行建号 |
| 口令 | `password_hash()` 存储、`password_verify()` 校验，登录成功 `session_regenerate_id(true)` |
| 会话 | Cookie `HttpOnly` + `SameSite=Lax`，HTTPS 下加 `Secure` |
| CSRF | 每个 POST 都带 token，`hash_equals` 比较 |
| 文件名 | 完全由服务端 `bin2hex(random_bytes(8))` 生成，HTTP 参数不进路径 |
| 删除 | 先按 `/^[a-f0-9]{16}\.js$/` 校验，再拼绝对路径 |
| 上传内容 | 必须是 UTF-8、无 NUL、不含 `<?php`、像 JS；单文件默认 ≤ 1 MB（硬顶 4 MB） |
| 清单写入 | 先写 `.tmp` 再 `rename` —— 原子替换，读端不会读到半个 JSON |
| 私有文件 | `private/` 在 webroot 之外；webroot 里放 `.htaccess` 关掉目录列表 |
| 响应头 | 页面带 `CSP default-src 'none'`、`nosniff`、`X-Frame-Options: DENY`、`no-referrer` |

**没做**（有意留给部署层）：反向代理限流 / WAF、上传病毒的扫描、插件内容审查。

### 开放注册要注意什么

网页注册默认开着（`allow_register => true`），代价是任何人都能建账号并上传插件。
按风险从低到高，至少选一条：

1. **关掉注册**（`allow_register => false`），继续用 `bin/adduser.php` 发号；
2. **在反向代理层限流**（Nginx `limit_req` 按 IP 限 `/index.php` 的 POST）；
3. **加一个邀请码**：在 `store_create_user()` 调用前比对 `$_POST['invite']` 与配置里的值。

程序自带的三道闸：会话内注册失败 10 次即拦、每次失败 `usleep(300000)`、
用户名唯一约束（重名直接换回错误提示，不暴露数据库细节）。
但这三条都挡不住换 IP 的脚本，真正的防线在部署层。
插件是会在用户设备上执行的代码，发布前自己看一眼源码更靠谱。

---

## 6. 本地自检（不需要 MySQL）

仓库里带了一套跑法：用静态 PHP 8.3 + SQLite 在 `/tmp` 里起一份副本，
覆盖 `php -l`、函数级用例（校验/清单/删除）和真 HTTP 流程（登录/上传/清单/下载/删除）。

```bash
# WSL 里（PHP 二进制在 .tools_tmp/php，首次用 curl 从 static-php.dev 下载）
bash .tools_tmp/php-tests/run.sh
# 或者从 Windows 侧：
node .tools_tmp/test-plugin-php.js
```

生产用 MySQL、测试用 SQLite，两者都跑得通的原因是：程序里只用 PDO 的通用 SQL
（预处理 + 简单 SELECT/INSERT/DELETE），没有方言相关的写法。
