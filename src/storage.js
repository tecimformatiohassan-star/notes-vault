'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match) return null;
  const startRaw = match[1];
  const endRaw = match[2];
  if (startRaw === '' && endRaw === '') return null;

  let start;
  let end;
  if (startRaw === '') {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(startRaw);
    end = endRaw === '' ? size - 1 : Math.min(Number(endRaw), size - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { unsatisfiable: true };
  }
  return { start, end };
}

/* --------------------------------- local --------------------------------- */

async function createLocalStorage(root) {
  await fsp.mkdir(root, { recursive: true });

  const fileFor = (key) => path.join(root, path.basename(String(key)));

  return {
    kind: 'local',
    async save(key, tmpPath) {
      const dest = fileFor(key);
      try {
        await fsp.rename(tmpPath, dest);
      } catch (error) {
        if (error.code !== 'EXDEV') throw error;
        await fsp.copyFile(tmpPath, dest);
        await fsp.unlink(tmpPath).catch(() => {});
      }
    },
    async open(key, rangeHeader) {
      const file = fileFor(key);
      const stat = await fsp.stat(file);
      const size = stat.size;
      if (rangeHeader) {
        const range = parseRange(rangeHeader, size);
        if (!range) {
          return { stream: fs.createReadStream(file), size, contentLength: size, partial: false };
        }
        if (range.unsatisfiable) {
          const error = new Error('Range not satisfiable');
          error.status = 416;
          throw error;
        }
        return {
          stream: fs.createReadStream(file, { start: range.start, end: range.end }),
          size,
          contentLength: range.end - range.start + 1,
          contentRange: `bytes ${range.start}-${range.end}/${size}`,
          partial: true,
        };
      }
      return { stream: fs.createReadStream(file), size, contentLength: size, partial: false };
    },
    async remove(key) {
      await fsp.unlink(fileFor(key)).catch(() => {});
    },
    async size() {
      const entries = await fsp.readdir(root).catch(() => []);
      let total = 0;
      for (const entry of entries) {
        const stat = await fsp.stat(path.join(root, entry)).catch(() => null);
        if (stat && stat.isFile()) total += stat.size;
      }
      return total;
    },
  };
}

/* ------------------------------ S3 / R2 / Supabase ----------------------- */

async function createS3Storage(cfg) {
  const {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
  } = require('@aws-sdk/client-s3');

  const client = new S3Client({
    region: cfg.region || 'auto',
    endpoint: cfg.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });

  return {
    kind: 's3',
    async save(key, tmpPath, mime) {
      const stat = await fsp.stat(tmpPath);
      await client.send(
        new PutObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          Body: fs.createReadStream(tmpPath),
          ContentLength: stat.size,
          ContentType: mime || 'application/octet-stream',
        }),
      );
      await fsp.unlink(tmpPath).catch(() => {});
    },
    async open(key, rangeHeader) {
      const input = { Bucket: cfg.bucket, Key: key };
      if (rangeHeader) input.Range = rangeHeader;
      let response;
      try {
        response = await client.send(new GetObjectCommand(input));
      } catch (error) {
        if (error?.$metadata?.httpStatusCode === 416 || error?.name === 'InvalidRange') {
          error.status = 416;
        }
        throw error;
      }
      const size = Number(response.ContentLength || 0);
      return {
        stream: response.Body,
        size,
        contentLength: size,
        contentRange: response.ContentRange || null,
        partial: Boolean(response.ContentRange),
      };
    },
    async remove(key) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
      } catch {
        /* already gone */
      }
    },
    async size() {
      return 0;
    },
  };
}

async function createStorage({ dataDir }) {
  const accountId = process.env.R2_ACCOUNT_ID;
  const s3 = {
    endpoint:
      process.env.S3_ENDPOINT ||
      process.env.R2_ENDPOINT ||
      (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : ''),
    region: process.env.S3_REGION || process.env.R2_REGION || 'auto',
    accessKeyId: process.env.S3_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY,
    bucket: process.env.S3_BUCKET || process.env.R2_BUCKET,
  };

  const ready = Boolean(s3.endpoint && s3.accessKeyId && s3.secretAccessKey && s3.bucket);
  const wantsRemote = ['s3', 'r2'].includes(process.env.STORAGE_DRIVER) || (ready && process.env.STORAGE_DRIVER !== 'local');

  if (wantsRemote) {
    if (!ready) {
      throw new Error(
        'Remote storage selected but S3_ENDPOINT / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY / S3_BUCKET (or the R2_* equivalents) are incomplete.',
      );
    }
    console.log(`[notes] Files: S3-compatible bucket "${s3.bucket}" at ${s3.endpoint}.`);
    return createS3Storage(s3);
  }

  const root = path.join(dataDir, 'uploads');
  console.log(`[notes] Files: local disk at ${root}.`);
  return createLocalStorage(root);
}

module.exports = { createStorage, parseRange };
