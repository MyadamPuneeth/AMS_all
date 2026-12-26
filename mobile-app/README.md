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

Run this command from the application you want to launch. It applies pending migrations to the configured PostgreSQL database, then starts that app's Vite frontend and Python FastAPI backend. The apps share the same commands but use separate ports: user (5173/3001), super-admin (5174/3002), and mobile (5175/3104).

## Startup options

```powershell
npm start
npm run start:api
npm run start:preview
```

`npm start` launches the frontend plus its Python API against the configured local PostgreSQL service. `npm run start:api` launches only the Python API. `npm run start:preview` launches the frontend plus Python API with an isolated embedded PostgreSQL database. The existing `npm run dev`, `npm run dev:api`, and `npm run dev:preview-db` commands remain equivalent aliases.

The API documentation is available at `http://127.0.0.1:<api-port>/api/docs`.

Set `CREDENTIAL_HANDOFF_KEY` in `.env` to a stable random secret of at least 32 characters. Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep the same key for APIs sharing a database; it protects temporary credential handoffs. After editing `.env`, stop the development command with Ctrl+C and run `npm start` again. Python's code reload keeps the old process environment.

For a new database, also set `PLATFORM_OWNER_USERNAME`, `PLATFORM_OWNER_PASSWORD` (at least 12 characters), and `PLATFORM_OWNER_NAME`. An existing database with a configured owner does not require these bootstrap values.

## Use your persistent local PostgreSQL server

AMS can use the PostgreSQL service installed on your computer, which lets pgAdmin connect even when the development server is stopped.

1. In pgAdmin, confirm that you can connect to your existing PostgreSQL service at `127.0.0.1:5432` using the administrator password you chose when PostgreSQL was installed.
2. Copy `.env.local-postgres.example` to `.env` and replace `REPLACE_WITH_YOUR_POSTGRES_PASSWORD` with your PostgreSQL administrator password.
3. Start AMS with:

```powershell
npm start
```

The command creates the `ams` database if needed, installs the restricted `ams_app` role, applies pending AMS migrations and seeds the database only if it is empty. In pgAdmin, connect to `127.0.0.1:5432`, database `ams`, as `postgres` to inspect all tables. The application connects as the restricted `ams_app` role, so its row-level security rules remain active.

## Personal attendance

Academy admins can provision separate athlete and staff logins, reset their passwords, and configure staff workdays from the user-app overview. Athletes and coaches must be linked to their academy records. Temporary passwords require a change on first sign-in.

The mobile dashboard shows monthly attendance and a calendar. Athletes have one attendance mark per academy day, even when they have multiple batches that day. Device sessions persist across API restarts and are revoked by sign-out, password reset, or account deactivation. Clearing browser storage can require a new sign-in.

Each member shows a short-lived QR code on their dashboard. An academy administrator signs in on the academy scanner device and taps **Check in** to open its camera. Scanning a member code records the member as present using the server's current time and the academy's local date. The result shows the member's name and check-in time, then offers **Scan next member**. The camera sheet also accepts a QR image if camera access fails. Codes refresh automatically and cannot check in twice on the same day.

## Verification

```powershell
npm run build
npm test
npm run contracts
```

`npm run build` type-checks and builds the frontend. `npm test` runs the FastAPI pytest suite against an isolated PostgreSQL database. `npm run contracts` regenerates and validates the FastAPI OpenAPI client contract.
