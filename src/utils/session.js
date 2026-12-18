const crypto = require('crypto');
const jwt = require('jsonwebtoken');

// Access token sengaja pendek; sesi diperpanjang lewat refresh token yang dirotasi.
const ACCESS_TTL = process.env.JWT_ACCESS_EXPIRES_IN || '1h';
const REFRESH_TTL = process.env.JWT_REFRESH_EXPIRES_IN || '30d';
const MAX_SESSIONS = 10;            // per user; sesi tertua dibuang
const ROTATION_GRACE_MS = 60 * 1000; // dua tab yang refresh bersamaan tidak saling mengeluarkan

const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

const signAccess = (userId, sid) => jwt.sign({ id: userId, sid }, process.env.JWT_SECRET, { expiresIn: ACCESS_TTL });
const signRefresh = (userId, sid) => {
  const token = jwt.sign({ id: userId, sid, jti: crypto.randomBytes(8).toString('hex') },
    process.env.JWT_REFRESH_SECRET, { expiresIn: REFRESH_TTL });
  return { token, hash: hashToken(token), expiresAt: new Date(jwt.decode(token).exp * 1000) };
};

/** Buat sesi baru di dokumen user (belum disimpan). Mengembalikan pasangan token. */
const startSession = (user, userAgent = '') => {
  const sid = crypto.randomUUID();
  const refresh = signRefresh(user._id, sid);
  const now = new Date();
  const alive = (user.sessions || []).filter(s => s.expiresAt > now);
  alive.push({ sid, tokenHash: refresh.hash, userAgent: String(userAgent).slice(0, 200), createdAt: now, expiresAt: refresh.expiresAt });
  user.sessions = alive.slice(-MAX_SESSIONS);
  return { token: signAccess(user._id, sid), refreshToken: refresh.token };
};

module.exports = { hashToken, signAccess, signRefresh, startSession, ROTATION_GRACE_MS };
