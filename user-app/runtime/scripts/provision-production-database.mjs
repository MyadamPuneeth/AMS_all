import pg from 'pg';
import { readFileSync } from 'node:fs';
import { bootstrapPlatformOwner, migrate } from './database.mjs';

// This command never seeds fixtures and never rotates an existing role/password.
let url;
try { url = new URL(process.env.MIGRATION_DATABASE_URL || ''); } catch { throw new Error('Set a valid MIGRATION_DATABASE_URL without exposing it in logs.'); }
if (url.protocol !== 'postgresql:' || url.searchParams.get('sslmode') !== 'verify-full') throw new Error('MIGRATION_DATABASE_URL must use PostgreSQL and sslmode=verify-full.');
if (decodeURIComponent(url.username) === 'ams_app') throw new Error('Use a migration owner, not the runtime role.');
const password = process.env.APP_DATABASE_PASSWORD;
if (!password || password.length < 32) throw new Error('APP_DATABASE_PASSWORD must contain at least 32 characters.');
url.searchParams.delete('sslmode');
for (const key of url.searchParams.keys()) if (key.startsWith('ssl')) throw new Error('Use PGSSLROOTCERT for an optional CA file.');
process.env.NODE_ENV = 'production';
const ssl = { rejectUnauthorized: true, ...(process.env.PGSSLROOTCERT ? { ca: readFileSync(process.env.PGSSLROOTCERT, 'utf8') } : {}) };
const client = new pg.Client({ connectionString: url.toString(), ssl });
await client.connect();
try {
  const role = (await client.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='ams_app'")).rows[0];
  if (role && (role.rolsuper || role.rolbypassrls)) throw new Error('The existing ams_app role bypasses tenant isolation.');
  if (!role) {
    // PostgreSQL does not accept a bind parameter in CREATE ROLE. Use its own quoting.
    const quoted = (await client.query('SELECT quote_literal($1) AS password', [password])).rows[0].password;
    await client.query(`CREATE ROLE ams_app LOGIN PASSWORD ${quoted} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  }
  const database = (await client.query('SELECT quote_ident(current_database()) AS name')).rows[0].name;
  await client.query(`GRANT CONNECT ON DATABASE ${database} TO ams_app`);
} finally { await client.end(); }
// The helpers enforce verified TLS too. No owner URL reaches a runtime artifact.
await migrate(process.env.MIGRATION_DATABASE_URL);
const check = new pg.Client({ connectionString: url.toString(), ssl });
await check.connect();
try {
  if (!(await check.query('SELECT 1 FROM "PlatformOwner" WHERE active AND username IS NOT NULL AND "passwordHash" IS NOT NULL LIMIT 1')).rowCount) await bootstrapPlatformOwner(process.env.MIGRATION_DATABASE_URL);
} finally { await check.end(); }
console.log('Production migrations and owner bootstrap completed; no demo records seeded.');
