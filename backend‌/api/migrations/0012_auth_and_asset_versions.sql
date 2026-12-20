CREATE TABLE workspace_users (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    username VARCHAR(64) CHARACTER SET ascii NOT NULL,
    display_name VARCHAR(120) NOT NULL,
    tenant_id VARCHAR(64) CHARACTER SET ascii NOT NULL DEFAULT 'default',
    role VARCHAR(24) CHARACTER SET ascii NOT NULL DEFAULT 'member',
    password_salt VARCHAR(64) CHARACTER SET ascii NOT NULL,
    password_hash VARCHAR(128) CHARACTER SET ascii NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    last_login_at DATETIME(6) NULL,
    UNIQUE KEY workspace_users_username (username),
    INDEX workspace_users_tenant (tenant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE asset_template_versions (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    template_id CHAR(36) CHARACTER SET ascii NOT NULL,
    owner_scope VARCHAR(64) CHARACTER SET ascii NOT NULL DEFAULT 'default',
    version_number INT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    category VARCHAR(48) CHARACTER SET ascii NOT NULL,
    sub_category VARCHAR(64) NULL,
    preset_id VARCHAR(96) CHARACTER SET ascii NULL,
    description VARCHAR(500) NULL,
    thumbnail_url VARCHAR(255) CHARACTER SET ascii NULL,
    payload_fb LONGBLOB NULL,
    change_note VARCHAR(255) NULL,
    created_by VARCHAR(64) CHARACTER SET ascii NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY asset_tpl_ver_unique (template_id, version_number),
    INDEX asset_tpl_ver_scope_tpl (owner_scope, template_id, version_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
