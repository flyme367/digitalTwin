ALTER TABLE asset_folders
    ADD COLUMN owner_scope VARCHAR(64) CHARACTER SET ascii NOT NULL DEFAULT 'default' AFTER parent_id,
    ADD INDEX asset_folders_scope_active (owner_scope, deleted_at, updated_at);

ALTER TABLE asset_templates
    ADD COLUMN owner_scope VARCHAR(64) CHARACTER SET ascii NOT NULL DEFAULT 'default' AFTER folder_id,
    ADD INDEX asset_templates_scope_active (owner_scope, deleted_at, updated_at);
