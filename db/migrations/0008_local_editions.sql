-- Standalone presentation data. No OCR text store and no entries in paid-model tables.
CREATE TABLE article_local_editions (
 article_id integer PRIMARY KEY REFERENCES articles(id) ON DELETE RESTRICT,
 payload text NOT NULL CHECK (octet_length(payload) BETWEEN 64 AND 32768 AND jsonb_typeof(payload::jsonb)='array')
);
