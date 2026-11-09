CREATE TABLE article (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 title VARCHAR(100) NOT NULL, category VARCHAR(32) NOT NULL, summary VARCHAR(300) NOT NULL,
 cover_asset_id BIGINT UNSIGNED NOT NULL, content MEDIUMTEXT NOT NULL, body_asset_ids JSON NOT NULL,
 author_admin_id BIGINT UNSIGNED NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'DRAFT', published_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(cover_asset_id) REFERENCES file_asset(id), FOREIGN KEY(author_admin_id) REFERENCES admin_user(id),
 CONSTRAINT ck_article_category CHECK(category IN ('NEWS','GUIDE')),
 CONSTRAINT ck_article_status CHECK(status IN ('DRAFT','PUBLISHED','HIDDEN')),
 INDEX ix_article_public(status,category,published_at,id), INDEX ix_article_updated(updated_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE activity (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 title VARCHAR(100) NOT NULL, scenic_id BIGINT UNSIGNED NULL, city VARCHAR(32) NOT NULL, location VARCHAR(255) NOT NULL,
 start_at DATETIME NOT NULL, end_at DATETIME NOT NULL, cover_asset_id BIGINT UNSIGNED NOT NULL,
 content MEDIUMTEXT NOT NULL, body_asset_ids JSON NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'DRAFT', published_at DATETIME NULL,
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id), FOREIGN KEY(cover_asset_id) REFERENCES file_asset(id),
 CONSTRAINT ck_activity_dates CHECK(end_at>start_at),
 CONSTRAINT ck_activity_status CHECK(status IN ('DRAFT','PUBLISHED','HIDDEN')),
 INDEX ix_activity_public(status,start_at,end_at,id), INDEX ix_activity_city(status,city,start_at,id), INDEX ix_activity_updated(updated_at,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
