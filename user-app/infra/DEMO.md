# Laptop demo

Run these commands from `AMS/user-app`. All three portals use the existing PostgreSQL database and password accounts. Attendees' edits persist. Azure is deferred.

## Initial setup

1. In **Administrator PowerShell**, run `npm run demo:prepare`. This creates and authenticates an encrypted database backup, configures a local PostgreSQL certificate, restricts listening to localhost, restarts only `postgresql-x64-17`, verifies the restricted runtime connection over TLS, and checks migrations. It does not seed data or reset accounts. A service restart briefly interrupts existing local database connections.
2. Run `npm run demo:install` to download the official Windows cloudflared release and verify its SHA-256 against GitHub release metadata.
3. Run `npm run demo:email` in an interactive PowerShell terminal. Enter the Gmail address and a Gmail **app password** at the masked prompt. Gmail must have two-step verification and support app passwords. This verifies STARTTLS, the server certificate, and authentication without sending a message. Never put the password in chat, command arguments, or tracked files. See [Google's app-password instructions](https://support.google.com/accounts/answer/185833).
4. Run `npm run build` in each of `user-app`, `super-admin-app`, and `mobile-app` after frontend changes. Python dependencies use the existing locked `user-app/runtime/api/.venv`; install them with `python -m uv sync --locked --project runtime/api` if needed.

## Start, inspect, stop

```powershell
npm run demo:start
npm run demo:status
npm run demo:check
npm run demo:stop
```

Start checks database TLS and Gmail authentication before opening tunnels. It launches a hidden supervisor, three tunnels and three production FastAPI processes on loopback ports 8311–8313. It prints the Academy, Platform and Mobile HTTPS links only after public health checks pass. Each portal serves its own built frontend and `/api` at the same origin. Share the Platform link only with the platform owner; attendees use their existing accounts.

The laptop must remain awake and online. Quick Tunnel links change each time the demo starts, have no uptime guarantee, and do not support SSE. [Cloudflare Quick Tunnel documentation](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

Stop closes only child processes owned by this supervisor. PostgreSQL remains running and records remain intact. If one child fails, the supervisor shuts down the other demo processes. A port conflict never terminates the existing port owner. No router port forwarding or database firewall exposure is required.

## Private files and recovery

- `.local/demo/config.json`: database connection, stable shared session/handoff secrets, backup passphrase, Gmail credentials and PostgreSQL settings from before setup. Windows ACLs limit the folder to your Windows account, SYSTEM and Administrators. Copy its recovery secrets securely to an independent location; a backup without its passphrase cannot be decrypted.
- `.local/demo/ams-*.amsbackup`: verified AES-256-GCM database backups. Each preparation creates a new file. Preserve at least one copy outside the laptop. Existing restore tooling only permits an empty local `ams_restore_*` database; see [the recovery runbook](README.md#backups-acceptance-and-retirement).
- `.local/demo-tls/`: PostgreSQL certificate and private key, readable by the PostgreSQL NetworkService account. Keep this directory in place while PostgreSQL uses it. Certificate validity is one year; renew before expiry using the same verified setup procedure after securely archiving the old pair.
- `.local/demo/state.json`: supervisor and child process identifiers, links, and private control token. Logs are in the same directory. Never share this file or the config.

If startup fails, inspect `supervisor.log` and the portal API/tunnel logs. Re-run `demo:email` for Gmail failures. Re-run `demo:prepare` in Administrator PowerShell for PostgreSQL restart/configuration failures. If the supervisor itself was forcibly killed, status/stop refuse to kill arbitrary process IDs. Inspect the recorded child processes and their executable paths/creation times before stopping them and removing stale state. Do not remove live state to launch a second supervisor.

Production validation remains enabled: development authentication and API docs are unavailable, cookies require HTTPS, origins are exact, and runtime processes never receive migration/owner bootstrap credentials. Existing development commands remain available.

## Demo acceptance

Run `npm run demo:test`, `npm test`, and `npm run check:runtime`. The isolated production/recovery check is `node runtime/scripts/test-release.mjs` with `PG_BIN` and `OPENSSL_BIN` configured as in the release runbook.

After setup, `npm run demo:check` verifies all public links, nested-route refresh, health, disabled preview auth, private-file/docs 404s and forged authentication. It uses existing platform-owner credentials from `.env` privately to check sign-in/out, secure cookies, origin validation, and denial of private athlete access. Credentials are never printed.

On a phone using mobile data, verify camera permission, scan a member QR and confirm attendance persistence. Verify a requested account-email action only with the intended recipient. Check stop removes remote access and restart issues new links. Automated checks never send an email or change real attendance records.
