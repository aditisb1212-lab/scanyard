// In a real deployment this would decode a verified session/JWT. For this
// exercise the actor's role is passed via header so the DB-layer restriction
// can be demonstrated end-to-end without a full auth system.
const ROLE_TO_DB_ROLE = {
  owner: 'app_owner_role',
  admin: 'app_admin_role',
};

function actorContext(req, res, next) {
  const role = (req.header('x-actor-role') || 'owner').toLowerCase();
  const dbRole = ROLE_TO_DB_ROLE[role];
  if (!dbRole) {
    return res.status(400).json({ error: 'INVALID_ROLE', message: `Unknown role "${role}".` });
  }
  req.actor = { role, dbRole };
  next();
}

module.exports = { actorContext, ROLE_TO_DB_ROLE };
