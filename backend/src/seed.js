require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('./db/pool');

const ADJ = ['Steel', 'Amber', 'Slate', 'Coastal', 'Ridge', 'Harbor', 'Union', 'Delta', 'Summit', 'Cedar'];
const NOUN = ['Bracket', 'Pallet Wrap', 'Fastener Kit', 'Conduit', 'Hinge Set', 'Gasket', 'Cable Tie', 'Panel', 'Valve', 'Sensor Mount'];

async function run() {
  const schemaSql = fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');

  console.log('Applying schema...');
  await pool.query(schemaSql);

  console.log(
    'NOTE: roles.sql is intentionally NOT applied here.\n' +
    '      Creating roles/granting privileges is a one-time DBA step and\n' +
    "      deliberately requires a superuser connection -- the app's own\n" +
    '      login role does not have CREATEROLE, on purpose (least privilege).\n' +
    '      Run once: sudo -u postgres psql -d scanyard -f src/db/roles.sql'
  );

  const { rows: existingEntities } = await pool.query('SELECT COUNT(*)::int AS n FROM entities');
  if (existingEntities[0].n > 0) {
    console.log(`entities table already has ${existingEntities[0].n} rows -- skipping entity seed.`);
    await seedBulkLinks();
    await pool.end();
    return;
  }

  console.log('Seeding agents...');
  const agents = [
    ['AGENT-001', 'Aditi (Field Agent)'],
    ['AGENT-002', 'Rahul (Field Agent)'],
    ['AGENT-003', 'Priya (Field Agent)'],
  ];
  for (const [code, name] of agents) {
    await pool.query(
      `INSERT INTO entities (external_code, kind, display_name) VALUES ($1, 'agent', $2)`,
      [code, name]
    );
  }

  console.log('Seeding 2,000 asset entities...');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < 2000; i++) {
      const code = `ASSET-${String(10000 + i)}`;
      const name = `${ADJ[i % ADJ.length]} ${NOUN[(i * 7) % NOUN.length]} ${100 + (i % 40)}`;
      await client.query(
        `INSERT INTO entities (external_code, kind, display_name) VALUES ($1, 'asset', $2)`,
        [code, name]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await seedBulkLinks();

  console.log('Seed complete.');
  await pool.end();
}

/**
 * Bulk-populates the directory with real link rows so the frontend's
 * virtualized/paginated view has thousands of rows to scroll through
 * immediately, instead of requiring thousands of manual scans first.
 * This deliberately bypasses the /api/state/sync HTTP endpoint (that
 * endpoint is exercised live by real scans in the UI and by
 * scripts/race-test.js) -- this is purely bulk fixture data, inserted
 * directly and still respecting the same canonical-ordering + uniqueness
 * constraints the real endpoint relies on.
 */
async function seedBulkLinks() {
  const { rows: linkCount } = await pool.query('SELECT COUNT(*)::int AS n FROM links');
  if (linkCount[0].n > 0) {
    console.log(`links table already has ${linkCount[0].n} rows -- skipping bulk link seed.`);
    return;
  }

  const { rows: agents } = await pool.query(`SELECT id FROM entities WHERE kind = 'agent' ORDER BY id`);
  const { rows: assets } = await pool.query(`SELECT id FROM entities WHERE kind = 'asset' ORDER BY id`);
  if (!agents.length || !assets.length) return;

  console.log(`Bulk-seeding links between ${agents.length} agent(s) and ${assets.length} assets...`);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let count = 0;
    for (const asset of assets) {
      const agent = agents[count % agents.length];
      const lowId = Math.min(agent.id, asset.id);
      const highId = Math.max(agent.id, asset.id);
      const { rows } = await client.query(
        `INSERT INTO links (entity_low_id, entity_high_id)
         VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id`,
        [lowId, highId]
      );
      if (rows.length) {
        await client.query(
          `INSERT INTO link_metadata (link_id, private_notes, audit_cost_cents)
           VALUES ($1, $2, $3)`,
          [rows[0].id, `internal audit note #${count}`, (count * 137) % 50000]
        );
        count++;
      }
    }
    await client.query('COMMIT');
    console.log(`Bulk-seeded ${count} links.`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
