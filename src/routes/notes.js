'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { requireOwner, sameOrigin } = require('../auth');

const MAX_UPLOAD_MB = Math.max(1, Number(process.env.MAX_UPLOAD_MB) || 100);
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;

const MAGIC = {
  pdf: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  zip: (b) => b[0] === 0x50 && b[1] === 0x4b && [3, 5, 7].includes(b[2]),
  ole: (b) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0,
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b) =>
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  webp: (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
};

const ALLOWED = {
  '.pdf': { label: 'PDF', mime: 'application/pdf', check: MAGIC.pdf },
  '.doc': { label: 'DOC', mime: 'application/msword', check: (b) => MAGIC.ole(b) || MAGIC.zip(b) },
  '.docx': {
    label: 'DOCX',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    check: MAGIC.zip,
  },
  '.ppt': {
    label: 'PPT',
    mime: 'application/vnd.ms-powerpoint',
    check: (b) => MAGIC.ole(b) || MAGIC.zip(b),
  },
  '.pptx': {
    label: 'PPTX',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    check: MAGIC.zip,
  },
  '.xls': { label: 'XLS', mime: 'application/vnd.ms-excel', check: (b) => MAGIC.ole(b) || MAGIC.zip(b) },
  '.xlsx': {
    label: 'XLSX',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    check: MAGIC.zip,
  },
  '.txt': { label: 'TXT', mime: 'text/plain', check: (b) => !b.includes(0) },
  '.md': { label: 'MD', mime: 'text/markdown', check: (b) => !b.includes(0) },
  '.csv': { label: 'CSV', mime: 'text/csv', check: (b) => !b.includes(0) },
  '.zip': { label: 'ZIP', mime: 'application/zip', check: MAGIC.zip },
  '.jpg': { label: 'JPG', mime: 'image/jpeg', check: MAGIC.jpg },
  '.jpeg': { label: 'JPG', mime: 'image/jpeg', check: MAGIC.jpg },
  '.png': { label: 'PNG', mime: 'image/png', check: MAGIC.png },
  '.webp': { label: 'WEBP', mime: 'image/webp', check: MAGIC.webp },
};

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function cleanText(value, maxLength) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanFilename(name) {
  return String(name || 'notes')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200) || 'notes';
}

function displayName(original) {
  const base = cleanFilename(path.basename(String(original || 'notes')));
  return base;
}

function noteJson(row, storageKind) {
  return {
    id: row.id,
    title: row.title,
    subject: row.subject,
    semester: row.semester,
    description: row.description,
    originalName: row.original_name,
    mime: row.mime,
    size: Number(row.size),
    pages: row.pages === null || row.pages === undefined ? null : Number(row.pages),
    downloads: Number(row.downloads),
    createdAt: row.created_at,
    kind: (path.extname(row.original_name || '').slice(1) || 'FILE').toUpperCase(),
  };
}

function contentDisposition(name) {
  const safe = String(name || 'download')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(String(name || 'download')).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

function notesRoutes(db, storage, dataDir) {
  const router = express.Router();
  const tmpDir = path.join(dataDir, 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  const upload = multer({
    dest: tmpDir,
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 12, parts: 16 },
    fileFilter(_req, file, cb) {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (!ALLOWED[ext]) {
        return cb(httpError(415, `That file type is not allowed (${ext || 'no extension'}).`));
      }
      cb(null, true);
    },
  });

  router.use(sameOrigin);

  /* --------------------------------- public -------------------------------- */

  router.get(
    '/',
    wrap(async (req, res) => {
      const q = cleanText(req.query.q, 100).toLowerCase();
      const subject = cleanText(req.query.subject, 80);
      const semester = cleanText(req.query.semester, 40);
      const sort = String(req.query.sort || 'newest');

      const sorts = {
        newest: 'created_at DESC',
        oldest: 'created_at ASC',
        downloads: 'downloads DESC, created_at DESC',
        az: 'LOWER(title) ASC',
      };
      const order = sorts[sort] || sorts.newest;

      let where = '1 = 1';
      const params = [];
      if (q) {
        const like = `%${q}%`;
        where +=
          ' AND (LOWER(title) LIKE ? OR LOWER(subject) LIKE ? OR LOWER(description) LIKE ? OR LOWER(original_name) LIKE ?)';
        params.push(like, like, like, like);
      }
      if (subject) {
        where += ' AND subject = ?';
        params.push(subject);
      }
      if (semester) {
        where += ' AND semester = ?';
        params.push(semester);
      }

      const rows = await db.all(
        `SELECT id, title, subject, semester, description, original_name, mime, size, pages, downloads, created_at
           FROM notes WHERE ${where} ORDER BY ${order} LIMIT 500`,
        params,
      );
      res.json({ notes: rows.map(noteJson), count: rows.length });
    }),
  );

  router.get(
    '/meta',
    wrap(async (_req, res) => {
      const subjects = await db.all(
        `SELECT subject, COUNT(*) AS count FROM notes WHERE subject <> '' GROUP BY subject ORDER BY LOWER(subject)`,
      );
      const semesters = await db.all(
        `SELECT semester, COUNT(*) AS count FROM notes WHERE semester <> '' GROUP BY semester ORDER BY LOWER(semester)`,
      );
      res.json({
        subjects: subjects.map((r) => ({ name: r.subject, count: Number(r.count) })),
        semesters: semesters.map((r) => ({ name: r.semester, count: Number(r.count) })),
        maxUploadMb: MAX_UPLOAD_MB,
      });
    }),
  );

  router.get(
    '/:id/download',
    wrap(async (req, res) => {
      const row = await db.get('SELECT * FROM notes WHERE id = ?', [req.params.id]);
      if (!row) throw httpError(404, 'That note no longer exists.');

      const file = await storage.open(row.storage_key, req.headers.range);
      await db.query('UPDATE notes SET downloads = downloads + 1 WHERE id = ?', [row.id]);

      res.status(file.partial ? 206 : 200);
      res.setHeader('Content-Type', row.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition(row.original_name));
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
      if (file.contentLength) res.setHeader('Content-Length', String(file.contentLength));
      if (file.contentRange) res.setHeader('Content-Range', file.contentRange);

      file.stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
        else res.destroy();
      });
      file.stream.pipe(res);
    }),
  );

  /* ---------------------------------- owner -------------------------------- */

  router.post(
    '/',
    requireOwner,
    upload.single('file'),
    wrap(async (req, res) => {
      if (!req.file) throw httpError(400, 'Choose a file to upload.');

      const tmpPath = req.file.path;
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      const rule = ALLOWED[ext];
      let savedKey = null;
      try {
        if (!rule) throw httpError(415, 'That file type is not allowed.');

        const handle = await fsp.open(tmpPath, 'r');
        const header = Buffer.alloc(16);
        try {
          await handle.read(header, 0, 16, 0);
        } finally {
          await handle.close();
        }
        if (!rule.check(header)) {
          throw httpError(415, `That file does not look like a real ${rule.label} file.`);
        }

        const title = cleanText(req.body?.title, 140) || path.basename(req.file.originalname, ext).slice(0, 140);
        if (!title) throw httpError(400, 'Give the note a title.');

        const subject = cleanText(req.body?.subject, 80);
        const semester = cleanText(req.body?.semester, 40);
        const description = cleanText(req.body?.description, 600);
        const pagesRaw = Number(req.body?.pages);
        const pages = Number.isInteger(pagesRaw) && pagesRaw > 0 && pagesRaw <= 5000 ? pagesRaw : null;

        const id = crypto.randomUUID();
        const storageKey = `notes/${id}${ext}`;
        await storage.save(storageKey, tmpPath, rule.mime);
        savedKey = storageKey;

        const now = new Date().toISOString();
        await db.query(
          `INSERT INTO notes (id, title, subject, semester, description, original_name, storage_key, mime, size, pages, downloads, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [
            id,
            title,
            subject,
            semester,
            description,
            displayName(req.file.originalname),
            storageKey,
            rule.mime,
            Number(req.file.size),
            pages,
            now,
            now,
          ],
        );

        const row = await db.get('SELECT * FROM notes WHERE id = ?', [id]);
        res.status(201).json({ note: noteJson(row) });
      } catch (error) {
        await fsp.unlink(tmpPath).catch(() => {});
        if (savedKey) await storage.remove(savedKey).catch(() => {});
        throw error;
      }
    }),
  );

  router.patch(
    '/:id',
    requireOwner,
    wrap(async (req, res) => {
      const row = await db.get('SELECT * FROM notes WHERE id = ?', [req.params.id]);
      if (!row) throw httpError(404, 'That note no longer exists.');

      const sets = [];
      const params = [];
      const body = req.body || {};

      if ('title' in body) {
        const title = cleanText(body.title, 140);
        if (!title) throw httpError(400, 'Title cannot be empty.');
        sets.push('title = ?');
        params.push(title);
      }
      if ('subject' in body) {
        sets.push('subject = ?');
        params.push(cleanText(body.subject, 80));
      }
      if ('semester' in body) {
        sets.push('semester = ?');
        params.push(cleanText(body.semester, 40));
      }
      if ('description' in body) {
        sets.push('description = ?');
        params.push(cleanText(body.description, 600));
      }
      if ('pages' in body) {
        const pages = Number(body.pages);
        sets.push('pages = ?');
        params.push(Number.isInteger(pages) && pages > 0 && pages <= 5000 ? pages : null);
      }

      if (!sets.length) throw httpError(400, 'Nothing to update.');

      sets.push('updated_at = ?');
      params.push(new Date().toISOString());
      params.push(row.id);
      await db.query(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`, params);

      const updated = await db.get('SELECT * FROM notes WHERE id = ?', [row.id]);
      res.json({ note: noteJson(updated) });
    }),
  );

  router.delete(
    '/:id',
    requireOwner,
    wrap(async (req, res) => {
      const row = await db.get('SELECT * FROM notes WHERE id = ?', [req.params.id]);
      if (!row) throw httpError(404, 'That note no longer exists.');

      await storage.remove(row.storage_key).catch((error) => {
        console.warn('[notes] Could not remove stored file:', error.message);
      });
      await db.query('DELETE FROM notes WHERE id = ?', [row.id]);
      res.json({ ok: true });
    }),
  );

  return router;
}

module.exports = { notesRoutes, MAX_UPLOAD_BYTES };
