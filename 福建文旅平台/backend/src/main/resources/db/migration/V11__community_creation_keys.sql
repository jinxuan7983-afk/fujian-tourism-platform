-- Nullable keys preserve existing records and unkeyed legacy clients.
ALTER TABLE travel_note
 ADD COLUMN creation_key CHAR(36) CHARACTER SET ascii NULL,
 ADD COLUMN creation_hash CHAR(64) CHARACTER SET ascii NULL,
 ADD UNIQUE KEY uk_note_creation (user_id, creation_key);

ALTER TABLE note_comment
 ADD COLUMN creation_key CHAR(36) CHARACTER SET ascii NULL,
 ADD COLUMN creation_hash CHAR(64) CHARACTER SET ascii NULL,
 ADD UNIQUE KEY uk_comment_creation (user_id, creation_key);
