CREATE TABLE project_history_versions (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    project_id CHAR(36) CHARACTER SET ascii NOT NULL,
    revision CHAR(36) CHARACTER SET ascii NOT NULL,
    dtpj_snapshot CHAR(64) CHARACTER SET ascii NOT NULL,
    snapshot_url VARCHAR(255) CHARACTER SET ascii NULL,
    action VARCHAR(24) CHARACTER SET ascii NOT NULL DEFAULT 'save',
    restore_target_timestamp_ms BIGINT UNSIGNED NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX project_history_proj_created (project_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
