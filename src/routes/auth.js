'use strict';

const express = require('express');
const {
  createSession,
  destroySession,
  verifyPassword,
  hashPassword,
  sessionCookie,
  CLEAR_COOKIE,
  createRateLimiter,
  requireOwner,
  sameOrigin,
  SESSION_MS,
  DUMMY_HASH,
} = require('../auth');

function authRoutes(db) {
  const router = express.Router();
  const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 5 });

  router.post('/login', sameOrigin, async (req, res, next) => {
    try {
      const gate = loginLimiter(req.ip || 'unknown');
      if (!gate.ok) {
        res.setHeader('Retry-After', String(gate.retryAfter));
        return res
          .status(429)
          .json({ error: `Too many attempts. Try again in ${Math.ceil(gate.retryAfter / 60)} min.` });
      }

      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');
      if (!email || !password) {
        return res.status(400).json({ error: 'Enter your email and password.' });
      }
      if (password.length > 300) {
        return res.status(400).json({ error: 'That password is too long.' });
      }

      const owner = await db.get('SELECT id, email, password_hash FROM owners WHERE email = ?', [
        email,
      ]);
      const valid = owner
        ? verifyPassword(password, owner.password_hash)
        : (verifyPassword(password, DUMMY_HASH), false);

      if (!valid) {
        return res.status(401).json({ error: 'Wrong email or password.' });
      }

      const { token } = await createSession(db, owner.id);
      res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_MS / 1000), req));
      res.json({ owner: { email: owner.email } });
    } catch (error) {
      next(error);
    }
  });

  router.post('/logout', sameOrigin, async (req, res, next) => {
    try {
      await destroySession(db, req.sessionToken);
      res.setHeader('Set-Cookie', CLEAR_COOKIE);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/me', (req, res) => {
    res.json({ owner: req.owner ? { email: req.owner.email } : null });
  });

  router.post('/password', requireOwner, sameOrigin, async (req, res, next) => {
    try {
      const current = String(req.body?.currentPassword || '');
      const next_ = String(req.body?.newPassword || '');
      if (next_.length < 8) {
        return res.status(400).json({ error: 'New password must be at least 8 characters.' });
      }
      if (next_.length > 300) {
        return res.status(400).json({ error: 'That password is too long.' });
      }

      const owner = await db.get('SELECT password_hash FROM owners WHERE id = ?', [req.owner.id]);
      if (!owner || !verifyPassword(current, owner.password_hash)) {
        return res.status(401).json({ error: 'Current password is incorrect.' });
      }

      await db.query('UPDATE owners SET password_hash = ? WHERE id = ?', [
        hashPassword(next_),
        req.owner.id,
      ]);
      // Sign out every other device.
      await db.query('DELETE FROM sessions WHERE owner_id = ?', [req.owner.id]);
      const { token } = await createSession(db, req.owner.id);
      res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_MS / 1000), req));
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { authRoutes };
