-- 微信openid区分大小写，唯一身份不得受默认不区分大小写排序规则影响。
ALTER TABLE app_user MODIFY openid VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL;
CREATE INDEX ix_asset_user ON file_asset(owner_user_id,created_at);
