'use strict';

const { loadEnv } = require('./src/env');
loadEnv();

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const express = require('express');

const { createDb, migrate } = require('./src/db');
const { createStorage } = require('./src/storage');
const { attachSession, ensureOwner } = require('./src/auth');
const { authRoutes } = require('./src/routes/auth');
const { notesRoutes } = require('./src/routes/notes');

const PORT = Number(process.env.PORT) || 4173;
const DATA_DIR = path.resolve(process.env.DATA_DIR || (process.env.VERCEL
  ? path.join(os.tmpdir(), 'notes-vault')
  : path.join(__dirname, 'data')));

function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "img-src 'self' data:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "script-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=5184000; includeSubDomains');
  }
  next();
}

async function createApp() {
  if (process.env.VERCEL && process.env.NODE_ENV === 'production'
      && (!process.env.DATABASE_URL || process.env.STORAGE_DRIVER !== 's3')) {
    throw new Error('Vercel requires DATABASE_URL and STORAGE_DRIVER=s3.');
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });

  const db = await createDb({
    url: process.env.DATABASE_URL,
    filename: path.join(DATA_DIR, 'notes.db'),
  });
  await migrate(db);
  console.log(`[notes] Database: ${db.kind}.`);

  await db.query('DELETE FROM sessions WHERE expires_at < ?', [new Date().toISOString()]);

  await ensureOwner(db, process.env.OWNER_EMAIL, process.env.OWNER_PASSWORD);

  const storage = await createStorage({ dataDir: DATA_DIR });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(express.json({ limit: '256kb' }));
  app.use(attachSession(db));

  app.get('/api/health', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true, db: db.kind, storage: storage.kind });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  app.get('/api/stats', async (_req, res, next) => {
    try {
      const totals = await db.get(
        'SELECT COUNT(*) AS notes, COALESCE(SUM(downloads), 0) AS downloads, COALESCE(SUM(size), 0) AS bytes FROM notes',
      );
      const subjects = await db.get(
        `SELECT COUNT(*) AS count FROM (SELECT DISTINCT subject FROM notes WHERE subject <> '') t`,
      );
      res.json({
        notes: Number(totals.notes),
        downloads: Number(totals.downloads),
        bytes: Number(totals.bytes),
        subjects: Number(subjects.count),
      });
    } catch (error) {
      next(error);
    }
  });

  app.use('/api/auth', authRoutes(db));
  app.use('/api/notes', notesRoutes(db, storage, DATA_DIR));

  app.use(
    express.static(path.join(__dirname, 'public'), {
      extensions: ['html'],
      maxAge: 0,
      setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
      },
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, _next) => {
    let status = Number(error.status) || 500;
    let message = error.message || 'Something went wrong.';

    if (error.code === 'LIMIT_FILE_SIZE') {
      status = 413;
      message = `That file is larger than the ${process.env.MAX_UPLOAD_MB || 100} MB limit.`;
    } else if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      status = 400;
      message = 'Upload one file per note.';
    } else if (status >= 500) {
      console.error('[notes]', error);
      message = 'Something went wrong on our side. Try again.';
    }

    if (req.path.startsWith('/api/')) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type('text/plain').send(message);
  });

  return { app, db };
}

async function main() {
  const { app, db } = await createApp();
  const server = app.listen(PORT, () => {
    console.log(`[notes] Ready on http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module && !process.env.VERCEL) {
  main().catch((error) => {
    console.error('[notes] Failed to start:', error);
    process.exit(1);
  });
} else {
  const handler = express();
  handler.disable('x-powered-by');
  let ready;
  handler.use((req, res, next) => {
    ready ??= createApp().catch((error) => {
      ready = undefined;
      throw error;
    });
    ready.then(({ app }) => app(req, res, next), (error) => {
      console.error('[notes] Failed to initialize:', error);
      res.status(503).json({ error: 'Notes Vault is temporarily unavailable.' });
    });
  });
  module.exports = handler;
}
