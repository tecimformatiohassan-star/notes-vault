'use strict';

const crypto = require('node:crypto');

const SESSION_COOKIE = 'notes_sid';
const SESSION_DAYS = 7;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

/* ------------------------------- passwords ------------------------------- */

function scrypt(password, salt, keylen = 64) {
  return crypto.scryptSync(password, salt, keylen, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = scrypt(password, salt);
  return `scrypt$16384$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltB64, keyB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(keyB64, 'base64');
    const actual = crypto.scryptSync(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/* -------------------------------- sessions ------------------------------- */

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function createSession(db, ownerId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_MS);
  await db.query(
    'INSERT INTO sessions (token_hash, owner_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    [tokenHash(token), ownerId, now.toISOString(), expires.toISOString()],
  );
  return { token, expiresAt: expires };
}

async function destroySession(db, token) {
  if (!token) return;
  await db.query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash(token)]);
}

async function ownerForToken(db, token) {
  if (!token) return null;
  const row = await db.get(
    `SELECT o.id, o.email, s.expires_at
       FROM sessions s JOIN owners o ON o.id = s.owner_id
      WHERE s.token_hash = ?`,
    [tokenHash(token)],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await destroySession(db, token);
    return null;
  }
  return { id: row.id, email: row.email };
}

/* --------------------------------- cookies ------------------------------- */

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    out[name] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

function isSecureRequest(req) {
  if (process.env.COOKIE_SECURE === '0') return false;
  if (process.env.COOKIE_SECURE === '1') return true;
  if (process.env.NODE_ENV === 'production') return true;
  // Behind a TLS-terminating proxy (Render, Cloudflare Tunnel) the browser is on
  // https even though this process sees plain http, so upgrade the cookie then.
  if (req && (req.secure || req.headers['x-forwarded-proto'] === 'https')) return true;
  return false;
}

function sessionCookie(token, maxAgeSeconds, req) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequest()) parts.push('Secure');
  return parts.join('; ');
}

const CLEAR_COOKIE = `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

/* -------------------------------- middleware ----------------------------- */

function attachSession(db) {
  return async function sessionMiddleware(req, _res, next) {
    try {
      const token = parseCookies(req.headers.cookie || '')[SESSION_COOKIE];
      req.sessionToken = token || null;
      req.owner = await ownerForToken(db, token);
    } catch (error) {
      req.owner = null;
    }
    next();
  };
}

function requireOwner(req, res, next) {
  if (!req.owner) {
    return res.status(401).json({ error: 'Sign in as the owner to do that.' });
  }
  next();
}

/**
 * CSRF defence for state-changing requests: the browser must not report a
 * cross-site context, and any Origin header must match the site.
 */
function sameOrigin(req, res, next) {
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (!mutating) return next();

  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
    return res.status(403).json({ error: 'Cross-site request blocked.' });
  }
  const origin = req.get('origin');
  if (origin) {
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      return res.status(403).json({ error: 'Bad origin.' });
    }
    if (originHost !== req.get('host')) {
      return res.status(403).json({ error: 'Cross-site request blocked.' });
    }
  }
  next();
}

/* ---------------------------------- owner -------------------------------- */

async function ensureOwner(db, email, password) {
  const existing = await db.get('SELECT COUNT(*) AS count FROM owners');
  if (Number(existing.count) > 0) return { created: false };

  if (!email || !password) {
    console.warn(
      '[notes] No owner account configured. Set OWNER_EMAIL and OWNER_PASSWORD to create one.',
    );
    return { created: false };
  }
  if (String(password).length < 8) {
    console.warn('[notes] OWNER_PASSWORD must be at least 8 characters — owner not created.');
    return { created: false };
  }

  await db.query('INSERT INTO owners (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', [
    crypto.randomUUID(),
    String(email).trim().toLowerCase(),
    hashPassword(String(password)),
    new Date().toISOString(),
  ]);
  console.log(`[notes] Owner account created for ${email}.`);
  return { created: true };
}

/* ------------------------------- rate limit ------------------------------ */

function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return function limit(key) {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return { ok: true, retryAfter: 0 };
    }
    entry.count += 1;
    if (entry.count > max) {
      return { ok: false, retryAfter: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { ok: true, retryAfter: 0 };
  };
}

// Verified against when the email does not exist, so timing stays comparable.
const DUMMY_HASH = hashPassword(crypto.randomBytes(18).toString('hex'));

module.exports = {
  SESSION_COOKIE,
  SESSION_MS,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  ownerForToken,
  parseCookies,
  sessionCookie,
  CLEAR_COOKIE,
  attachSession,
  requireOwner,
  sameOrigin,
  ensureOwner,
  createRateLimiter,
  DUMMY_HASH,
};
