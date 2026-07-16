const express = require('express');
const { pool } = require('../db/pool');
const { verifyToken, TokenError } = require('../lib/tokens');

const router = express.Router();

/**
 * POST /api/state/sync
 * body: { actorToken, targetToken }
 *
 * actorToken  -- opaque token identifying the entity initiating the sync
 *                (e.g. the scanning agent's session token)
 * targetToken -- opaque token scanned from the field (e.g. printed on an
 *                asset's barcode/QR); this is the "entity's reference token"
 *
 * Creates a single bidirectional link row between the two entities.
 * Concurrency safety comes from two layers:
 *   1. A transaction-scoped Postgres advisory lock keyed on the sorted pair,
 *      so two simultaneous requests for the same pair serialize instead of
 *      racing each other.
 *   2. A canonical (low_id, high_id) unique constraint + ON CONFLICT DO
 *      NOTHING as a hard backstop even if the lock were ever bypassed.
 * Both are needed: the lock avoids wasted work/log noise from conflicts,
 * the constraint is what actually guarantees correctness under any topology.
 */
router.post('/sync', async (req, res) => {
  const { actorToken, targetToken } = req.body || {};
  if (!actorToken || !targetToken) {
    return res.status(400).json({ error: 'MISSING_TOKEN', message: 'actorToken and targetToken are both required.' });
  }

  let actorEntityId, targetEntityId;
  try {
    ({ entityId: actorEntityId } = verifyToken(actorToken));
    ({ entityId: targetEntityId } = verifyToken(targetToken));
  } catch (err) {
    if (err instanceof TokenError) {
      const status = err.code === 'EXPIRED' ? 410 : 401;
      return res.status(status).json({ error: err.code, message: err.message });
    }
    throw err;
  }

  if (actorEntityId === targetEntityId) {
    return res.status(422).json({ error: 'SELF_LINK', message: 'An entity cannot link to itself.' });
  }

  const lowId = Math.min(actorEntityId, targetEntityId);
  const highId = Math.max(actorEntityId, targetEntityId);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_owner_role'); // sync always needs full write access

    // Serializes concurrent syncs for this exact pair. Automatically
    // released at COMMIT/ROLLBACK -- no manual unlock required.
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [lowId, highId]);

    const bothEntities = await client.query(
      'SELECT id FROM entities WHERE id = ANY($1::bigint[])',
      [[lowId, highId]]
    );
    if (bothEntities.rows.length !== 2) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'ENTITY_NOT_FOUND', message: 'One or both entities do not exist.' });
    }

    const insertLink = await client.query(
      `INSERT INTO links (entity_low_id, entity_high_id)
       VALUES ($1, $2)
       ON CONFLICT (entity_low_id, entity_high_id) DO NOTHING
       RETURNING id, created_at`,
      [lowId, highId]
    );

    let link;
    let alreadyLinked = false;
    if (insertLink.rows.length === 1) {
      link = insertLink.rows[0];
    } else {
      alreadyLinked = true;
      const existing = await client.query(
        'SELECT id, created_at FROM links WHERE entity_low_id = $1 AND entity_high_id = $2',
        [lowId, highId]
      );
      link = existing.rows[0];
    }

    // Metadata row is created once, lazily, alongside the link.
    await client.query(
      `INSERT INTO link_metadata (link_id, private_notes, audit_cost_cents)
       VALUES ($1, $2, $3)
       ON CONFLICT (link_id) DO NOTHING`,
      [link.id, 'auto-created on sync', 0]
    );

    await client.query('COMMIT');

    return res.status(alreadyLinked ? 200 : 201).json({
      linkId: link.id,
      entities: [lowId, highId],
      createdAt: link.created_at,
      alreadyLinked,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[sync] transaction failed', err);
    return res.status(500).json({ error: 'SYNC_FAILED', message: 'Could not complete the sync transaction.' });
  } finally {
    client.release();
  }
});

module.exports = router;
