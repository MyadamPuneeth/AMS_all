import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { backup, verifyBackup } from '../runtime/scripts/backup.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const privateDir = resolve(root, '.local/demo');
const configFile = resolve(privateDir, 'config.json');
const stateFile = resolve(privateDir, 'state.json');
const script = fileURLToPath(import.meta.url);
const portals = [
  { name: 'Academy', app: 'user-app', port: 8311 },
  { name: 'Platform', app: 'super-admin-app', port: 8312 },
  { name: 'Mobile', app: 'mobile-app', port: 8313 },
];
const sleep = ms => new Promise(done => setTimeout(done, ms));
const load = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, data) => {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(temporary, file);
};

async function run(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, windowsHide: true, stdio: 'inherit', ...options });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${command.split(/[\\/]/).at(-1)} failed (${code}).`);
}
function environment() { return parseEnv(readFileSync(resolve(root, '.env'), 'utf8')); }
function localConnection(value) {
  const url = new URL(value || '');
  if (url.protocol !== 'postgresql:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('The demo requires the existing local PostgreSQL database.');
  return url;
}
export function runtimeEnvironment(config, origins, portal, inherited = process.env) {
  // Allowlist OS variables; never inherit migration, bootstrap or preview credentials.
  const env = Object.fromEntries(Object.entries(inherited).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\))$/i.test(key)));
  const database = localConnection(config.databaseUrl);
  database.searchParams.set('sslmode', 'verify-full');
  return { ...env, NODE_ENV: 'production', DEV_AUTH: 'false', DATABASE_URL: database.toString(),
    PGSSLROOTCERT: config.caFile, PLATFORM_SESSION_SECRET: config.sessionSecret, CREDENTIAL_HANDOFF_KEY: config.handoffKey,
    WEB_ORIGINS: origins.join(','), USER_APP_ORIGIN: origins[0], PLATFORM_APP_ORIGIN: origins[1], MOBILE_APP_ORIGIN: origins[2],
    FRONTEND_DIST: resolve(root, '..', portal.app, 'dist'), PYTHONPATH: resolve(root, 'runtime/api'),
    SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_SECURITY: 'starttls',
    SMTP_USERNAME: config.smtp?.username || '', SMTP_FROM: config.smtp?.username || '', SMTP_PASSWORD: config.smtp?.password || '' };
}
async function lockPrivate(path, directory = true, serviceRead = false) {
  const account = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`;
  const grant = directory ? '(OI)(CI)F' : 'F';
  await run('icacls.exe', [path, '/inheritance:r', '/grant:r', `${account}:${grant}`, `*S-1-5-18:${grant}`, `*S-1-5-32-544:${grant}`, ...(serviceRead ? ['*S-1-5-20:(OI)(CI)RX'] : [])], { stdio: 'ignore' });
}
async function verifiedDatabase(config) {
  const url = localConnection(config.databaseUrl); url.searchParams.delete('sslmode');
  const client = new pg.Client({ connectionString: url.toString(), ssl: { rejectUnauthorized: true, ca: readFileSync(config.caFile, 'utf8') } });
  await client.connect();
  try {
    const role = (await client.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
    if (role.rolsuper || role.rolbypassrls) throw new Error('The runtime database role must not bypass tenant isolation.');
    if (!(await client.query('SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()')).rows[0]?.ssl) throw new Error('Database TLS is not active.');
    if ((await client.query('SHOW listen_addresses')).rows[0].listen_addresses !== 'localhost') throw new Error('PostgreSQL needs an administrator restart to apply loopback-only listening. Run demo:prepare from an Administrator PowerShell terminal.');
  } finally { await client.end(); }
}
async function smtpCheck(config) {
  if (!config.smtp?.username || !config.smtp?.password) throw new Error('Gmail credentials are missing. Run npm run demo:email in an interactive PowerShell terminal.');
  await run(resolve(root, 'runtime/api/.venv/Scripts/python.exe'), ['-c', 'import os,smtplib,ssl; c=smtplib.SMTP("smtp.gmail.com",587,timeout=20); c.ehlo(); c.starttls(context=ssl.create_default_context()); c.ehlo(); c.login(os.environ["SMTP_USERNAME"],os.environ["SMTP_PASSWORD"]); c.quit(); print("Gmail TLS and authentication verified; no email sent.")'], {
    env: { ...process.env, SMTP_USERNAME: config.smtp.username, SMTP_PASSWORD: config.smtp.password }, stdio: ['ignore', 'inherit', 'ignore'],
  });
}
function verifyTunnelBinary() {
  const executable = resolve(privateDir, 'cloudflared.exe');
  const manifest = resolve(privateDir, 'cloudflared-release.json');
  if (!existsSync(executable) || !existsSync(manifest)) throw new Error('Run npm run demo:install first.');
  if (createHash('sha256').update(readFileSync(executable)).digest('hex') !== load(manifest).sha256) throw new Error('The installed tunnel binary failed its checksum check. Run demo:install again.');
}
async function prepare() {
  if (existsSync(stateFile)) throw new Error('Stop the demo before preparing its database configuration.');
  mkdirSync(privateDir, { recursive: true }); await lockPrivate(privateDir);
  const source = environment();
  localConnection(source.DATABASE_URL); localConnection(source.MIGRATION_DATABASE_URL);
  if ((source.CREDENTIAL_HANDOFF_KEY || '').length < 32) throw new Error('The existing credential handoff key is missing.');
  const config = existsSync(configFile) ? load(configFile) : {
    databaseUrl: source.DATABASE_URL, handoffKey: source.CREDENTIAL_HANDOFF_KEY,
    sessionSecret: source.PLATFORM_SESSION_SECRET || randomBytes(48).toString('base64url'),
    backupPassword: randomBytes(48).toString('base64url'),
    caFile: resolve(root, '.local/demo-tls/server.crt'),
    smtp: source.SMTP_USERNAME && source.SMTP_PASSWORD ? { username: source.SMTP_USERNAME, password: source.SMTP_PASSWORD } : undefined,
  };
  if (config.databaseUrl !== source.DATABASE_URL || config.handoffKey !== source.CREDENTIAL_HANDOFF_KEY) throw new Error('Database/key configuration changed; review the existing private demo config before preparing again.');
  save(configFile, config);
  process.env.PG_BIN = 'C:/Program Files/PostgreSQL/17/bin';
  process.env.BACKUP_PASSWORD = config.backupPassword;
  const backupFile = resolve(privateDir, `ams-${Date.now()}.amsbackup`);
  await backup(backupFile, source.MIGRATION_DATABASE_URL); await verifyBackup(backupFile);
  console.log(`Encrypted backup authenticated: ${backupFile}`);
  const owner = new pg.Client({ connectionString: source.MIGRATION_DATABASE_URL }); await owner.connect();
  try {
    const settings = Object.fromEntries((await owner.query("SELECT name,setting FROM pg_settings WHERE name IN ('ssl','ssl_cert_file','ssl_key_file','listen_addresses')")).rows.map(row => [row.name, row.setting]));
    if (!config.postgresBefore) { config.postgresBefore = settings; save(configFile, config); }
    const rules = (await owner.query('SELECT address,error FROM pg_hba_file_rules WHERE type LIKE \'host%\'')).rows;
    if (rules.some(rule => rule.error || !['127.0.0.1', '::1'].includes(rule.address))) throw new Error('PostgreSQL has non-loopback host rules; review them before demo setup.');
    const tlsDir = dirname(config.caFile); mkdirSync(tlsDir, { recursive: true });
    await lockPrivate(tlsDir, true, true);
    const keyFile = resolve(tlsDir, 'server.key');
    if (!existsSync(config.caFile) || !existsSync(keyFile)) {
      const opensslConfig = resolve(tlsDir, 'openssl.cnf'); writeFileSync(opensslConfig, '[req]\ndistinguished_name=dn\n[dn]\n');
      await run('C:/Program Files/Git/usr/bin/openssl.exe', ['req', '-config', opensslConfig, '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '365', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1', '-keyout', keyFile, '-out', config.caFile], { stdio: 'ignore' });
    }
    for (const [name, value] of [['ssl_cert_file', config.caFile.replaceAll('\\', '/')], ['ssl_key_file', keyFile.replaceAll('\\', '/')], ['ssl', 'on'], ['listen_addresses', 'localhost']]) {
      await owner.query(`ALTER SYSTEM SET ${name} = '${value.replaceAll("'", "''")}'`);
    }
    await owner.query('SELECT pg_reload_conf()');
  } finally { await owner.end(); }
  // Only this named native service is restarted; no development processes are terminated.
  try {
    await run('powershell.exe', ['-NoProfile', '-Command', "$ErrorActionPreference='Stop'; Restart-Service -Name postgresql-x64-17; (Get-Service postgresql-x64-17).WaitForStatus('Running',[TimeSpan]::FromSeconds(30))"]);
  } catch {
    throw new Error('TLS settings and backup are prepared. Re-run npm run demo:prepare from an Administrator PowerShell terminal to restart PostgreSQL and finish verification.');
  }
  await verifiedDatabase(config);
  const { migrate } = await import('../runtime/scripts/database.mjs');
  process.env.NODE_ENV = 'production'; process.env.PGSSLROOTCERT = config.caFile;
  const ownerUrl = localConnection(source.MIGRATION_DATABASE_URL); ownerUrl.searchParams.set('sslmode', 'verify-full');
  await migrate(ownerUrl.toString()); // No seed or owner bootstrap.
  console.log('PostgreSQL TLS verified; migrations checked without seeding or account resets.');
}
async function installTunnel() {
  mkdirSync(privateDir, { recursive: true }); await lockPrivate(privateDir);
  const headers = { 'User-Agent': 'AMS-local-demo', Accept: 'application/vnd.github+json' };
  const response = await fetch('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { headers, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Cannot retrieve official cloudflared release metadata.');
  const release = await response.json();
  const asset = release.assets.find(item => item.name === 'cloudflared-windows-amd64.exe');
  if (!asset?.digest?.startsWith('sha256:')) throw new Error('The official release has no SHA-256 digest; refusing an unverified download.');
  const partial = resolve(privateDir, 'cloudflared.download.exe');
  const metadata = { version: release.tag_name, sha256: asset.digest.slice(7), source: asset.browser_download_url };
  const pending = resolve(privateDir, 'cloudflared-release.pending.json');
  if (existsSync(partial) && (!existsSync(pending) || load(pending).sha256 !== metadata.sha256)) rmSync(partial);
  save(pending, metadata);
  console.log(`Downloading official cloudflared ${release.tag_name}; interrupted downloads can be resumed.`);
  await run('curl.exe', ['--silent', '--show-error', '--fail', '--location', '--continue-at', '-', '--connect-timeout', '15', '--max-time', '600', '--output', partial, asset.browser_download_url]);
  const bytes = readFileSync(partial);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (`sha256:${sha256}` !== asset.digest) { rmSync(partial); throw new Error('cloudflared checksum mismatch.'); }
  renameSync(partial, resolve(privateDir, 'cloudflared.exe'));
  save(resolve(privateDir, 'cloudflared-release.json'), metadata); rmSync(pending);
  console.log(`Verified official cloudflared ${release.tag_name}.`);
}
async function control(state, action) {
  const response = await fetch(`http://127.0.0.1:${state.controlPort}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${state.token}` }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Demo supervisor rejected the request.');
  return response.json();
}
async function start() {
  const config = load(configFile);
  await verifiedDatabase(config); await smtpCheck(config);
  verifyTunnelBinary();
  if (existsSync(stateFile)) {
    const state = load(stateFile);
    try { process.kill(state.pid, 0); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      throw new Error('A stale supervisor state exists. Inspect its recorded child processes before removing state.json; no process was terminated.');
    }
    throw new Error('A demo supervisor already exists. Use demo:status or demo:stop.');
  }
  for (const portal of portals) if (!existsSync(resolve(root, '..', portal.app, 'dist/index.html'))) throw new Error(`Build ${portal.app} first.`);
  const log = openSync(resolve(privateDir, 'supervisor.log'), 'a');
  const child = spawn(process.execPath, [script, 'run'], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log] }); child.unref();
  closeSync(log);
  for (let count = 0; count < 200; count++) {
    await sleep(1000);
    if (existsSync(stateFile)) {
      const state = load(stateFile);
      if (state.ready) { console.log(JSON.stringify(await control(state, 'status'), null, 2)); return; }
    }
    try { process.kill(child.pid, 0); } catch { throw new Error('Demo startup failed. See .local/demo/supervisor.log.'); }
  }
  throw new Error('Startup is still pending. Run demo:status; the supervisor will clean up failed startup.');
}
async function supervise() {
  const config = load(configFile), children = [], standby = [];
  await verifiedDatabase(config); await smtpCheck(config); verifyTunnelBinary();
  const state = { pid: process.pid, token: randomBytes(32).toString('base64url'), ready: false, portals: [] };
  let stopping = false;
  const startupTimeout = setTimeout(() => { console.error('Startup timed out; shutting down demo processes.'); void stop(1); }, 180000);
  startupTimeout.unref();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${state.token}`) { res.writeHead(403).end(); return; }
    if (!['/status', '/stop'].includes(req.url)) { res.writeHead(404).end(); return; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ running: !stopping, ready: state.ready, portals: state.portals.map(({ name, url }) => ({ name, url })) }));
    if (req.url === '/stop') setTimeout(() => void stop(), 100);
  });
  async function stop(code = 0) {
    if (stopping) return; stopping = true;
    clearTimeout(startupTimeout);
    for (const child of children) child.kill();
    for (const placeholder of standby) placeholder.close();
    await Promise.all(children.map(async child => { if (child.exitCode === null && child.signalCode === null) await Promise.race([once(child, 'exit').catch(() => {}), sleep(5000)]); }));
    if (children.some(child => child.exitCode === null && child.signalCode === null)) { console.error('A demo process did not stop; preserving state for inspection.'); process.exit(1); }
    server.close();
    if (existsSync(stateFile) && load(stateFile).token === state.token) rmSync(stateFile);
    process.exit(code);
  }
  process.on('SIGINT', () => void stop()); process.on('SIGTERM', () => void stop());
  function child(command, args, env, logFile) {
    const output = openSync(logFile, 'a');
    const processChild = spawn(command, args, { cwd: root, windowsHide: true, env, stdio: ['ignore', output, output] }); children.push(processChild);
    closeSync(output);
    processChild.on('error', () => void stop(1));
    processChild.on('exit', code => { if (!stopping) { console.error(`Demo child exited (${code}); stopping all demo processes.`); void stop(1); } });
    return processChild;
  }
  try {
    // Exclusive state creation prevents concurrent launches from managing one another.
    writeFileSync(stateFile, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    const listening = once(server, 'listening'); server.listen(0, '127.0.0.1'); await listening;
    state.controlPort = server.address().port; save(stateFile, state);
    for (const portal of portals) {
      const placeholder = createServer((req, res) => res.writeHead(503).end('Demo starting.'));
      await new Promise((done, reject) => { placeholder.once('error', reject); placeholder.listen(portal.port, '127.0.0.1', done); }); standby.push(placeholder);
    }
    for (const portal of portals) {
      const logFile = resolve(privateDir, `${portal.app}-${Date.now()}.tunnel.log`);
      const tunnel = child(resolve(privateDir, 'cloudflared.exe'), ['--no-autoupdate', 'tunnel', '--protocol', 'http2', '--url', `http://127.0.0.1:${portal.port}`], process.env, logFile);
      let url;
      for (let count = 0; count < 90 && !stopping; count++) {
        url = readFileSync(logFile, 'utf8').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
        if (url) break; await sleep(1000);
      }
      if (!url) throw new Error('Cloudflare did not issue a temporary HTTPS address.');
      state.portals.push({ ...portal, url, tunnelPid: tunnel.pid }); save(stateFile, state);
    }
    const origins = state.portals.map(portal => portal.url);
    for (let index = 0; index < portals.length; index++) {
      await new Promise(done => standby[index].close(done));
      const portal = portals[index];
      const api = child(resolve(root, 'runtime/api/.venv/Scripts/python.exe'), ['-m', 'uvicorn', 'ams_api.main:app', '--host', '127.0.0.1', '--port', String(portal.port), '--proxy-headers', '--forwarded-allow-ips', '127.0.0.1'], runtimeEnvironment(config, origins, portal), resolve(privateDir, `${portal.app}.api.log`));
      state.portals[index].apiPid = api.pid; save(stateFile, state);
    }
    for (const portal of state.portals) {
      let ready = false;
      for (let count = 0; count < 60 && !stopping; count++) {
        try { ready = (await fetch(`${portal.url}/api/health`, { signal: AbortSignal.timeout(5000) })).ok; } catch {}
        if (ready) break; await sleep(1000);
      }
      if (!ready) throw new Error(`${portal.name} did not become publicly healthy.`);
    }
    clearTimeout(startupTimeout);
    state.ready = true; save(stateFile, state); console.log('All three demo portals are ready.');
  } catch (error) { console.error(error.message); await stop(1); }
}

async function main() {
  const command = process.argv[2];
  if (command === 'prepare') return prepare();
  if (command === 'install') {
    mkdirSync(privateDir, { recursive: true });
    const installLock = resolve(privateDir, 'install.lock');
    let handle;
    try { handle = openSync(installLock, 'wx'); }
    catch { throw new Error('Another installer owns .local/demo/install.lock. Wait for it to finish; remove a stale lock only after checking that installer has exited.'); }
    writeFileSync(handle, String(process.pid));
    try { return await installTunnel(); }
    finally { closeSync(handle); rmSync(installLock); }
  }
  if (command === 'check-email') return smtpCheck(load(configFile));
  if (command === 'start') return start();
  if (command === 'run') return supervise();
  if (command === 'status' || command === 'stop') {
    if (!existsSync(stateFile)) { console.log('Demo is stopped.'); return; }
    const state = load(stateFile);
    try { console.log(JSON.stringify(await control(state, command), null, 2)); }
    catch { throw new Error('Supervisor is unavailable. Inspect recorded processes; no unrelated process was terminated.'); }
    if (command === 'stop') {
      for (let count = 0; count < 20 && existsSync(stateFile); count++) await sleep(500);
      if (existsSync(stateFile)) throw new Error('Shutdown is incomplete; inspect the supervisor log.');
      console.log('All demo processes stopped. PostgreSQL and data remain available.');
    }
    return;
  }
  throw new Error('Usage: node infra/demo.mjs prepare|install|check-email|start|status|stop');
}
if (process.argv[1] && resolve(process.argv[1]) === script) main().catch(error => { console.error(error.message); process.exit(1); });
