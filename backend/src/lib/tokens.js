const crypto = require('crypto');

const SECRET = process.env.TOKEN_SECRET || 'dev-secret-change-me';
const DEFAULT_TTL_SECONDS = 15 * 60; // 15 minutes

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}
function fromB64url(input) {
  return Buffer.from(input, 'base64url').toString('utf8');
}

function sign(payloadStr) {
  return crypto.createHmac('sha256', SECRET).update(payloadStr).digest('base64url');
}

/**
 * Mints an opaque reference token for an entity.
 * Format is deliberately NOT a recognizable JWT: a single base64url blob,
 * a literal dot, then the signature. Callers only ever see an opaque string.
 */
function mintToken(entityId, ttlSeconds = DEFAULT_TTL_SECONDS) {
  // pg returns BIGINT/BIGSERIAL columns as strings (to avoid silent precision
  // loss above 2^53). Entity ids in this demo are well within safe-integer
  // range, so we normalize to a JS number here at the boundary.
  const payload = JSON.stringify({
    eid: Number(entityId),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    nonce: crypto.randomBytes(6).toString('hex'),
  });
  const encodedPayload = b64url(payload);
  const signature = sign(encodedPayload);
  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies signature + expiry. Returns { entityId } on success, throws a
 * TokenError with a machine-readable `code` on failure so routes can map
 * it to the right HTTP status without string-matching messages.
 */
function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) {
    throw new TokenError('MALFORMED', 'Token is malformed.');
  }
  const lastDot = token.lastIndexOf('.');
  const encodedPayload = token.slice(0, lastDot);
  const signature = token.slice(lastDot + 1);

  const expected = sign(encodedPayload);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new TokenError('BAD_SIGNATURE', 'Token signature is invalid.');
  }

  let payload;
  try {
    payload = JSON.parse(fromB64url(encodedPayload));
  } catch {
    throw new TokenError('MALFORMED', 'Token payload could not be parsed.');
  }

  if (typeof payload.exp !== 'number' || Math.floor(Date.now() / 1000) > payload.exp) {
    throw new TokenError('EXPIRED', 'Token has expired.');
  }
  if (typeof payload.eid !== 'number') {
    throw new TokenError('MALFORMED', 'Token payload missing entity id.');
  }
  return { entityId: payload.eid };
}

class TokenError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

module.exports = { mintToken, verifyToken, TokenError };
