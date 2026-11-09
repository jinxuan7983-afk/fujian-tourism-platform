ALTER TABLE app_user
 ADD CONSTRAINT ck_app_user_status CHECK (status IN ('ENABLED','DISABLED')),
 ADD INDEX ix_user_created(created_at,id),
 ADD INDEX ix_user_status_created(status,created_at,id);
