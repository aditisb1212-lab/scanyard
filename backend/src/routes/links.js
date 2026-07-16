const express = require('express');
const { pool } = require('../db/pool');

const router = express.Router();
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ c: row.created_at, i: row.id })).toString('base64url');
}
function decodeCursor(cursor) {
  try {
    const { c, i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!c || !i) throw new Error('bad shape');
    return { createdAt: c, id: i };
  } catch {
    return null;
  }
}

/**
 * GET /api/state/links?cursor=...&limit=20
 * Header: x-actor-role: owner | admin
 *
 * Keyset (cursor) pagination on (created_at, id) -- stable and O(limit)
 * per page regardless of offset depth, unlike OFFSET/LIMIT which degrades
 * as pages get deeper.
 *
 * The private_notes / audit_cost_cents columns are requested here for
 * owners. When the actor is "admin", SET LOCAL ROLE app_admin_role means
 * Postgres itself will refuse to execute a query touching those columns --
 * this route simply doesn't try to select them for admins, and even if it
 * did, the database would reject it rather than silently return the data.
 */
router.get('/links', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || DEFAULT_LIMIT, MAX_LIMIT);
  const cursor = req.query.cursor ? decodeCursor(req.query.cursor) : null;
  if (req.query.cursor && !cursor) {
    return res.status(400).json({ error: 'BAD_CURSOR', message: 'Cursor could not be decoded.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${req.actor.dbRole}`);

    const includePrivate = req.actor.role === 'owner';
    const metadataCols = includePrivate
      ? 'm.private_notes, m.audit_cost_cents'
      : 'm.updated_at AS metadata_updated_at';

    const params = [limit + 1];
    let whereClause = '';
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      whereClause = 'WHERE (l.created_at, l.id) < ($2, $3)';
    }

    const { rows } = await client.query(
      `SELECT l.id, l.created_at, l.entity_low_id, l.entity_high_id,
              ea.display_name AS low_name, eb.display_name AS high_name,
              ${metadataCols}
       FROM links l
       JOIN entities ea ON ea.id = l.entity_low_id
       JOIN entities eb ON eb.id = l.entity_high_id
       LEFT JOIN link_metadata m ON m.link_id = l.id
       ${whereClause}
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT $1`,
      params
    );

    await client.query('COMMIT');

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore ? encodeCursor(page[page.length - 1]) : null;

    res.json({
      items: page.map((r) => ({
        linkId: r.id,
        createdAt: r.created_at,
        entities: [
          { id: r.entity_low_id, name: r.low_name },
          { id: r.entity_high_id, name: r.high_name },
        ],
        ...(includePrivate
          ? { privateNotes: r.private_notes, auditCostCents: r.audit_cost_cents }
          : { metadataUpdatedAt: r.metadata_updated_at }),
      })),
      nextCursor,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[links] query failed', err);
    res.status(500).json({ error: 'QUERY_FAILED', message: 'Could not fetch the directory page.' });
  } finally {
    client.release();
  }
});

module.exports = router;
