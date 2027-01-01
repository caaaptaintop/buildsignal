-- Hold only this revision. Never store evidence or private review data here.
CREATE TABLE article_ai_holds (
  article_id integer REFERENCES articles(id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  PRIMARY KEY (article_id,content_hash)
);

-- Retain a second, verified result for the same article without replacing the live editorial choice.
CREATE TABLE article_ai_versions (
  article_id integer REFERENCES articles(id) ON DELETE CASCADE,
  content_hash text NOT NULL,
  version_hash text NOT NULL,
  decision jsonb NOT NULL,
  enrichment jsonb,
  PRIMARY KEY(article_id,content_hash,version_hash),
  CHECK (decision->>'article_id'=article_id::text AND decision->>'content_hash'=content_hash),
  CHECK (enrichment IS NULL OR enrichment->>'article_id'=article_id::text)
);

-- Matching imported revisions never enter the paid queues. NULL blocks a quarantined identity until review.
CREATE TABLE article_ai_release_guard (
  article_id integer PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  content_hash text CHECK (content_hash ~ '^[a-f0-9]{64}$')
);
CREATE TABLE release_import (
  digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
  approved_snapshot text NOT NULL,
  previous_build text NOT NULL,
  previous_slot text NOT NULL,
  runtime_hash text NOT NULL,
  root_hash text NOT NULL,
  cluster_hash text NOT NULL,
  rollback_hash text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
