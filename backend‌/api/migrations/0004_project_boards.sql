ALTER TABLE projects
    ADD COLUMN boards LONGTEXT NULL,
    ADD COLUMN draft_revision CHAR(36) CHARACTER SET ascii NULL,
    ADD COLUMN published_boards LONGTEXT NULL;
