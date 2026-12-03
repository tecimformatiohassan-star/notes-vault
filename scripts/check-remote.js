#!/usr/bin/env node
/**
 * Verify the production database and bucket from this machine.
 *
 *   node scripts/check-remote.js
 *
 * Reads the variables from the environment (load .env.production with
 * `node --env-file=.env.production scripts/check-remote.js`). Creates nothing
 * except a temporary object in the bucket, which is removed again.
 */
'use strict';

const { Client } = require('pg');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

async function checkDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.log('db:     skipped (no DATABASE_URL)');
    return;
  }
  const client = new Client({
    connectionString: url,
    ssl: /supabase\.co|neon\.tech|sslmode=require/i.test(url) ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  const { rows } = await client.query('SELECT version() AS version, current_database() AS db');
  console.log(`db:     ok — ${rows[0].db} / ${rows[0].version.split(',')[0]}`);
  await client.end();
}

async function checkStorage() {
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  if (!endpoint || !bucket) {
    console.log('bucket: skipped (no S3_ENDPOINT / S3_BUCKET)');
    return;
  }
  const client = new S3Client({
    region: process.env.S3_REGION || 'auto',
    endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    },
  });
  const key = `healthcheck-${Date.now()}.txt`;
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'ok', ContentType: 'text/plain' }));
  const got = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const body = await got.Body.transformToString();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  console.log(`bucket: ok — ${bucket} (read back "${body}")`);
}

(async () => {
  await checkDb();
  await checkStorage();
})().catch((error) => {
  console.error(`failed: ${error.message}`);
  process.exit(1);
});
