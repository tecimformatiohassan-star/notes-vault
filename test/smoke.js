'use strict';

/**
 * End-to-end smoke test. Boots its own server on a throwaway port with a
 * temporary data directory, then proves the whole owner/public flow works.
 *
 *   npm test
 */

const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PORT = 4199;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(ROOT, '.tmp-test');
const EMAIL = 'test-owner@example.com';
const PASSWORD = 'smoke-test-123';

let cookie = '';
let server;

function log(step) {
  console.log(`  ✓ ${step}`);
}

async function call(route, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  }

  const response = await fetch(BASE + route, { ...options, headers, redirect: 'manual' });
  const setCookie = response.headers.getSetCookie?.() || [];
  const session = setCookie.find((value) => value.startsWith('notes_sid='));
  if (session) cookie = session.split(';')[0];

  return response;
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Server did not start in time.');
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });

  server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR,
      OWNER_EMAIL: EMAIL,
      OWNER_PASSWORD: PASSWORD,
      STORAGE_DRIVER: 'local',
      DATABASE_URL: '',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let bootLog = '';
  server.stdout.on('data', (chunk) => {
    bootLog += chunk;
  });
  server.stderr.on('data', (chunk) => {
    bootLog += chunk;
  });

  try {
    await waitForServer();

    const health = await call('/api/health');
    assert.equal(health.status, 200, 'health check');
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    log('health check');

    const page = await call('/');
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Notes that/);
    log('public page renders');

    const anonymousUpload = await call('/api/notes', { method: 'POST', body: new FormData() });
    assert.equal(anonymousUpload.status, 401, 'anon upload is blocked');
    log('anonymous upload blocked (401)');

    const badLogin = await call('/api/auth/login', {
      method: 'POST',
      body: { email: EMAIL, password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);
    log('wrong password rejected (401)');

    const login = await call('/api/auth/login', {
      method: 'POST',
      body: { email: EMAIL, password: PASSWORD },
    });
    assert.equal(login.status, 200, 'login succeeds');
    assert.ok(cookie.startsWith('notes_sid='), 'session cookie set');
    log('owner login + session cookie');

    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
    );

    const form = new FormData();
    form.append('title', 'Unit 3 — Thermodynamics');
    form.append('subject', 'Physics');
    form.append('semester', 'Semester 3');
    form.append('description', 'Formula sheet and worked examples.');
    form.append('pages', '12');
    form.append('file', new Blob([pdf], { type: 'application/pdf' }), 'thermo-notes.pdf');

    const upload = await call('/api/notes', { method: 'POST', body: form });
    assert.equal(upload.status, 201, 'upload succeeds');
    const created = (await upload.json()).note;
    assert.equal(created.title, 'Unit 3 — Thermodynamics');
    assert.equal(created.kind, 'PDF');
    assert.ok(created.id);
    log('owner upload creates a note');

    const list = await call('/api/notes?q=thermo');
    const listed = await list.json();
    assert.equal(listed.notes.length, 1);
    assert.equal(listed.notes[0].id, created.id);
    log('search finds the note');

    const meta = await (await call('/api/notes/meta')).json();
    assert.ok(meta.subjects.some((subject) => subject.name === 'Physics'));
    log('subjects metadata updates');

    const download = await call(`/api/notes/${created.id}/download`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /thermo-notes\.pdf/);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    log('public download streams the file');

    const ranged = await call(`/api/notes/${created.id}/download`, {
      headers: { range: 'bytes=0-3' },
    });
    assert.equal(ranged.status, 206, 'range request');
    assert.equal(ranged.headers.get('content-range'), `bytes 0-3/${bytes.length}`);
    assert.equal(Buffer.from(await ranged.arrayBuffer()).toString(), '%PDF');
    log('range requests work (206)');

    const patch = await call(`/api/notes/${created.id}`, {
      method: 'PATCH',
      body: { title: 'Thermodynamics — full unit', pages: 14 },
    });
    assert.equal(patch.status, 200);
    const patched = (await patch.json()).note;
    assert.equal(patched.title, 'Thermodynamics — full unit');
    assert.equal(patched.pages, 14);
    log('editing a note works');

    const forged = await call('/api/notes', {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
      body: new FormData(),
    });
    assert.equal(forged.status, 403, 'cross-site request blocked');
    log('cross-site upload blocked (403)');

    const removed = await call(`/api/notes/${created.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const gone = await call(`/api/notes/${created.id}/download`);
    assert.equal(gone.status, 404);
    log('delete removes note + file');

    const logout = await call('/api/auth/logout', { method: 'POST' });
    assert.equal(logout.status, 200);
    const me = await (await call('/api/auth/me')).json();
    assert.equal(me.owner, null);
    log('logout clears the session');

    const afterLogout = await call('/api/notes', { method: 'POST', body: new FormData() });
    assert.equal(afterLogout.status, 401);
    log('uploads blocked after logout');

    console.log('\nAll smoke tests passed.\n');
  } catch (error) {
    console.error('\nSmoke test failed:\n', error);
    if (bootLog) console.error('\nServer output:\n' + bootLog);
    process.exitCode = 1;
  } finally {
    await new Promise((resolve) => {
      if (!server || server.exitCode !== null) return resolve();
      server.once('exit', resolve);
      server.kill();
      setTimeout(resolve, 3000);
    });
    try {
      fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      /* Windows sometimes holds the SQLite handle briefly; leftover temp dir is harmless. */
    }
  }
}

main();
