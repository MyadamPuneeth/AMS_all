import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream, appendFileSync, closeSync, existsSync, openSync, readSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const magic = Buffer.from('AMSBACKUP1');
const headerSize = magic.length + 16 + 12;
const executable = name => process.env.PG_BIN ? join(process.env.PG_BIN, name + (process.platform === 'win32' ? '.exe' : '')) : name;

function password() {
  if ((process.env.BACKUP_PASSWORD || '').length < 20) throw new Error('Set BACKUP_PASSWORD to a separate passphrase of at least 20 characters.');
  return process.env.BACKUP_PASSWORD;
}

function connection(value, restore = false) {
  let url;
  try { url = new URL(value || ''); } catch { throw new Error('A valid PostgreSQL owner connection is required.'); }
  if (url.protocol !== 'postgresql:' || !url.hostname || !url.username || !url.pathname.slice(1)) throw new Error('A PostgreSQL owner connection is required.');
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!local && url.searchParams.get('sslmode') !== 'verify-full') throw new Error('Remote backup connections require sslmode=verify-full.');
  if (restore && (!local || !/^ams_restore_[a-z0-9_]+$/.test(url.pathname.slice(1)))) throw new Error('Restore is restricted to a local empty database named ams_restore_*.');
  return { ...process.env, PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGSSLMODE: local ? 'disable' : 'verify-full' };
}

function decryption(file) {
  const size = statSync(file).size;
  if (size <= headerSize + 16) throw new Error('Invalid backup file.');
  const fd = openSync(file, 'r'), header = Buffer.alloc(headerSize), tag = Buffer.alloc(16);
  try { readSync(fd, header, 0, headerSize, 0); readSync(fd, tag, 0, 16, size - 16); } finally { closeSync(fd); }
  if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Invalid backup format.');
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(password(), header.subarray(magic.length, magic.length + 16), 32), header.subarray(magic.length + 16));
  decipher.setAAD(header); decipher.setAuthTag(tag);
  return { input: createReadStream(file, { start: headerSize, end: size - 17 }), decipher };
}

export async function verifyBackup(file) {
  const { input, decipher } = decryption(file);
  // Authenticate the complete archive before pg_restore can perform any writes.
  await pipeline(input, decipher, new Writable({ write(chunk, encoding, callback) { callback(); } }));
}

export async function backup(file, url) {
  const env = connection(url), salt = randomBytes(16), iv = randomBytes(12);
  const header = Buffer.concat([magic, salt, iv]);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(password(), salt, 32), iv);
  cipher.setAAD(header);
  if (existsSync(file) || existsSync(file + '.part')) throw new Error('Backup destination already exists.');
  const output = createWriteStream(file + '.part', { flags: 'wx', mode: 0o600 });
  output.write(header);
  const child = spawn(executable('pg_dump'), ['--format=custom', '--no-owner', '--no-password'], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const results = await Promise.all([pipeline(child.stdout, cipher, output), once(child, 'exit')]);
    if (results[1][0] !== 0) throw new Error('pg_dump failed; check client version, owner connection and firewall.');
    appendFileSync(file + '.part', cipher.getAuthTag());
    await verifyBackup(file + '.part');
    renameSync(file + '.part', file);
  } finally {
    if (child.exitCode === null) child.kill();
    if (existsSync(file + '.part')) rmSync(file + '.part');
  }
}

export async function restore(file, url) {
  await verifyBackup(file);
  const env = connection(url, true);
  const client = new pg.Client({ host: env.PGHOST, port: Number(env.PGPORT), user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE, ssl: false });
  await client.connect();
  try {
    if ((await client.query("SELECT 1 FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') LIMIT 1")).rowCount) throw new Error('Restore target must be empty.');
  } finally { await client.end(); }
  const { input, decipher } = decryption(file);
  const child = spawn(executable('pg_restore'), ['--exit-on-error', '--single-transaction', '--no-owner', '--no-password', '--dbname', env.PGDATABASE], { env, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  try {
    const results = await Promise.all([pipeline(input, decipher, child.stdin), once(child, 'exit')]);
    if (results[1][0] !== 0) throw new Error('pg_restore failed; ensure ams_app exists and the client version matches the server.');
  } finally { if (child.exitCode === null) child.kill(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, filename] = process.argv.slice(2);
  if (!filename || !['backup', 'verify', 'restore'].includes(command)) throw new Error('Usage: node runtime/scripts/backup.mjs backup|verify|restore FILE');
  if (command === 'backup') await backup(filename, process.env.BACKUP_DATABASE_URL);
  if (command === 'verify') await verifyBackup(filename);
  if (command === 'restore') await restore(filename, process.env.RESTORE_DATABASE_URL);
  console.log(`Encrypted backup ${command} completed.`);
}
