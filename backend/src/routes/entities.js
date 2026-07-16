const express = require('express');
const { pool } = require('../db/pool');
const { mintToken } = require('../lib/tokens');

const router = express.Router();

/**
 * GET /api/state/entities/demo-tokens
 * DEMO/DEV ONLY. In production, an entity's token is generated at the point
 * the physical barcode/QR is issued (e.g. at asset registration time) and
 * printed directly onto the tag -- it is never minted on demand from a
 * public listing endpoint like this one.
 */
router.get('/entities/demo-tokens', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT id, external_code, kind, display_name FROM entities ORDER BY id LIMIT 25`
  );
  res.json({
    items: rows.map((r) => ({
      id: r.id,
      externalCode: r.external_code,
      kind: r.kind,
      displayName: r.display_name,
      token: mintToken(r.id),
    })),
  });
});

module.exports = router;
