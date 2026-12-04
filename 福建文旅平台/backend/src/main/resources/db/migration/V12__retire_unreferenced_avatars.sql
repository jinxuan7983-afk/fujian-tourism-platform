-- Previously replaced avatars remained ACTIVE. The cleanup job purges their files after commit.
UPDATE file_asset a
LEFT JOIN app_user u ON u.avatar_asset_id = a.id
SET a.status = 'DELETED', a.updated_at = CURRENT_TIMESTAMP, a.version = a.version + 1
WHERE a.owner_type = 'USER' AND a.purpose = 'AVATAR' AND a.status = 'ACTIVE' AND u.id IS NULL;
