/**
 * Proves the /api/state/sync endpoint is race-safe.
 * Fires N concurrent sync requests for the exact same entity pair and
 * confirms exactly one `links` row exists afterwards, with no duplicate
 * insert errors escaping as 500s.
 *
 * Usage: node scripts/race-test.js   (server must already be running)
 */
require('dotenv').config();
const { pool } = require('../src/db/pool');
const { mintToken } = require('../src/lib/tokens');

const BASE_URL = process.env.BASE_URL || 'http://localhost:4000';
const CONCURRENCY = 25;

async function main() {
  const { rows } = await pool.query(
    `SELECT id FROM entities WHERE kind = 'agent' LIMIT 1`
  );
  const { rows: assetRows } = await pool.query(
    `SELECT id FROM entities WHERE kind = 'asset' LIMIT 1`
  );
  if (!rows.length || !assetRows.length) {
    throw new Error('Seed the database first: npm run seed');
  }
  const agentId = rows[0].id;
  const assetId = assetRows[0].id;

  // Clean slate for a repeatable test run.
  const lowId = Math.min(agentId, assetId);
  const highId = Math.max(agentId, assetId);
  await pool.query('DELETE FROM links WHERE entity_low_id = $1 AND entity_high_id = $2', [lowId, highId]);

  const actorToken = mintToken(agentId);
  const targetToken = mintToken(assetId);

  console.log(`Firing ${CONCURRENCY} concurrent sync requests for the same pair (agent ${agentId} <-> asset ${assetId})...`);

  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, () =>
      fetch(`${BASE_URL}/api/state/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actorToken, targetToken }),
      }).then((r) => r.json().then((body) => ({ status: r.status, body })))
    )
  );

  const created = results.filter((r) => r.status === 201).length;
  const alreadyLinked = results.filter((r) => r.status === 200).length;
  const errors = results.filter((r) => r.status >= 400);

  console.log(`  201 Created (first writer):     ${created}`);
  console.log(`  200 OK (idempotent, already-linked): ${alreadyLinked}`);
  console.log(`  Errors:                          ${errors.length}`);

  const { rows: linkRows } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM links WHERE entity_low_id = $1 AND entity_high_id = $2',
    [lowId, highId]
  );

  console.log(`\nRows actually in the links table for this pair: ${linkRows[0].n}`);
  if (created === 1 && linkRows[0].n === 1 && errors.length === 0) {
    console.log('PASS: exactly one link was created despite concurrent requests.');
  } else {
    console.error('FAIL: expected exactly one 201 and one row.');
    process.exitCode = 1;
  }
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
