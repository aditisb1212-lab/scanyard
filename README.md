# ScanYard — Track C (Full-Stack Integration)

A field-inventory sync app: an agent scans an asset's barcode, the scan is
verified as a signed opaque reference token, and the backend atomically
creates a bidirectional link between agent and asset — all while the UI
gives instant feedback regardless of network quality.

This repo combines:
- **Track A** — the state-sync engine: `POST /api/state/sync`, DB-layer
  private-field restriction, cursor pagination.
- **Track B** — the mobile-first interface: optimistic async state,
  resilient camera integration, client-side virtualization.

into one working system, wired together end-to-end.

```
scanyard-fullstack/
├── README.md
├── backend/
│   ├── package.json
│   ├── .env.example
│   ├── src/
│   │   ├── server.js              # Express app + route mounting
│   │   ├── db/
│   │   │   ├── pool.js            # single pg Pool
│   │   │   ├── schema.sql         # entities / links / link_metadata
│   │   │   └── roles.sql          # app_owner_role / app_admin_role + GRANTs
│   │   ├── lib/
│   │   │   └── tokens.js          # opaque signed token mint/verify
│   │   ├── middleware/
│   │   │   └── auth.js            # actor role -> DB role mapping
│   │   ├── routes/
│   │   │   ├── sync.js            # POST /api/state/sync
│   │   │   ├── links.js           # GET  /api/state/links (cursor paginated)
│   │   │   └── entities.js        # GET  /api/state/entities/demo-tokens (dev only)
│   │   └── seed.js                # applies schema + seeds demo data
│   └── scripts/
│       ├── race-test.js           # proves the sync endpoint is race-safe
│       └── privilege-test.js      # proves private fields are DB-blocked
└── frontend/
    └── index.html                 # single-file mobile PWA, talks to the backend
```

---

## Architecture decisions

### 1. Opaque, signed, time-bound reference tokens
A token is `base64url(JSON payload) + "." + HMAC-SHA256(payload)`. It is
**not** shaped like a recognizable JWT (no header segment) — callers only
ever see one opaque string, which is what would physically be printed on
an asset's barcode/QR code. The payload carries the entity id, an
expiry (`exp`), and a random nonce. Verification uses
`crypto.timingSafeEqual` on the signature to avoid timing side-channels,
and rejects anything expired. See `src/lib/tokens.js`.

### 2. Race-safe bidirectional links, in one transaction
A link is a single row keyed on a **canonically ordered pair**:
`entity_low_id < entity_high_id` (enforced by a CHECK constraint), with a
`UNIQUE (entity_low_id, entity_high_id)` constraint. This means `(A,B)` and
`(B,A)` can never both exist — the relationship is inherently bidirectional
without needing two rows or app-level dedup logic.

Concurrency safety is layered:
1. **`pg_advisory_xact_lock(low_id, high_id)`** — a transaction-scoped
   advisory lock keyed on the pair, so concurrent sync requests for the
   same pair serialize instead of racing. Released automatically at
   COMMIT/ROLLBACK.
2. **`INSERT ... ON CONFLICT DO NOTHING`** on the unique constraint — the
   actual correctness guarantee, in case the lock were ever bypassed
   (e.g. a second app instance, a direct DB write).

Verified live in `scripts/race-test.js`: 25 concurrent requests for the
identical entity pair produce **exactly one** row, with the other 24
gracefully recognizing "already linked" rather than erroring.

### 3. Private metadata blocked at the database layer, not the app layer
`link_metadata.private_notes` and `link_metadata.audit_cost_cents` are
restricted using **Postgres column-level GRANTs**, not an `if (role !==
'admin')` check in JavaScript:

```sql
GRANT SELECT (link_id, updated_at) ON link_metadata TO app_admin_role;
```

The backend keeps one connection pool authenticated as a single login
role (`scanyard_app`), and narrows its privileges per-request with
`SET LOCAL ROLE app_owner_role` or `SET LOCAL ROLE app_admin_role` inside
each transaction. If application code ever had a bug — a stray `SELECT *`,
a forgotten filter — Postgres itself refuses the query
(`insufficient_privilege`, SQLSTATE `42501`). This is proven directly in
`scripts/privilege-test.js`, which connects as `app_admin_role` and
attempts a raw `SELECT private_notes` with no app logic involved at all.

Role/grant setup (`roles.sql`) is deliberately **not** run by the app's
own pool — `scanyard_app` does not have `CREATEROLE`, on purpose. Granting
privileges is a one-time DBA migration step, run once by a superuser.

### 4. Cursor (keyset) pagination
`GET /api/state/links` orders by `(created_at DESC, id DESC)` and pages
with `WHERE (created_at, id) < (cursor_created_at, cursor_id)`, returning
an opaque `nextCursor`. Unlike `OFFSET/LIMIT`, this stays fast at any page
depth because it's an index-seek, not a scan-and-skip — confirmed at
2,000 rows in under 50ms.

### 5. Full-stack integration point
The frontend's optimistic sync queue (Track B) and the backend's
transactional sync engine (Track A) meet at one call:
`SyncQueue.attemptSync()` → `Api.postSync()` → `POST /api/state/sync`.
The directory view (Track B's virtualization) is driven by real
cursor-paginated data (Track A) via infinite scroll: only visible rows
(+buffer) are ever mounted in the DOM, and the next page is fetched from
`GET /api/state/links` as the user nears the bottom of what's loaded.
A role toggle (Owner/Admin) in the UI lets you watch `privateNotes` /
`auditCostCents` disappear live when the DB role changes — the same
restriction proven by `privilege-test.js`, visible in the browser.

---

## Local setup

**Prerequisites:** Node 18+, PostgreSQL 14+.

```bash
# 1. Create the database and an app login role
sudo -u postgres psql -c "CREATE ROLE scanyard_app LOGIN PASSWORD 'devpassword';"
sudo -u postgres psql -c "CREATE DATABASE scanyard OWNER scanyard_app;"

# 2. Install deps and configure env
cd backend
npm install
cp .env.example .env   # adjust DATABASE_URL / TOKEN_SECRET if needed

# 3. Apply the schema + seed demo data (as the app role)
npm run seed

# 4. Apply roles/grants (one-time, as a superuser -- see architecture note #3)
sudo -u postgres psql -d scanyard -f src/db/roles.sql

# 5. Start the API
npm start   # http://localhost:4000
```

Open `frontend/index.html` directly in a browser (or serve it with any
static server) — it talks to `http://localhost:4000` by default. Override
with `window.SCANYARD_API_BASE` if the API runs elsewhere.

**Verify the two core guarantees:**
```bash
npm run test:race       # proves the sync endpoint is race-safe
npm run test:privilege  # proves private fields are blocked at the DB layer
```

---

## Scaling to a burst of 5,000 concurrent interactions

**Where the current design already holds up:**
- The advisory lock is scoped per-pair, not global — 5,000 concurrent
  syncs across different entity pairs don't contend with each other at
  all; only requests for the *same* pair serialize, and that's a handful
  of requests at most in practice.
- Cursor pagination means directory reads stay O(page size), not
  O(offset) — read load doesn't get worse as the dataset grows.

**What I'd change before a real burst load:**
1. **Connection pooling in front of Postgres.** A single Node process's
   `pg.Pool` tops out around 10–20 connections; 5,000 concurrent requests
   would queue badly. I'd put **PgBouncer** (transaction-pooling mode) in
   front of Postgres, and size the app-side pool per-instance modestly
   (e.g. 20), relying on PgBouncer to multiplex hundreds of app
   connections onto a much smaller number of real Postgres backends.
2. **Horizontal scaling of the API.** Run N stateless Node instances
   behind a load balancer. Since all correctness lives in Postgres
   (advisory locks + unique constraint), adding instances doesn't
   reintroduce race conditions — the DB is still the single source of
   truth regardless of which instance handles a given request.
3. **Rate limiting + request shedding at the edge** (e.g. a token-bucket
   limiter per agent/API key) so a burst degrades gracefully — clients
   get fast, honest `429`s instead of the whole system slowing down for
   everyone.
4. **Read/write separation for the directory.** `GET /api/state/links` is
   read-heavy and doesn't need the same consistency guarantees as the
   sync write path. I'd point directory reads at a Postgres read replica,
   keeping the primary free for `/sync` transactions.
5. **Async metadata writes.** `link_metadata` inserts are same-transaction
   right now for simplicity; under heavy burst load I'd consider moving
   non-critical metadata writes onto a queue (e.g. a lightweight job
   picked up right after commit) so the hot path — verify token, acquire
   lock, insert link, commit — stays as short as possible.
6. **Caching the demo/entity lookup path.** `entities` are read far more
   than written; a short-TTL cache (in-process LRU, or Redis if running
   multiple instances) avoids hitting Postgres for the same lookups
   thousands of times a second during a burst.

The core design choice — pushing correctness into Postgres via
constraints and advisory locks rather than application-level mutexes —
is what makes most of this purely about *adding capacity*, not
*re-architecting for correctness* under load.
