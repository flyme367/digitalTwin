ALTER TABLE projects
    ADD COLUMN published_vault_snapshot VARCHAR(128) CHARACTER SET ascii NULL AFTER published_snapshot;
