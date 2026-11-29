-- PenMusic 音源商店 —— MySQL 建表脚本
-- 用法：mysql -u penmusic -p penmusic_store < schema.sql

CREATE TABLE IF NOT EXISTS store_users (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username    VARCHAR(32)  NOT NULL,
  pass_hash   VARCHAR(255) NOT NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS store_plugins (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  file_name   CHAR(19)     NOT NULL,          -- 16 位十六进制 + .js
  name        VARCHAR(64)  NOT NULL,
  version     VARCHAR(16)  NOT NULL DEFAULT '',
  author      VARCHAR(32)  NOT NULL DEFAULT '',
  description VARCHAR(160) NOT NULL DEFAULT '',
  size        INT UNSIGNED NOT NULL DEFAULT 0,
  sha256      CHAR(64)     NOT NULL DEFAULT '',
  uploader    VARCHAR(32)  NOT NULL DEFAULT '',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_file (file_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
