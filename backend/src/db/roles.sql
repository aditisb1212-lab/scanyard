-- Role-based, DB-layer enforced access control.
-- The backend connects as a privileged login role, but switches into one of
-- these roles per-request with `SET LOCAL ROLE` before running any query.
-- Because the restriction lives in Postgres' own privilege system, no
-- application bug (missing "if role === admin" check, forgotten filter,
-- SELECT * typo, etc.) can leak private_notes / audit_cost_cents to admins.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_owner_role') THEN
    CREATE ROLE app_owner_role NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_admin_role') THEN
    CREATE ROLE app_admin_role NOLOGIN;
  END IF;
END $$;

-- The backend's own login role must be able to switch into both.
GRANT app_owner_role TO scanyard_app;
GRANT app_admin_role TO scanyard_app;

-- owner_role: full read/write access to everything, including private fields.
GRANT SELECT, INSERT, UPDATE ON entities        TO app_owner_role;
GRANT SELECT, INSERT, UPDATE ON links            TO app_owner_role;
GRANT SELECT, INSERT, UPDATE ON link_metadata    TO app_owner_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_owner_role;

-- admin_role: can browse the directory and see that a link + metadata row
-- exist, but is column-restricted out of the two sensitive fields entirely.
GRANT SELECT, INSERT, UPDATE ON entities TO app_admin_role;
GRANT SELECT, INSERT, UPDATE ON links    TO app_admin_role;
GRANT SELECT (link_id, updated_at) ON link_metadata TO app_admin_role;   -- no private_notes, no audit_cost_cents
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_admin_role;
