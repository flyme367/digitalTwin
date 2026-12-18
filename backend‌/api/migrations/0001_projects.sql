CREATE TABLE workspace_lock (
    id TINYINT UNSIGNED NOT NULL PRIMARY KEY
) ENGINE=InnoDB;

INSERT INTO workspace_lock (id) VALUES (1);

CREATE TABLE projects (
    id CHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    kind ENUM('project', 'folder') NOT NULL,
    folder_id CHAR(36) CHARACTER SET ascii NULL,
    tags LONGTEXT NOT NULL,
    scene LONGTEXT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    deleted_at DATETIME(6) NULL,
    published_slug CHAR(36) CHARACTER SET ascii NULL,
    published_revision CHAR(36) CHARACTER SET ascii NULL,
    published_name VARCHAR(120) NULL,
    published_scene LONGTEXT NULL,
    CONSTRAINT projects_folder_fk FOREIGN KEY (folder_id) REFERENCES projects(id),
    INDEX projects_folder_active (folder_id, deleted_at),
    INDEX projects_active_updated (deleted_at, updated_at),
    UNIQUE KEY projects_published_slug (published_slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
