'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Rewrite `?` placeholders to Postgres `$1..$n`. */
function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS owners (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    semester TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    original_name TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    pages INTEGER,
    downloads INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS notes_created_idx ON notes (created_at)`,
  `CREATE INDEX IF NOT EXISTS notes_subject_idx ON notes (subject)`,
  `CREATE INDEX IF NOT EXISTS sessions_owner_idx ON sessions (owner_id)`,
];

async function createDb({ url, filename }) {
  if (url) {
    const { Pool } = require('pg');
    const needsSsl = /sslmode=require|neon\.tech|supabase\.co/i.test(url);
    const pool = new Pool({
      connectionString: url,
      max: 5,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    });

    const api = {
      kind: 'postgres',
      async query(sql, params = []) {
        const result = await pool.query(toPg(sql), params);
        return { rows: result.rows, rowCount: result.rowCount };
      },
      async all(sql, params = []) {
        return (await api.query(sql, params)).rows;
      },
      async get(sql, params = []) {
        return (await api.query(sql, params)).rows[0] || null;
      },
      async close() {
        await pool.end();
      },
    };
    return api;
  }

  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');

  const api = {
    kind: 'sqlite',
    async query(sql, params = []) {
      const statement = sqlite.prepare(sql);
      const trimmed = sql.trim().toUpperCase();
      const returnsRows = /^(SELECT|PRAGMA|WITH)/.test(trimmed) || /\bRETURNING\b/i.test(sql);
      if (returnsRows) {
        const rows = statement.all(...params);
        return { rows, rowCount: rows.length };
      }
      const info = statement.run(...params);
      return { rows: [], rowCount: Number(info.changes ?? 0) };
    },
    async all(sql, params = []) {
      return (await api.query(sql, params)).rows;
    },
    async get(sql, params = []) {
      return (await api.query(sql, params)).rows[0] || null;
    },
    async close() {
      sqlite.close();
    },
  };
  return api;
}

async function migrate(db) {
  for (const statement of SCHEMA) {
    await db.query(statement);
  }
}

module.exports = { createDb, migrate };
