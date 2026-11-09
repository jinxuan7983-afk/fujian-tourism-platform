-- M4 景点讲解音频：文件本体在file_asset（purpose=AUDIO），本表维护讲解标题、文字稿、时长、排序与启用状态。
CREATE TABLE scenic_audio (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 scenic_id BIGINT UNSIGNED NOT NULL,
 asset_id BIGINT UNSIGNED NOT NULL,
 title VARCHAR(100) NOT NULL,
 transcript MEDIUMTEXT NOT NULL,
 duration_seconds INT UNSIGNED NOT NULL,
 sort_order INT NOT NULL DEFAULT 0,
 status VARCHAR(16) NOT NULL DEFAULT 'ENABLED',
 created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
 CONSTRAINT fk_audio_spot FOREIGN KEY(scenic_id) REFERENCES scenic_spot(id),
 CONSTRAINT fk_audio_asset FOREIGN KEY(asset_id) REFERENCES file_asset(id),
 CONSTRAINT ck_audio_status CHECK (status IN ('ENABLED','DISABLED')),
 CONSTRAINT ck_audio_duration CHECK (duration_seconds > 0 AND duration_seconds <= 1800),
 INDEX ix_audio_spot(scenic_id,status,sort_order,id),
 INDEX ix_audio_asset(asset_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
