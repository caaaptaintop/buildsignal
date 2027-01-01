ALTER TABLE articles ADD COLUMN IF NOT EXISTS body_blocks jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(body_blocks) = 'array');

CREATE OR REPLACE VIEW v_public_articles AS
SELECT * FROM articles
WHERE publication_status = 'published' AND published_at IS NOT NULL
ORDER BY published_at DESC, id DESC;
