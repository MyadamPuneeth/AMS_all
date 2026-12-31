# AMS

AMS is a multi-academy table tennis management platform. The first completed foundation provides secure academy workspaces, branches and tables, staff invitations, access management, audit records and platform onboarding.

## Applications

- `user-app` on http://localhost:5173 for academy staff and members.
- `super-admin-app` on http://localhost:5174 for academy onboarding and workspace status.
- `mobile-app` on http://localhost:5175 for installable attendance check-in.

## Run locally

Requirements: Node.js 22.12 or later, Python 3.12 or later, and the configured local PostgreSQL service.

```powershell
npm install
python -m pip install uv
npm start
```

Run this command from the application you want to launch. It applies pending migrations to the configured PostgreSQL database, then starts that app's Vite frontend and Python FastAPI backend. The apps share the same commands but use separate ports: user (5173/3001), super-admin (5174/3102), and mobile (5175/3104).

## Startup options

```powershell
npm start
npm run start:api
npm run start:preview
```

`npm start` launches the frontend plus its Python API against the configured local PostgreSQL service. `npm run start:api` launches only the Python API. `npm run start:preview` launches the frontend plus Python API with an isolated embedded PostgreSQL database. The existing `npm run dev`, `npm run dev:api`, and `npm run dev:preview-db` commands remain equivalent aliases.

The API documentation is available at `http://127.0.0.1:<api-port>/api/docs`.

## Use your persistent local PostgreSQL server

AMS can use the PostgreSQL service installed on your computer, which lets pgAdmin connect even when the development server is stopped.

1. In pgAdmin, confirm that you can connect to your existing PostgreSQL service at `127.0.0.1:5432` using the administrator password you chose when PostgreSQL was installed.
2. Copy `.env.local-postgres.example` to `.env` and replace `REPLACE_WITH_YOUR_POSTGRES_PASSWORD` with your PostgreSQL administrator password.
3. Start AMS with:

```powershell
npm start
```

The command creates the `ams` database if needed, installs the restricted `ams_app` role, applies pending AMS migrations and seeds the database only if it is empty. In pgAdmin, connect to `127.0.0.1:5432`, database `ams`, as `postgres` to inspect all tables. The application connects as the restricted `ams_app` role, so its row-level security rules remain active.

## Verification

```powershell
npm run build
npm test
npm run contracts
```

`npm run build` type-checks and builds the frontend. `npm test` runs the FastAPI pytest suite against an isolated PostgreSQL database. `npm run contracts` regenerates and validates the FastAPI OpenAPI client contract.

## Vercel release setup

Connect each portal repository to its own Vercel project. The project uses Vite for static files and a FastAPI service for same-origin `/api` traffic. Use stable, assigned HTTPS URLs for each portal in preview and production. Verify routing in the user app preview before promoting the three portals. [Vercel Services routing](https://vercel.com/docs/services/routing)

| Setting | Value |
|---|---|
| Runtime safeguards | Set `NODE_ENV=production` and `DEV_AUTH=false` in preview and production. Leave `FRONTEND_DIST` unset when Vercel serves the frontend. |
| Database | Use a restricted `ams_app` `DATABASE_URL` with `sslmode=verify-full`. Start with a direct connection URL and test pooled connections under load before adopting them. Provision a separate preview database with synthetic data. |
| Auth and origins | Set `PLATFORM_SESSION_SECRET` and `CREDENTIAL_HANDOFF_KEY` to stable secrets of at least 32 characters. Share the keys across portals within each environment and use separate preview and production keys. Set `USER_APP_ORIGIN`, `MOBILE_APP_ORIGIN`, and `PLATFORM_APP_ORIGIN` to the exact URLs and list all three in `WEB_ORIGINS`. |
| Email | Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY` and `SMTP_FROM`, plus `SMTP_USERNAME` and `SMTP_PASSWORD` for an authenticated relay. Use a TLS-enabled test mail sink in preview and dedicated credentials in production. |

Run `node runtime/scripts/provision-production-database.mjs` with the direct `MIGRATION_DATABASE_URL` and separate owner bootstrap credentials outside Vercel. Let the provisioning script create `ams_app` through SQL to preserve its restricted privileges. Check the migrated environment with cross-academy read and write tests before admitting users. [Neon roles and permissions](https://neon.com/docs/reference/compatibility#roles-and-permissions) · [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)

The pinned asyncpg driver does not implement PostgreSQL channel binding. Use the direct Neon runtime URL in the form `postgresql://ams_app:<password>@<host>/<database>?sslmode=verify-full` when your policy permits certificate and hostname verified TLS without channel binding. The application rejects an explicit `channel_binding` option. An environment that requires channel binding needs a compatible driver before rollout. [Neon secure connection guidance](https://neon.com/docs/connect/connect-securely)

Staff invitation links open the academy portal. Recipients need an existing account with the invited email address, then sign in and confirm acceptance. An invitation adds academy access to that account. Account provisioning is a separate step.

Record the deployed commit IDs, schema version, acceptance checks and rollback targets. Consult the [AMS production migration and rollout plan](../.codex/generated_docs/ams-vercel-production-plan.md) in the workspace for the release checklist and recovery procedure.
