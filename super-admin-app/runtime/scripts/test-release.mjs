import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer, request as secureRequest } from 'node:https';
import { request as proxyRequest } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import pg from 'pg';
import { bootstrapPlatformOwner, migrate } from './database.mjs';
import { backup, restore, verifyBackup } from './backup.mjs';

// Isolated PostgreSQL 17 matches the planned Azure version. Never uses .env.
async function run(file, args, options) {
  const child = spawn(file, args, { ...options, stdio: 'ignore' });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${file} failed with exit code ${code}.`);
}
const executable = name => process.env.PG_BIN ? join(process.env.PG_BIN, name + (process.platform === 'win32' ? '.exe' : '')) : name;
async function freePort() {
  const probe = createPortProbe();
  probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(done => probe.close(done));
  return port;
}
const directory = resolve(`.local/release-check-${Date.now()}`);
mkdirSync(directory, { recursive: true });
const data = join(directory, 'postgres'), port = await freePort();
const adminURL = `postgresql://postgres@127.0.0.1:${port}/ams`;
const restoreURL = `postgresql://postgres@127.0.0.1:${port}/ams_restore_check`;
const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres', PGDATABASE: 'postgres', PGSSLMODE: 'disable' };
delete env.PGPASSWORD;
process.env.NODE_ENV = 'test';
process.env.BACKUP_PASSWORD = 'test-backup-passphrase-not-for-production';
await run(executable('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--encoding=UTF8', '--locale=C'], { windowsHide: true, env });
const opensslConfig = join(directory, 'openssl.cnf');
writeFileSync(opensslConfig, '[req]\ndistinguished_name=dn\n[dn]\n');
await run(process.env.OPENSSL_BIN || 'openssl', ['req', '-config', opensslConfig, '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(data, 'server.key'), '-out', join(data, 'server.crt')], { windowsHide: true, env });
let started = false;
try {
  await run(executable('pg_ctl'), ['-D', data, '-l', join(directory, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c ssl=on`, '-w', 'start'], { windowsHide: true, env });
  started = true;
  const owner = new pg.Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` });
  await owner.connect();
  try {
    await owner.query('CREATE DATABASE ams'); await owner.query('CREATE DATABASE ams_restore_check');
  } finally { await owner.end(); }
  const migrationEnv = { ...process.env, NODE_ENV: 'production', MIGRATION_DATABASE_URL: adminURL + '?sslmode=verify-full',
    APP_DATABASE_PASSWORD: 'test-only-runtime-password-of-32-characters', PGSSLROOTCERT: join(data, 'server.crt'),
    PLATFORM_OWNER_USERNAME: 'release.owner', PLATFORM_OWNER_PASSWORD: 'local-release-test-password', PLATFORM_OWNER_NAME: 'Release owner' };
  await run(process.execPath, ['runtime/scripts/provision-production-database.mjs'], { windowsHide: true, env: migrationEnv });
  await run(process.execPath, ['runtime/scripts/provision-production-database.mjs'], { windowsHide: true, env: migrationEnv });
  await migrate(adminURL); await migrate(adminURL);
  process.env.PLATFORM_OWNER_USERNAME = 'release.owner'; process.env.PLATFORM_OWNER_PASSWORD = 'local-release-test-password'; process.env.PLATFORM_OWNER_NAME = 'Release owner';
  await bootstrapPlatformOwner(adminURL);
  delete process.env.PLATFORM_OWNER_USERNAME; delete process.env.PLATFORM_OWNER_PASSWORD; delete process.env.PLATFORM_OWNER_NAME;
  await bootstrapPlatformOwner(adminURL);
  const source = new pg.Client({ connectionString: adminURL }); await source.connect();
  try {
    assert.equal((await source.query('SELECT count(*) AS count FROM "Academy"')).rows[0].count, '0');
    assert.equal((await source.query('SELECT count(*) AS count FROM "PlatformOwner"')).rows[0].count, '1');
    await source.query("INSERT INTO \"Academy\" (id,name,slug) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Recovery test','recovery-test')");
    await source.query("INSERT INTO \"Branch\" (id,\"academyId\",name,city,address) VALUES ('a1111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Recovery branch','Hyderabad','Test only')");
  } finally { await source.end(); }
  const file = join(directory, 'database.amsbackup');
  await backup(file, adminURL); await verifyBackup(file);
  const bytes = readFileSync(file); bytes[bytes.length - 1] ^= 1;
  const damaged = join(directory, 'damaged.amsbackup'); writeFileSync(damaged, bytes);
  await assert.rejects(restore(damaged, restoreURL));
  process.env.BACKUP_PASSWORD = 'incorrect-backup-passphrase';
  await assert.rejects(verifyBackup(file));
  process.env.BACKUP_PASSWORD = 'test-backup-passphrase-not-for-production';
  await assert.rejects(backup(join(directory, 'invalid.amsbackup'), 'invalid-url-containing-a-secret'), error => !String(error).includes('containing-a-secret'));
  await restore(file, restoreURL);
  await assert.rejects(restore(file, restoreURL), /must be empty/);
  await assert.rejects(restore(file, 'postgresql://postgres@127.0.0.1/ams'), /ams_restore_/);
  await migrate(restoreURL);
  const restored = new pg.Client({ connectionString: restoreURL }); await restored.connect();
  try {
    assert.equal((await restored.query('SELECT name FROM "Academy"')).rows[0].name, 'Recovery test');
    assert.equal((await restored.query('SELECT count(*) AS count FROM "PlatformOwner"')).rows[0].count, '1');
    assert.ok(Number((await restored.query('SELECT count(*) AS count FROM public.ams_migrations')).rows[0].count) > 0);
  } finally { await restored.end(); }
  const restricted = new pg.Client({ connectionString: `postgresql://ams_app@127.0.0.1:${port}/ams_restore_check` }); await restricted.connect();
  try {
    const role = (await restricted.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
    assert.equal(role.rolsuper, false); assert.equal(role.rolbypassrls, false);
    assert.equal((await restricted.query('SELECT * FROM "Branch"')).rowCount, 0);
  } finally { await restricted.end(); }
  const apiPort = await freePort(), httpsPort = await freePort();
  const origin = `https://127.0.0.1:${httpsPort}`, cert = readFileSync(join(data, 'server.crt'));
  const apiEnv = { ...process.env, NODE_ENV: 'production', DEV_AUTH: 'false',
    DATABASE_URL: `postgresql://ams_app@127.0.0.1:${port}/ams?sslmode=verify-full`, PGSSLROOTCERT: join(data, 'server.crt'),
    PLATFORM_SESSION_SECRET: 'release-test-session-secret-of-32-characters', CREDENTIAL_HANDOFF_KEY: 'release-test-handoff-key-of-32-characters',
    WEB_ORIGINS: `${origin},https://user.example,https://mobile.example`, USER_APP_ORIGIN: 'https://user.example', MOBILE_APP_ORIGIN: 'https://mobile.example', PLATFORM_APP_ORIGIN: origin,
    SMTP_HOST: 'smtp.gmail.com', SMTP_USERNAME: 'test@example.com', SMTP_FROM: 'test@example.com', SMTP_PASSWORD: 'test-only-unused-app-password',
    FRONTEND_DIST: resolve('dist'), PORT: String(apiPort), PYTHONPATH: resolve('runtime/api') };
  for (const key of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'MIGRATION_DATABASE_URL', 'PLATFORM_OWNER_PASSWORD']) delete apiEnv[key];
  const python = process.platform === 'win32' ? resolve('runtime/api/.venv/Scripts/python.exe') : resolve('runtime/api/.venv/bin/python');
  const api = spawn(python, ['-m', 'ams_api'], { env: apiEnv, windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'] });
  const proxy = createServer({ cert, key: readFileSync(join(data, 'server.key')) }, (incoming, outgoing) => {
    const upstream = proxyRequest({ host: '127.0.0.1', port: apiPort, path: incoming.url, method: incoming.method, headers: incoming.headers }, response => {
      outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing);
    });
    upstream.on('error', () => { outgoing.writeHead(502); outgoing.end(); });
    incoming.pipe(upstream);
  });
  async function httpsCall(path, method = 'GET', body, headers = {}) {
    return await new Promise((done, reject) => {
      const request = secureRequest(origin + path, { ca: cert, method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } }, response => {
        const chunks = []; response.on('data', data => chunks.push(data)); response.on('end', () => done({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString() }));
      });
      request.on('error', reject); request.end(body ? JSON.stringify(body) : undefined);
    });
  }
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (api.exitCode !== null) throw new Error('Production API exited before readiness.');
      try { ready = (await fetch(`http://127.0.0.1:${apiPort}/api/health`)).ok; } catch {}
      if (ready) break;
      await new Promise(done => setTimeout(done, 100));
    }
    assert.ok(ready, 'Production API must start with real verified database TLS.');
    const listening = once(proxy, 'listening'); proxy.listen(httpsPort, '127.0.0.1'); await listening;
    assert.equal((await httpsCall('/api/health')).status, 200);
    assert.equal((await httpsCall('/athletes')).status, 200);
    assert.equal((await httpsCall('/api/missing')).status, 404);
    assert.equal((await httpsCall('/api/docs')).status, 404);
    assert.equal((await httpsCall('/api/me', 'GET', undefined, { Authorization: 'Bearer forged' })).status, 401);
    const credentials = { username: 'release.owner', password: 'local-release-test-password' };
    assert.equal((await httpsCall('/api/platform/auth/sign-in', 'POST', credentials, { Origin: 'https://evil.example' })).status, 403);
    const signedIn = await httpsCall('/api/platform/auth/sign-in', 'POST', credentials, { Origin: origin });
    assert.equal(signedIn.status, 204);
    const cookie = signedIn.headers['set-cookie'].find(value => value.startsWith('ams_platform_session='));
    assert.ok(cookie.includes('Secure') && cookie.includes('HttpOnly') && cookie.includes('SameSite=strict'));
    const academies = await httpsCall('/api/platform/academies', 'GET', undefined, { Cookie: cookie.split(';')[0] });
    assert.equal(academies.status, 200); assert.equal(JSON.parse(academies.text)[0].name, 'Recovery test');
  } finally {
    if (proxy.listening) await new Promise(done => proxy.close(done));
    if (api.exitCode === null) { api.kill(); await once(api, 'exit'); }
  }
  console.log('Release checks passed: fresh migrations, owner bootstrap, encrypted backup/recovery, restored RLS, real production startup with verified database TLS, HTTPS sign-in and secure cookies. No emails sent.');
} finally {
  if (started) await run(executable('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { windowsHide: true, env });
}
