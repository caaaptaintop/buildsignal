CREATE TABLE sources (
  source_id text PRIMARY KEY,
  name text NOT NULL,
  short_name text NOT NULL,
  home_url text NOT NULL,
  allowed_hosts text[] NOT NULL,
  allowed_attachment_hosts text[] NOT NULL
);
CREATE TABLE source_columns (
  source_id text NOT NULL REFERENCES sources,
  column_id text NOT NULL,
  name text NOT NULL,
  entry_url text NOT NULL,
  enabled boolean NOT NULL,
  PRIMARY KEY (source_id, column_id)
);
CREATE TABLE collect_runs (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  report jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE articles (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id text NOT NULL,
  column_id text NOT NULL,
  title text NOT NULL,
  publisher text NOT NULL,
  original_url text NOT NULL,
  canonical_url text NOT NULL,
  published_at date,
  collected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at_evidence jsonb NOT NULL,
  excerpt_paragraphs jsonb NOT NULL,
  body_status text NOT NULL CHECK (body_status IN ('ok','media_only','unknown_template','fetch_failed')),
  raw jsonb NOT NULL,
  publication_status text NOT NULL CHECK (publication_status IN ('published','quarantined')),
  quarantine_reason text,
  quarantine_evidence jsonb,
  CHECK (publication_status <> 'published' OR (published_at IS NOT NULL AND body_status IN ('ok','media_only') AND quarantine_reason IS NULL)),
  UNIQUE (source_id, canonical_url),
  FOREIGN KEY (source_id, column_id) REFERENCES source_columns
);
CREATE INDEX articles_public_order ON articles (published_at DESC, id DESC) WHERE publication_status = 'published';
CREATE TABLE collect_diagnostics (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id integer NOT NULL REFERENCES collect_runs,
  source_id text NOT NULL,
  column_id text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warn','error')),
  kind text NOT NULL,
  url text,
  message text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}',
  FOREIGN KEY (source_id, column_id) REFERENCES source_columns
);
CREATE VIEW v_public_articles AS
SELECT * FROM articles
WHERE publication_status = 'published' AND published_at IS NOT NULL
ORDER BY published_at DESC, id DESC;
