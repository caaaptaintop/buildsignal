ALTER TABLE articles ADD COLUMN IF NOT EXISTS body_paragraphs jsonb NOT NULL DEFAULT '[]'::jsonb;

UPDATE articles SET body_paragraphs = excerpt_paragraphs WHERE body_paragraphs = '[]'::jsonb;

CREATE OR REPLACE VIEW v_public_articles AS
SELECT * FROM articles
WHERE publication_status = 'published' AND published_at IS NOT NULL
ORDER BY published_at DESC, id DESC;

CREATE TABLE IF NOT EXISTS article_ai_decisions (
  article_id integer PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('政策法规','标准规范','项目与试点','监管与许可','行业动态')),
  doc_stage text NOT NULL CHECK (doc_stage IN ('征求意见','官方解读','常规发布')),
  core_tracks jsonb NOT NULL DEFAULT '[]'::jsonb,
  domain_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  core_track_probs jsonb NOT NULL DEFAULT '{}'::jsonb,
  domain_tag_probs jsonb NOT NULL DEFAULT '{}'::jsonb,
  doc_type_confidence double precision NOT NULL DEFAULT 1,
  routine_noise_prob double precision NOT NULL DEFAULT 0,
  routine_noise_confidence double precision NOT NULL DEFAULT 1,
  value_level_expected double precision NOT NULL DEFAULT 0,
  importance_score integer NOT NULL CHECK (importance_score BETWEEN 0 AND 100),
  min_confidence double precision NOT NULL DEFAULT 1,
  low_confidence boolean NOT NULL DEFAULT false,
  tier text NOT NULL CHECK (tier IN ('L0','L1','L2')),
  tier_reason text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_version text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS article_ai_decisions_tier_idx
  ON article_ai_decisions (tier, importance_score DESC, article_id DESC);
CREATE INDEX IF NOT EXISTS article_ai_decisions_type_idx
  ON article_ai_decisions (doc_type, doc_stage);

ALTER TABLE article_ai_enrichments
  ADD COLUMN IF NOT EXISTS attachment_used boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS attachment_notes text;

DO $$
DECLARE
  c text;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_attribute att
      ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey)
    WHERE con.conrelid = 'llm_usage_ledger'::regclass
      AND con.contype = 'c'
      AND att.attname = 'task_kind'
  LOOP
    EXECUTE format('ALTER TABLE llm_usage_ledger DROP CONSTRAINT %I', c);
  END LOOP;

  ALTER TABLE llm_usage_ledger
    ADD CONSTRAINT llm_usage_ledger_task_kind_check
    CHECK (task_kind IN ('decide_article','enrich_article','cluster_events','daily_brief'));
END $$;
