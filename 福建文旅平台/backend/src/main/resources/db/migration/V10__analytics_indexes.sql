-- M5：按事件时间扫描统计窗口，保留既有事件编号及分钟去重索引。
CREATE INDEX ix_behavior_created ON user_behavior(created_at, target_type, target_id);
CREATE INDEX ix_log_created ON operation_log(created_at, id);
