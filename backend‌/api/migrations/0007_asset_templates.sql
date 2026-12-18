CREATE TABLE asset_folders (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    parent_id CHAR(36) CHARACTER SET ascii NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    deleted_at DATETIME(6) NULL,
    INDEX asset_folders_parent_active (parent_id, deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_templates (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    folder_id CHAR(36) CHARACTER SET ascii NULL,
    name VARCHAR(120) NOT NULL,
    category VARCHAR(48) CHARACTER SET ascii NOT NULL,
    sub_category VARCHAR(64) NULL,
    preset_id VARCHAR(96) CHARACTER SET ascii NULL,
    description VARCHAR(500) NULL,
    thumbnail_url VARCHAR(255) CHARACTER SET ascii NULL,
    payload LONGTEXT NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    deleted_at DATETIME(6) NULL,
    INDEX asset_templates_folder_active (folder_id, deleted_at),
    INDEX asset_templates_category_active (category, deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
