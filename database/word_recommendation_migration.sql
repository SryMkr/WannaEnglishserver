-- Apply separately from the cache fill, after confirming the target database.
SET @word_recommendation_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_word_progress'
          AND COLUMN_NAME = 'familiarity_sample_count'
    ),
    'DO 0',
    'ALTER TABLE user_word_progress ADD COLUMN familiarity_sample_count INT UNSIGNED NOT NULL DEFAULT 0, ALGORITHM=INSTANT'
);
PREPARE word_recommendation_stmt FROM @word_recommendation_ddl;
EXECUTE word_recommendation_stmt;
DEALLOCATE PREPARE word_recommendation_stmt;

SET @word_recommendation_ddl = IF(
    EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_study_session_summary'
          AND COLUMN_NAME = 'familiarity_result'
    ),
    'DO 0',
    'ALTER TABLE user_study_session_summary ADD COLUMN familiarity_result JSON NULL, ALGORITHM=INSTANT'
);
PREPARE word_recommendation_stmt FROM @word_recommendation_ddl;
EXECUTE word_recommendation_stmt;
DEALLOCATE PREPARE word_recommendation_stmt;

CREATE TABLE IF NOT EXISTS word_similarity (
    data_version CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    source_word_id INT NOT NULL,
    target_bank_code TINYINT UNSIGNED NOT NULL,
    rank_no TINYINT UNSIGNED NOT NULL,
    target_word_id INT NOT NULL,
    spelling_score DOUBLE NOT NULL,
    base_score DOUBLE NOT NULL,
    compound_score DOUBLE NOT NULL,
    similarity_score DOUBLE NOT NULL,
    relation VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (data_version, source_word_id, target_bank_code, rank_no),
    UNIQUE KEY uq_word_similarity_pair (data_version, source_word_id, target_bank_code, target_word_id)
) ENGINE=InnoDB;
