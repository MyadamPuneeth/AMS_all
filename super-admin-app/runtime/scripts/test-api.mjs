import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bootstrapPlatformOwner, embedded, migrate, seed } from './database.mjs';
import exitHook from 'async-exit-hook';

// embedded-postgres installs process hooks that conflict with a child test runner.
// This script owns shutdown explicitly in its finally block.
for (const event of ['beforeExit', 'message', 'exit', 'SIGHUP', 'SIGINT', 'SIGTERM', 'SIGBREAK']) exitHook.unhookEvent(event);

const port = 56000 + Math.floor(Math.random() * 1000);
const directory = resolve(`.local/integration-${Date.now()}`);
let pgCtl;
if (process.platform === 'win32') {
  const fromEmbedded = createRequire(import.meta.resolve('embedded-postgres'));
  const binaries = fromEmbedded.resolve(`@embedded-postgres/windows-${process.arch}`);
  ({ pg_ctl: pgCtl } = await import(pathToFileURL(binaries).href));
  await access(pgCtl);
}
const db = await embedded({ port, directory });
try {
  await migrate(db.adminUrl);
  await migrate(db.adminUrl);
  await seed(db.adminUrl);
  process.env.PLATFORM_OWNER_USERNAME = 'platform.owner'; process.env.PLATFORM_OWNER_PASSWORD = 'correct-horse-battery'; process.env.PLATFORM_OWNER_NAME = 'Platform owner';
  await bootstrapPlatformOwner(db.adminUrl);
  // An existing database must start without resetting its owner's credentials.
  delete process.env.PLATFORM_OWNER_USERNAME; delete process.env.PLATFORM_OWNER_PASSWORD; delete process.env.PLATFORM_OWNER_NAME;
  await bootstrapPlatformOwner(db.adminUrl);
  const child = spawn('python', ['-m', 'uv', 'run', '--locked', '--project', 'runtime/api', 'pytest', 'runtime/api/tests', '--basetemp', resolve(`.local/pytest-${Date.now()}`)], {
    stdio: 'inherit', windowsHide: true,
    env: { ...process.env, UV_CACHE_DIR: resolve('.local/uv-cache'), PYTHONPATH: resolve('runtime/api'), DATABASE_URL: db.appUrl, NODE_ENV: 'test', DEV_AUTH: 'true', CREDENTIAL_HANDOFF_KEY: 'test-handoff-key-with-at-least-32-characters' },
  });
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
} finally {
  if (pgCtl) {
    // Graceful pg_ctl avoids embedded-postgres's Windows taskkill pipe hang.
    const stop = spawn(pgCtl, ['-D', directory, '-m', 'fast', '-w', 'stop'], { stdio: 'inherit', windowsHide: true });
    const [code] = await once(stop, 'exit');
    if (code !== 0) process.exitCode = code ?? 1;
  } else await db.server.stop();
}
