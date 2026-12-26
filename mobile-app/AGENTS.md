# Repository Guidelines

## Project Structure & Module Organization

This repository contains the AMS mobile check-in application. The Vite/React
frontend is in `src/`: `main.tsx` owns the application UI and `style.css` owns
its styles. Static installable-web-app assets live in `public/`. Root-level
configuration includes `vite.config.ts` and `tsconfig*.json`.

The supporting runtime is kept in `runtime/`:

- `runtime/api/ams_api/` — FastAPI application, database access, and business logic.
- `runtime/api/prisma/migrations/` — ordered PostgreSQL migrations.
- `runtime/api-client/` — generated OpenAPI types and the TypeScript API client.
- `runtime/api/tests/` and `runtime/tests/tests/e2e/` — backend and browser tests.
- `runtime/scripts/` — local database, development, contract, and test helpers.

Keep frontend changes in `src/`; do not edit generated API schemas manually.

## Build, Test, and Development Commands

Run `npm install` once, then copy `.env.example` or
`.env.local-postgres.example` to `.env` and supply local database values.

- `npm run dev` starts the frontend on port 5175 with the external PostgreSQL API.
- `npm run dev:api` starts only the API on port 3104.
- `npm run dev:preview-db` starts the frontend with the isolated preview database.
- `npm run typecheck` checks TypeScript without writing output.
- `npm run build` type-checks and produces the Vite production bundle.
- `npm test` runs backend integration tests against an ephemeral PostgreSQL instance.
- `npm run contracts` validates the generated API contract.

## Coding Style & Naming Conventions

Use TypeScript with React function components and Python 3.12 for the API.
Follow the surrounding compact style: two-space indentation in TypeScript and
four spaces in Python. Use `camelCase` for TypeScript variables/functions,
`PascalCase` for React components and types, and `snake_case` for Python
modules/functions. Name tests `test_*.py` and Playwright specs `*.spec.ts`.
There is no configured formatter or linter; match nearby code and run the
type-check before submitting.

## Testing Guidelines

Add the smallest focused regression test for behavior changes. Put API tests
under `runtime/api/tests/`; put browser flows under `runtime/tests/tests/e2e/`.
Run `npm test` for API changes and `npm run build` for frontend changes.

## Commit & Pull Request Guidelines

The history currently uses short imperative subjects, for example `Initial
mobile check-in app`. Keep commits scoped and describe the user-visible change.
PRs should state the problem, testing performed, linked issue (when present),
and screenshots for UI changes. Never commit `.env` files, credentials, or
local database artifacts.
