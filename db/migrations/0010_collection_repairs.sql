-- A detail is rediscovered through its original list, never fetched from a stored URL.
CREATE TABLE collection_repairs (
 source_id text NOT NULL,
 column_id text NOT NULL,
 target text NOT NULL CHECK (target='list' OR target ~ '^[a-f0-9]{64}$'),
 failures integer NOT NULL CHECK (failures>0),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
 due_at timestamptz,
 last_run integer NOT NULL REFERENCES collect_runs(id),
 last_code text NOT NULL,
 PRIMARY KEY(source_id,column_id,target),
 FOREIGN KEY(source_id,column_id) REFERENCES source_columns(source_id,column_id)
);
