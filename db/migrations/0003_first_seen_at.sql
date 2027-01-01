ALTER TABLE articles ADD COLUMN IF NOT EXISTS first_seen_at timestamptz;

UPDATE articles SET first_seen_at = collected_at WHERE first_seen_at IS NULL;

ALTER TABLE articles
  ALTER COLUMN first_seen_at SET DEFAULT clock_timestamp(),
  ALTER COLUMN first_seen_at SET NOT NULL;

CREATE OR REPLACE VIEW v_public_articles AS
SELECT * FROM articles
WHERE publication_status = 'published' AND published_at IS NOT NULL
ORDER BY published_at DESC, id DESC;
