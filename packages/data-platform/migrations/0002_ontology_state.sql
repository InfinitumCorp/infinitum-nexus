-- © Infinitum Corporation®. All rights reserved.
-- Durable state for the ontology registry snapshot, lineage graph and hash-chained action audit
-- log. PgObjectStore (src/postgres.ts) implements the ObjectStore + compare-and-swap interface
-- over this table, so every ontology persistence path works unchanged on Postgres/Supabase.

CREATE TABLE IF NOT EXISTS ontology_state (
  key         text PRIMARY KEY CHECK (key ~ '^[A-Za-z0-9_][A-Za-z0-9_.=/-]*$' AND key !~ '\.\.' AND key !~ '//' AND key !~ '/$'),
  body        bytea NOT NULL,
  etag        text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Row-level security on by default: only the service role reads or writes ontology state.
ALTER TABLE ontology_state ENABLE ROW LEVEL SECURITY;
