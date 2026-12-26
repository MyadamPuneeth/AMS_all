import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { root } from './demo.mjs';

const state = JSON.parse(readFileSync(resolve(root, '.local/demo/state.json'), 'utf8'));
assert.ok(state.ready, 'Start the demo first.');
async function call(origin, path, options = {}) {
  return fetch(origin + path, { signal: AbortSignal.timeout(20000), ...options });
}
for (const portal of state.portals) {
  for (const path of ['/', '/athletes', '/api/health']) assert.equal((await call(portal.url, path)).status, 200, `${portal.name}: ${path}`);
  for (const path of ['/api/docs', '/api/openapi.json', '/api/missing', '/.env', '/.local/demo/config.json', '/assets/missing.js']) {
    assert.equal((await call(portal.url, path)).status, 404, `${portal.name}: ${path}`);
  }
  const auth = await (await call(portal.url, '/api/auth/config')).json();
  assert.equal(auth.demo, false); assert.deepEqual(auth.profiles, []);
  assert.equal((await call(portal.url, '/api/me', { headers: { Authorization: 'Bearer forged' } })).status, 401);
  assert.equal((await call(portal.url, '/api/auth/demo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: '11111111-1111-4111-8111-111111111111' }) })).status, 401);
  console.log(`${portal.name}: public HTTPS, SPA refresh, health and authentication/file boundaries passed.`);
}
const env = parseEnv(readFileSync(resolve(root, '.env'), 'utf8'));
assert.ok(env.PLATFORM_OWNER_USERNAME && env.PLATFORM_OWNER_PASSWORD, 'Existing owner credentials are required for the sign-in check.');
const origin = state.portals.find(portal => portal.name === 'Platform').url;
const credentials = JSON.stringify({ username: env.PLATFORM_OWNER_USERNAME, password: env.PLATFORM_OWNER_PASSWORD });
const options = { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: credentials };
assert.equal((await call(origin, '/api/platform/auth/sign-in', { ...options, headers: { ...options.headers, Origin: 'https://untrusted.example' } })).status, 403);
const signIn = await call(origin, '/api/platform/auth/sign-in', options);
assert.equal(signIn.status, 204, 'Existing owner sign-in');
const cookieHeader = signIn.headers.getSetCookie().find(value => value.startsWith('ams_platform_session='));
assert.ok(cookieHeader.includes('Secure') && cookieHeader.includes('HttpOnly') && cookieHeader.includes('SameSite=strict'));
const cookie = cookieHeader.split(';')[0];
const academies = await call(origin, '/api/platform/academies', { headers: { Cookie: cookie } });
assert.equal(academies.status, 200);
const academy = (await academies.json())[0];
if (academy) assert.equal((await call(origin, `/api/academies/${academy.id}/athletes`, { headers: { Cookie: cookie } })).status, 403, 'Owner must not see private athlete data');
const signOut = await call(origin, '/api/platform/auth/sign-out', { method: 'POST', headers: { Cookie: cookie, Origin: origin } });
assert.equal(signOut.status, 204);
assert.ok(signOut.headers.getSetCookie().some(value => value.startsWith('ams_platform_session=') && value.includes('Max-Age=0')));
assert.equal((await call(origin, '/api/platform/academies')).status, 401);
console.log('Existing owner sign-in, secure cookies, origin checks, role restrictions and sign-out passed. No business records changed or email sent.');
