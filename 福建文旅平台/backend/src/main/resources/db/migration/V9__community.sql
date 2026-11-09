-- M5 社区与收藏：游记、游记图片、点赞、评论、景点收藏。
-- 设计依据：开发文档/04_数据库设计说明书.md 第8、9节。
CREATE TABLE travel_note (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL,
 scenic_id BIGINT UNSIGNED NULL,
 title VARCHAR(60) NOT NULL,
 content MEDIUMTEXT NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
 submitted_at DATETIME NULL,
 published_at DATETIME NULL,
 review_admin_id BIGINT UNSIGNED NULL,
 review_reason VARCHAR(255) NULL,
 reviewed_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_note_user FOREIGN KEY(user_id) REFERENCES app_user(id),
 CONSTRAINT fk_note_spot FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id),
 CONSTRAINT fk_note_admin FOREIGN KEY(review_admin_id) REFERENCES admin_user(id),
 CONSTRAINT ck_note_status CHECK (status IN ('DRAFT','PENDING','PUBLISHED','REJECTED','HIDDEN','DELETED')),
 INDEX ix_note_public(status,published_at,id),
 INDEX ix_note_user(user_id,updated_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE note_image (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 note_id BIGINT UNSIGNED NOT NULL,
 asset_id BIGINT UNSIGNED NOT NULL,
 sort_order INT UNSIGNED NOT NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_note_image_note FOREIGN KEY(note_id) REFERENCES travel_note(id),
 CONSTRAINT fk_note_image_asset FOREIGN KEY(asset_id) REFERENCES file_asset(id),
 CONSTRAINT ck_note_image_order CHECK (sort_order <= 8),
 UNIQUE KEY uk_note_asset(note_id,asset_id),
 UNIQUE KEY uk_note_sort(note_id,sort_order),
 INDEX ix_note_image_asset(asset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE note_like (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL,
 note_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_note_like_user FOREIGN KEY(user_id) REFERENCES app_user(id),
 CONSTRAINT fk_note_like_note FOREIGN KEY(note_id) REFERENCES travel_note(id),
 UNIQUE KEY uk_note_like(user_id,note_id),
 INDEX ix_note_like_note(note_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE note_comment (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 note_id BIGINT UNSIGNED NOT NULL,
 user_id BIGINT UNSIGNED NOT NULL,
 content VARCHAR(500) NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
 review_admin_id BIGINT UNSIGNED NULL,
 review_reason VARCHAR(255) NULL,
 reviewed_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_comment_note FOREIGN KEY(note_id) REFERENCES travel_note(id),
 CONSTRAINT fk_comment_user FOREIGN KEY(user_id) REFERENCES app_user(id),
 CONSTRAINT fk_comment_admin FOREIGN KEY(review_admin_id) REFERENCES admin_user(id),
 CONSTRAINT ck_comment_status CHECK (status IN ('PENDING','PUBLISHED','REJECTED','HIDDEN','DELETED')),
 INDEX ix_comment_note(note_id,status,created_at,id),
 INDEX ix_comment_status(status,created_at,id),
 INDEX ix_comment_user(user_id,created_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE scenic_favorite (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL,
 scenic_id BIGINT UNSIGNED NOT NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_favorite_user FOREIGN KEY(user_id) REFERENCES app_user(id),
 CONSTRAINT fk_favorite_spot FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id),
 UNIQUE KEY uk_favorite(user_id,scenic_id),
 INDEX ix_favorite_user(user_id,created_at,id),
 INDEX ix_favorite_spot(scenic_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
