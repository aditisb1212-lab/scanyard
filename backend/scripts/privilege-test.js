/**
 * Proves the private-fields restriction is enforced by Postgres itself,
 * not by application code. Connects directly (bypassing all route/app
 * logic), switches into app_admin_role, and attempts to SELECT the
 * restricted columns raw. This must fail with an insufficient_privilege
 * error even though nothing in this script "knows" it should be blocked.
 *
 * Usage: node scripts/privilege-test.js
 */
require('dotenv').config();
const { pool } = require('../src/db/pool');

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_admin_role');

    console.log('Connected as app_admin_role. Attempting raw SELECT of private_notes...');
    try {
      await client.query('SAVEPOINT before_denied_select');
      await client.query('SELECT private_notes FROM link_metadata LIMIT 1');
      console.error('FAIL: admin role was able to read private_notes. Check roles.sql grants.');
      process.exitCode = 1;
    } catch (err) {
      if (err.code === '42501') { // insufficient_privilege
        console.log('PASS: Postgres rejected the query with insufficient_privilege (42501).');
        console.log(`  -> ${err.message}`);
        await client.query('ROLLBACK TO SAVEPOINT before_denied_select');
      } else {
        throw err;
      }
    }

    console.log('\nConfirming app_admin_role CAN still read the allowed columns...');
    const { rows } = await client.query('SELECT link_id, updated_at FROM link_metadata LIMIT 1');
    console.log(`PASS: allowed-column query succeeded (${rows.length} row(s) returned).`);

    await client.query('ROLLBACK');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
