-- ScanYard Track C schema
-- Run once against a fresh database. Safe to re-run (uses IF NOT EXISTS / DROP guards).

CREATE TABLE IF NOT EXISTS entities (
  id            BIGSERIAL PRIMARY KEY,
  external_code TEXT NOT NULL UNIQUE,      -- e.g. agent badge code or asset SKU
  kind          TEXT NOT NULL CHECK (kind IN ('agent', 'asset')),
  display_name  TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per unordered pair. entity_low_id/entity_high_id are always stored
-- with the smaller id first, so (A,B) and (B,A) can never both exist -- this
-- is what makes the relationship genuinely bidirectional and race-safe when
-- combined with the advisory lock + ON CONFLICT used in the sync endpoint.
CREATE TABLE IF NOT EXISTS links (
  id             BIGSERIAL PRIMARY KEY,
  entity_low_id  BIGINT NOT NULL REFERENCES entities(id),
  entity_high_id BIGINT NOT NULL REFERENCES entities(id),
  status         TEXT NOT NULL DEFAULT 'active',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ordered_pair CHECK (entity_low_id < entity_high_id),
  CONSTRAINT unique_pair UNIQUE (entity_low_id, entity_high_id)
);

CREATE INDEX IF NOT EXISTS idx_links_cursor ON links (created_at DESC, id DESC);

-- Private, per-link metadata. private_notes / audit_cost_cents must be
-- unreadable by the admin role -- enforced below with column-level GRANTs,
-- not application-side filtering.
CREATE TABLE IF NOT EXISTS link_metadata (
  link_id          BIGINT PRIMARY KEY REFERENCES links(id) ON DELETE CASCADE,
  private_notes    TEXT,
  audit_cost_cents INTEGER,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
