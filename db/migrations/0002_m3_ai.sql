CREATE TABLE IF NOT EXISTS article_ai_enrichments (
  article_id integer PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  summary text NOT NULL,
  key_points jsonb NOT NULL,
  tags jsonb NOT NULL,
  importance_score integer NOT NULL CHECK (importance_score BETWEEN 0 AND 100),
  importance_reason text NOT NULL,
  event_topic_key text,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_version text NOT NULL,
  enriched_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS article_ai_importance_idx ON article_ai_enrichments (importance_score DESC, article_id DESC);

CREATE TABLE IF NOT EXISTS event_clusters (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cluster_key text NOT NULL UNIQUE,
  title text NOT NULL,
  summary text NOT NULL,
  tags jsonb NOT NULL DEFAULT '[]',
  importance_score integer NOT NULL CHECK (importance_score BETWEEN 0 AND 100),
  source_count integer NOT NULL,
  article_count integer NOT NULL,
  latest_published_at date NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS event_cluster_articles (
  cluster_id integer NOT NULL REFERENCES event_clusters(id) ON DELETE CASCADE,
  article_id integer NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  role text NOT NULL,
  PRIMARY KEY (cluster_id, article_id)
);

CREATE TABLE IF NOT EXISTS daily_briefs (
  brief_date date PRIMARY KEY,
  headline text NOT NULL,
  overview text NOT NULL,
  top_picks jsonb NOT NULL,
  sections jsonb NOT NULL,
  source_article_ids jsonb NOT NULL,
  input_hash text NOT NULL DEFAULT '',
  provider text NOT NULL,
  model text NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS llm_usage_ledger (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usage_date date NOT NULL,
  task_kind text NOT NULL CHECK (task_kind IN ('enrich_article','cluster_events','daily_brief')),
  provider text NOT NULL,
  model text NOT NULL,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('ok','error')),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS llm_usage_day_status_idx ON llm_usage_ledger (usage_date, status);
