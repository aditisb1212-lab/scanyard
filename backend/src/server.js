require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { actorContext } = require('./middleware/auth');
const syncRouter = require('./routes/sync');
const linksRouter = require('./routes/links');
const entitiesRouter = require('./routes/entities');
const { pool } = require('./db/pool');

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected' });
  } catch (err) {
    res.status(503).json({ status: 'degraded', db: 'unreachable' });
  }
});

app.use('/api/state', actorContext, syncRouter);
app.use('/api/state', actorContext, linksRouter);
app.use('/api/state', entitiesRouter);

// Central error handler -- keeps stack traces out of responses.
app.use((err, _req, res, _next) => {
  console.error('[unhandled]', err);
  res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Something went wrong.' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`ScanYard backend listening on http://localhost:${PORT}`);
});

module.exports = app;
