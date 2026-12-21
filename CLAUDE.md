# Contributor guide

Node 22, Express 5, TypeScript ESM, Zod, Prisma/PostgreSQL, Redis. See README for commands. src/app.ts wires routes, auth.ts and roles.ts enforce identity, server.ts owns environment and persistence, docs.ts describes live routes. Migrations live under prisma and contracts under tests.

Run npm run build and npm test, then docker compose up --build --wait and docker compose exec -T api node tests/smoke.mjs. Add tests before new features.

Preserve one rider per order, capacity bounds, legal transitions, once-only payment effects and 30-second offer validity. Never dispatch in HTTP, trust request roles, expose secrets, parse payment JSON before verifying raw bytes, or use Redis as the assignment authority. Leave initial offer acceptance, candidate selection and webhook verification implementations to Vivek for review.
