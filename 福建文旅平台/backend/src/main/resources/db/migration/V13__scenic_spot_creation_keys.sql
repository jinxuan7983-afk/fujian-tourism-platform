-- Existing drafts and clients without a request key keep their existing behavior.
ALTER TABLE scenic_spot
 ADD COLUMN creation_admin_id BIGINT UNSIGNED NULL,
 ADD COLUMN creation_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD COLUMN creation_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
 ADD UNIQUE KEY uk_spot_creation (creation_admin_id, creation_key);
