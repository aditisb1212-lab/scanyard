const { Pool } = require('pg');

// Single pool, single login role (scanyard_app). Per-request privilege
// narrowing happens via `SET LOCAL ROLE` inside each transaction -- see
// middleware/auth.js and the route handlers -- rather than by juggling
// multiple pools/credentials.
const pool = new Pool({
  connectionString: process.env.DATABASE_URL ||
    'postgresql://scanyard_app:devpassword@localhost:5432/scanyard',
  max: 10,
  idleTimeoutMillis: 30_000,
});

pool.on('error', (err) => {
  // Idle client errors should never crash the process.
  console.error('[pg pool] unexpected error on idle client', err);
});

module.exports = { pool };
