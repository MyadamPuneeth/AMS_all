# AMS free-allowance deployment

This release uses three separate HTTPS App Service portals, each serving its own Vite build and the same FastAPI code at `/api`. PostgreSQL is shared. `user-app/runtime` is authoritative. No cloud resources have been provisioned by this preparation.

## Required eligibility gate — before creating any resources

In the **Azure for Students** subscription, inspect **Free services / usage**, **Education Hub**, and existing PostgreSQL resources. Verify the offer applies to an additional PostgreSQL 17 **Burstable B1ms** server, its exact expiry date, remaining monthly compute hours, database storage and backup storage allowances. Check subscription-wide usage, not just AMS. Confirm Linux **F1** and B1ms capacity are available in Central India. A successful subscription listing, resource quota check, $100 student credit, or a deployment preview does **not** prove free eligibility.

Save dated evidence privately under `.local/` and record expiry plus a retirement deadline at least seven days earlier. Do not set `freePostgresVerified=true` without this evidence. If the account cannot cover the additional server or the evidence is unavailable, stop after local preparation. No paid fallback is authorized.

Azure's PostgreSQL offer covers eligible new accounts for 12 months, with 750 B1ms hours/month, 32 GB storage and 32 GB backup storage. F1 is always free but has daily CPU quotas and no Always On. References: [student offer](https://azure.microsoft.com/en-us/free/students), [free-service meters](https://learn.microsoft.com/en-us/azure/cost-management-billing/manage/check-free-service-usage), [App Service quotas](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits).

**These templates are not a billing cap.** Backup storage, transfer and offer expiry can create costs despite a fixed SKU. Check all applicable meters before launch and regularly thereafter. Never enable paid upgrades, HA, replicas, autogrow, geo-backups, paid monitoring or continuation after expiry. Budgets notify; they do not stop spending. If free coverage cannot be maintained, archive and retire the resources before it ends.

## Build and verify locally

Install the existing locked npm dependencies in all three apps (`npm ci` in each), and Python dependencies with `python -m uv sync --locked --project runtime/api`. Use Python 3.12 and a supported Node version. Set `UV_CACHE_DIR` to a writable directory if needed.

From `user-app`:

```powershell
npm run sync:runtime
npm run check:runtime
npm test
python infra/build_artifacts.py
python infra/check_artifacts.py
```

The builder checks synchronized runtime, runs all three frontend builds and exports fully pinned, hashed Python requirements from `uv.lock`. ZIPs contain only Python application modules, requirements, the lockfile and a built frontend: no `.env`, development runner, seed data, migration credentials or database files. Each release gets a new `.local/releases/` directory and a SHA-256 manifest, preserving previous releases for rollback. ZIP entries have fixed metadata and sorted paths. Python requirements are installed by Azure's build automation; no local Windows virtualenv is uploaded. See [Azure Python deployment](https://learn.microsoft.com/en-us/azure/app-service/quickstart-python).

Recovery and real production-startup checks require PostgreSQL **17** client/server tools and OpenSSL. On this Windows machine:

```powershell
$env:PG_BIN='C:/Program Files/PostgreSQL/17/bin'
$env:OPENSSL_BIN='C:/Program Files/Git/usr/bin/openssl.exe'
node runtime/scripts/test-release.mjs
```

The check creates an isolated loopback database, applies migrations twice, bootstraps an owner without demo seeding, authenticates an AES-256-GCM encrypted dump, rejects corruption/wrong passwords, restores records/history/RLS, then starts the real production entrypoint against certificate-verified PostgreSQL TLS. A local HTTPS proxy verifies sign-in, secure cookies, forbidden origins, forged bearer rejection, frontend routing and API 404s. Its generated certificates and credentials are test-only. No emails are sent. Test files remain under `.local/` for inspection; no running test servers should remain after success.

## Provision and deploy — only after the eligibility gate passes

Use a new resource group named `AMS-Pilot`, scoped to the verified student subscription. Keep `SportsOrg` separate. The main template fixes F1, B1ms/32 GB, seven-day local backups and disabled HA/autogrow. API versions use the latest stable documented versions: [App Service](https://learn.microsoft.com/en-us/azure/templates/microsoft.web/sites), [PostgreSQL](https://learn.microsoft.com/en-us/azure/templates/microsoft.dbforpostgresql/2025-08-01/flexibleservers). The firewall module needs actual app outbound IPs after web app creation.

Create a private `.local/azure.parameters.json` ARM parameters file containing the required parameters from `main.bicep`: verified free coverage, expiry, retirement date, region, random database-owner/runtime passwords, independent session/handoff secrets, Gmail address/app password and exact temporary migration workstation IPv4. Generate fresh secrets of at least 32 characters. Keep the file private; never use the development credentials. Gmail needs two-step verification and an [app password](https://support.google.com/accounts/answer/185833?hl=en). Do not send a test email until the user specifies and authorizes its recipient.

After verification, use the Azure CLI with the explicit subscription and resource group. Compile locally first, then run `az deployment group what-if` with `infra/main.bicep` and the private parameters file. Inspect for only the dedicated AMS F1 plan, three web apps, eligible PostgreSQL/database/configuration/firewall resources and the nested firewall deployment. Stop for any paid or unrelated changes. Apply the identical template/parameters with `az deployment group create` only after a clean preview. Do not use defaults that create a paid plan. CLI authentication and cloud preview are still unverified in this checkout.

Before uploading app ZIPs, migrate using a private `.local/production-migration.env` file containing **only local migration/bootstrap settings**: `MIGRATION_DATABASE_URL` with `sslmode=verify-full`, `APP_DATABASE_PASSWORD` matching the Bicep runtime password, and a fresh `PLATFORM_OWNER_USERNAME`, `PLATFORM_OWNER_PASSWORD`, `PLATFORM_OWNER_NAME`. `PGSSLROOTCERT` is optional for a custom trust store; default OS trust verifies Azure's certificate. Run:

```powershell
node --env-file=.local/production-migration.env runtime/scripts/provision-production-database.mjs
```

The command creates a restricted `ams_app` role only if absent, applies checksum-preserving migrations (including `pgcrypto`), and bootstraps an owner only if no active configured owner exists. It does not seed or import records. Never install migration/bootstrap credentials in App Service. The runtime requires exact HTTPS origins and refuses owner/bootstrap secrets. Supabase is optional; configure both its URL/key or neither. With neither, bearer authentication returns 401 while existing password-cookie accounts work.

Map the template's output names in order to `user-app.zip`, `super-admin-app.zip`, `mobile-app.zip`. Verify the manifest hashes, then deploy each ZIP with `az webapp deploy --type zip`, explicitly naming its subscription, group, app and ZIP. The startup command is `python -m ams_api`, listening on port 8000. Use the returned hostname outputs, not guessed `name.azurewebsites.net` addresses. Azure terminates HTTPS; the app speaks HTTP internally and verifies database TLS.

Remove the `temporary-migration` PostgreSQL firewall rule after migrations/recovery verification. Keep only the exact possible outbound addresses for the three apps. Never add `0.0.0.0` / allow-all-Azure or a wide client range. Reapply firewall rules only after reviewing changed outbound IPs. The template includes the temporary rule, so repeat infrastructure deployment must be followed by removing it again.

## Backups, acceptance and retirement

Use PostgreSQL 17 `pg_dump`/`pg_restore` via `PG_BIN`. Supply `BACKUP_PASSWORD` through a private local environment file, separately from the database/handoff secrets. Keep that passphrase in a password manager; losing it makes backups unrecoverable. Set `BACKUP_DATABASE_URL` to the migration-owner URL with `sslmode=verify-full`. Create `.local/backups/` and run:

```powershell
node --env-file=.local/backup.env runtime/scripts/backup.mjs backup .local/backups/YYYY-MM-DD.amsbackup
node --env-file=.local/backup.env runtime/scripts/backup.mjs verify .local/backups/YYYY-MM-DD.amsbackup
```

Keep daily encrypted backups and an encrypted copy on an independent local/external drive. Archive the stable handoff/session secrets separately; the database dump does not include them or PostgreSQL login roles. To verify recovery, create a **local empty** database named `ams_restore_*`, ensure its cluster has restricted `ams_app`, set `RESTORE_DATABASE_URL` in the private backup environment, and run `backup.mjs restore FILE`. Full authentication happens before database writes, restore is transactional, and nonempty/nonlocal targets are refused. Confirm restored records, permissions, migration checksums and owner sign-in. Temporarily allow only the backup workstation's exact IP when accessing Azure; remove it afterward.

Before real users enter: verify each returned HTTPS portal and `/api/health`, production startup, absent demo/docs, owner onboarding, first-password changes, coach restrictions, fees, attendance and mobile QR check-in on a phone. Verify SMTP configuration without sending messages. Check actual SKUs, database size/backup meters, CPU quotas and current subscription-wide free usage. Azure-specific checks have not been executed yet.

For app rollback, verify and redeploy the previous release ZIP to the same app. Before later schema changes, take and restore-test a backup and assess compatibility; redeploying old code does not undo database migrations. Keep a written expiry/retirement reminder. Before the retirement deadline, export and verify backups and record their hashes and secret-recovery location; then remove the dedicated AMS resources. Stopping PostgreSQL alone still leaves billable storage. Removal must be deliberate and scoped to `AMS-Pilot`, never `SportsOrg`.
