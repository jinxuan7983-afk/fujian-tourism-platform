CREATE TABLE admin_user (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, username VARCHAR(32) NOT NULL UNIQUE,
 password_hash VARCHAR(100) NOT NULL, display_name VARCHAR(32) NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'ENABLED', failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
 locked_until DATETIME NULL, last_login_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT ck_admin_status CHECK (status IN ('ENABLED','DISABLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE app_user (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, openid VARCHAR(64) NOT NULL UNIQUE,
 nickname VARCHAR(32) NOT NULL DEFAULT '游客', avatar_asset_id BIGINT UNSIGNED NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'ENABLED', last_login_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE auth_session (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, token_hash CHAR(64) NOT NULL UNIQUE,
 subject_type VARCHAR(16) NOT NULL, user_id BIGINT UNSIGNED NULL, admin_id BIGINT UNSIGNED NULL,
 expires_at DATETIME NOT NULL, revoked_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY (user_id) REFERENCES app_user(id), FOREIGN KEY (admin_id) REFERENCES admin_user(id),
 CONSTRAINT ck_session_subject CHECK ((subject_type='ADMIN' AND admin_id IS NOT NULL AND user_id IS NULL) OR (subject_type='USER' AND user_id IS NOT NULL AND admin_id IS NULL)),
 INDEX ix_session_expiry(expires_at), INDEX ix_session_admin(admin_id,revoked_at), INDEX ix_session_user(user_id,revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE file_asset (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, owner_type VARCHAR(16) NOT NULL,
 owner_user_id BIGINT UNSIGNED NULL, owner_admin_id BIGINT UNSIGNED NULL,
 purpose VARCHAR(32) NOT NULL, storage_key VARCHAR(255) NOT NULL UNIQUE,
 original_name VARCHAR(255) NOT NULL, mime_type VARCHAR(64) NOT NULL, size_bytes BIGINT UNSIGNED NOT NULL,
 sha256 CHAR(64) NOT NULL, width INT UNSIGNED NULL, height INT UNSIGNED NULL, duration_seconds INT UNSIGNED NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'TEMP', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(owner_user_id) REFERENCES app_user(id), FOREIGN KEY(owner_admin_id) REFERENCES admin_user(id),
 CONSTRAINT ck_asset_owner CHECK ((owner_type='ADMIN' AND owner_admin_id IS NOT NULL AND owner_user_id IS NULL) OR (owner_type='USER' AND owner_user_id IS NOT NULL AND owner_admin_id IS NULL)),
 INDEX ix_asset_status(status,created_at), INDEX ix_asset_admin(owner_admin_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
ALTER TABLE app_user ADD CONSTRAINT fk_user_avatar FOREIGN KEY(avatar_asset_id) REFERENCES file_asset(id);
CREATE TABLE scenic_category (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(32) NOT NULL UNIQUE, sort_order INT NOT NULL DEFAULT 0,
 status VARCHAR(16) NOT NULL DEFAULT 'ENABLED', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT ck_category_status CHECK (status IN ('ENABLED','DISABLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE resource_tag (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(32) NOT NULL UNIQUE, status VARCHAR(16) NOT NULL DEFAULT 'ENABLED',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT ck_tag_status CHECK (status IN ('ENABLED','DISABLED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE scenic_spot (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, category_id BIGINT UNSIGNED NOT NULL, name VARCHAR(100) NOT NULL,
 city VARCHAR(32) NOT NULL, address VARCHAR(255) NOT NULL, latitude DECIMAL(9,6) NOT NULL, longitude DECIMAL(10,6) NOT NULL,
 summary VARCHAR(500) NOT NULL, description MEDIUMTEXT NOT NULL, open_hours VARCHAR(255) NOT NULL, food_intro TEXT NULL,
 cover_asset_id BIGINT UNSIGNED NOT NULL, gallery_asset_ids JSON NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(category_id) REFERENCES scenic_category(id), FOREIGN KEY(cover_asset_id) REFERENCES file_asset(id),
 CONSTRAINT ck_spot_status CHECK (status IN ('DRAFT','PUBLISHED','HIDDEN')),
 CONSTRAINT ck_spot_lat CHECK (latitude BETWEEN -90 AND 90), CONSTRAINT ck_spot_lng CHECK (longitude BETWEEN -180 AND 180),
 INDEX ix_spot_search(status,city,category_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE scenic_tag (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, scenic_id BIGINT UNSIGNED NOT NULL, tag_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 UNIQUE KEY uk_spot_tag(scenic_id,tag_id), FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id), FOREIGN KEY(tag_id) REFERENCES resource_tag(id),
 INDEX ix_tag_scenic(tag_id,scenic_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE user_behavior (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, event_id CHAR(36) NOT NULL UNIQUE, user_id BIGINT UNSIGNED NULL,
 visitor_key CHAR(36) NULL, target_type VARCHAR(16) NOT NULL, target_id BIGINT UNSIGNED NOT NULL,
 event_type VARCHAR(16) NOT NULL DEFAULT 'VIEW', dedupe_key CHAR(64) NULL UNIQUE, created_at DATETIME NOT NULL,
 FOREIGN KEY(user_id) REFERENCES app_user(id),
 CONSTRAINT ck_behavior_subject CHECK ((user_id IS NULL AND visitor_key IS NOT NULL) OR (user_id IS NOT NULL AND visitor_key IS NULL)),
 INDEX ix_behavior_target(target_type,target_id,created_at), INDEX ix_behavior_user(user_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE operation_log (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, admin_id BIGINT UNSIGNED NOT NULL, action VARCHAR(64) NOT NULL,
 target_type VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL, before_summary JSON NULL, after_summary JSON NULL,
 reason VARCHAR(255) NULL, request_id VARCHAR(64) NOT NULL, created_at DATETIME NOT NULL,
 INDEX ix_log_admin(admin_id,created_at), INDEX ix_log_target(target_type,target_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
