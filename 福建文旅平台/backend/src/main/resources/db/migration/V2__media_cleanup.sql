ALTER TABLE file_asset ADD COLUMN purged_at DATETIME NULL;
CREATE INDEX ix_asset_cleanup ON file_asset(owner_type,purpose,status,created_at,id);
