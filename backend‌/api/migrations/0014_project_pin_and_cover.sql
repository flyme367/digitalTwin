ALTER TABLE projects
    ADD COLUMN pinned_at DATETIME(6) NULL AFTER deleted_at,
    ADD COLUMN cover_url VARCHAR(255) CHARACTER SET ascii NULL AFTER pinned_at,
    ADD INDEX projects_active_pin_updated (deleted_at, pinned_at, updated_at);
