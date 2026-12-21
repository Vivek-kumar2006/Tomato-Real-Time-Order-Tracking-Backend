# Tomato Live · Day 1

Express 5, TypeScript, Prisma 6, PostgreSQL and Redis. This milestone provisions actors and verifies their roles. See [architecture](ARCHITECTURE.md) for planned order processing.

## Run locally

Start Docker Desktop in Linux container mode. From the repository root run

```sh
docker compose up --build --wait
docker compose exec -T api node tests/smoke.mjs
```

The build runs TypeScript, Node role tests and Vitest HTTP tests. Startup applies migrations. The smoke test creates four database rows and checks three JWTs. Use `docker compose logs api` for failures and `docker compose down` to stop while keeping data.

[Swagger UI](http://localhost:3000/docs/) · [OpenAPI](http://localhost:3000/openapi.json) · [Liveness](http://localhost:3000/health)

## Try the evaluator in PowerShell

```powershell
$url = 'http://localhost:3000/api'
$body = '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":25.25,"lng":86.98},"rider_capacity":2}'
$a = Invoke-RestMethod "$url/eval/actors" -Method Post -ContentType application/json -Body $body
Invoke-RestMethod "$url/me" -Headers @{Authorization="Bearer $($a.riders[0].token)"}
```

Expect a rider UUID and role rider. Without a token expect 401. Set ENABLE_EVAL=false in .env and rerun Compose to check that the hook disappears and returns 404.

Compose binds only localhost, uses a local database password and generates a signing key once per keys volume. The standalone server defaults evaluation off. For hosting, supply DATABASE_URL, REDIS_URL, a private high-entropy JWT_SECRET (32+ characters) and PORT (default 3000). Enable evaluation only on an isolated test deployment. Anyone with access can create actors. Tokens last 24 hours. No admin credentials are exposed.

For development with Node 22.17+, run npm install, npm run build and npm test. Supply runtime variables in the shell before npm start. Commit the generated package-lock.json after the first successful install.
