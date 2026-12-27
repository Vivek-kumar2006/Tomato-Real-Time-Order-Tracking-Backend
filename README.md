# Tomato Live

[Live API](https://tomato-live-vk2006.onrender.com) · [Swagger](https://tomato-live-vk2006.onrender.com/docs/) · [OpenAPI JSON](https://tomato-live-vk2006.onrender.com/openapi.json) · [Architecture](ARCHITECTURE.md)

Tomato dispatches paid, ready orders to nearby riders and streams delivery progress. One Node.js process runs Express 5, BullMQ and SSE. PostgreSQL owns orders and capacity. Redis handles location and queue traffic.

## API summary

Use JSON and `Authorization: Bearer <token>` unless the access column specifies otherwise. IDs are UUIDs. Amounts are integer paise. Errors use `{"error":{"code":"...","message":"..."}}`.

| Method and path | Access | Result |
|---|---|---|
| GET /health | Public | PostgreSQL and Redis readiness, 503 on failure |
| POST /api/eval/actors | Public when ENABLE_EVAL=true | Provision test identities and JWTs |
| GET /api/me | Any JWT | Check caller |
| POST /api/orders | Customer, Idempotency-Key | Create or replay checkout |
| GET /api/orders/{id} | Order participants or admin | Current order and history |
| POST /api/payments/webhook | X-Signature | Verify payment on raw bytes |
| POST /api/orders/{id}/status | Authorized actor for transition | Advance or cancel with a status field |
| POST /api/riders/{id}/location | Same rider | Update lat and lng |
| POST /api/riders/{id}/online | Same rider | Set online boolean |
| GET /api/riders/{id}/route | Same rider | Active pickup groups and ordered stops |
| GET /api/restaurants/{id}/dispatch | Same restaurant or admin | Demand, nearby free slots and surge decisions |
| GET /api/riders/{id}/offers | Same rider | List active offer_id and order_id pairs |
| POST /api/riders/{id}/offers/{offerId}/accept | Same rider | Claim before expiry |
| GET /api/orders/{id}/track | Customer owner or admin | SSE snapshot and updates |
| POST /api/support/ask | Customer owner or admin | Grounded status, ETA and history |

## Evaluation hooks

The actor request below returns riders (id, token, capacity), restaurants and customers (id, token). Send a location before polling offers. The mock provider signs the exact request body. Use only synthetic data on this public demo. A successful payment unlocks restaurant acceptance and leaves status PLACED.

## Run and test

Clone this repository and open its root directory. Start Docker Desktop in Linux container mode. From the project root run

```sh
docker compose up --build --wait
docker compose exec -T api node tests/smoke.mjs
docker compose exec -T api node tests/orders.mjs
```

The image build runs TypeScript, Vitest and the role tests. Startup applies migrations. Run the scripts against a disposable evaluation database because each run creates actors and orders. Use docker compose down to stop services while retaining data.

[Swagger](http://localhost:3000/docs/) · [OpenAPI](http://localhost:3000/openapi.json) · [Health](http://localhost:3000/health)

## Try a checkout from PowerShell

```powershell
$url = 'http://localhost:3000/api'
$body = '{"riders":1,"restaurants":1,"customers":1,"near":{"lat":25.25,"lng":86.98},"rider_capacity":2}'
$a = Invoke-RestMethod "$url/eval/actors" -Method Post -ContentType application/json -Body $body
$auth = @{Authorization="Bearer $($a.customers[0].token)"}
$headers = $auth.Clone()
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
$cart = @{restaurant_id=$a.restaurants[0].id;total=50000;dropoff=@{lat=25.27;lng=86.99}} | ConvertTo-Json
$order = Invoke-RestMethod "$url/orders" -Method Post -Headers $headers -ContentType application/json -Body $cart
Invoke-RestMethod "$url/orders/$($order.id)" -Headers $auth
```

Repeat the order POST with the same headers to see the original 201 response. A different total with that key returns 409. GET returns the current state and events. Customers, the owning restaurant, the assigned rider and admins can read an order.

## Confirm payment and advance

The mock checkout accepts a positive integer total in paise from the test client because the brief provides no catalog. A production checkout must calculate prices on the server. Missing dropoff defaults to the customer's seed point.

POST /api/payments/webhook accepts application/json. Use a unique event id, type payment.succeeded and data containing order_id and amount equal to the stored total. X-Signature takes t=<Unix seconds>,v1=<64 hex digits>. Sign the timestamp, dot and exact JSON bytes with HMAC-SHA256. See the send helper in [the integration test](tests/orders.mjs) for a repeatable demonstration. The endpoint uses the signature in place of a user JWT.

Then POST /api/orders/{id}/status with the restaurant token and `{"status":"ACCEPTED"}`, followed by `{"status":"READY"}`. A READY order gets an outbox record. A BullMQ worker dispatches it asynchronously. Tracking is live via SSE. 

## Configuration

Compose binds localhost, generates a JWT key in a private volume and uses the public hackathon signing value `whsec_aiopen_r2_test` for mock payments. Never use this shared test value for real money. Outside Compose supply DATABASE_URL, REDIS_URL, JWT_SECRET (32+ high-entropy characters), WEBHOOK_SECRET and optionally PORT (3000). ENABLE_EVAL defaults off outside Compose. Enable only on isolated test deployments. Anyone with access can create actors. Tokens last 24 hours. No admin token is issued by the hook.

For Node 22.17+ development run npm install, npm run build and npm test. Supply environment variables before npm start.

## Rider locations

After creating actors with the PowerShell example above, send a ping every five seconds.

```powershell
$rider = $a.riders[0]
$headers = @{Authorization="Bearer $($rider.token)"}
Invoke-RestMethod "$url/riders/$($rider.id)/location" -Method Post -Headers $headers -ContentType application/json -Body '{"lat":25.25,"lng":86.98}'
Invoke-RestMethod "$url/riders/$($rider.id)/online" -Method Post -Headers $headers -ContentType application/json -Body '{"online":true}'
```

Only the rider's own JWT works. POST /api/riders/:id/location accepts numeric latitude within ±85.05112878 and longitude within ±180. A successful write returns 200 with {"ok":true}. POST /api/riders/:id/online with {"online":true} clears the off-duty status. A ping less than 60 seconds old is always required. Actor creation alone never establishes presence.

### Verify locations and measure throughput

Run on an isolated Compose stack with ENABLE_EVAL=true. The benchmark creates test actors and reads global Redis command counters. Other writers can distort the counts.

```sh
docker compose exec -T api node tests/locations.mjs
docker compose exec -T api node tests/pings.mjs 4
docker compose exec -T redis redis-cli INFO commandstats
```

The location suite uses real Redis with a controlled clock for expiry. The benchmark staggers 100 riders by 50 ms. Each sends four updates on a five-second schedule. PING_REPORT reports client-observed HTTP p95 in milliseconds, elapsed time and before/after command deltas. The counters measure GEOADD, ZADD, MULTI and EXEC in the location transaction. A separate Redis quota check runs before each ping and is included in HTTP latency but excluded from these four counters. The measurement excludes actor creation. It is a short single-host test.

Nearby search stays internal to avoid exposing rider locations. Use locations.nearby({lat:25.25,lng:86.98}, 3000) in a worker for a 3 km search. Results are ordered by distance in metres. Capacity checks and offer selection belong to dispatch.

[Historical sample before rate limiting](https://github.com/Vivek-kumar2006/Tomato-Real-Time-Order-Tracking-Backend/actions/runs/51404604127) · 100 riders, 400 successful pings in 19.95 seconds, HTTP p95 2.61 ms, 400 calls each to GEOADD, ZADD, MULTI and EXEC. This measures the local container network, excluding mobile and public internet latency.

## Dispatch

Start with docker compose up --build --wait. The API process also hosts a BullMQ worker, a 250 ms outbox relay and a 30 s reconciler. Use a dedicated Redis instance with no eviction. See [dispatch decisions](DISPATCH.md).

1. Send the rider's location every five seconds near the restaurant. Make a paid order READY.
2. Poll GET /api/riders/{id}/offers using that rider's bearer token. Each entry in offers has offer_id and order_id.
3. Within 30 seconds POST /api/riders/{id}/offers/{offerId}/accept using the same token. No request body is needed. Success returns 200 with offer_id, order_id and rider_id. A closed or late offer or a full rider returns 409. Cross-rider access returns 403.
4. Confirm rider_id via GET /api/orders/{id}. The assigned rider advances the order to PICKED_UP then DELIVERED.

Run only on an isolated evaluation stack. The test creates paid READY fixtures directly, including five competing offers to force a capacity race, and waits for real expiry.

```sh
docker compose exec -T api node tests/dispatch.mjs
docker compose exec -T api node tests/invariants.mjs
```

Run the Day 3 command-counter benchmark on a fresh stack before creating orders. BullMQ also uses Redis sorted sets and can affect global command counts.

## Dispatch bonuses

### Two deliveries on one route

Accept two READY orders at the same restaurant with the same rider before pickup. When the drop-offs are within 1.5 km and the extra journey for the farther customer is at most 500 m, the API creates a shared pickup and recommends the nearer drop-off first. For example, use a pickup at (25, 87) with drop-offs at (25.005, 87) and (25.009, 87.004). Incompatible deliveries stay separate. Each order still needs its own pickup and delivery updates.

```powershell
Invoke-RestMethod "$url/riders/$($rider.id)/route" -Headers @{Authorization="Bearer $($rider.token)"} | ConvertTo-Json -Depth 8
```

Each route has a nullable batch_id, pickup with order_ids still awaiting pickup, and stops with order_id, sequence, dropoff and status. Delivered stops disappear. Customers see an ETA accounting for an outstanding earlier stop without receiving another customer's order details.

### Surge-aware search

```powershell
$shop = $a.restaurants[0]
Invoke-RestMethod "$url/restaurants/$($shop.id)/dispatch" -Headers @{Authorization="Bearer $($shop.token)"}
```

The restaurant dashboard endpoint returns waiting, free_slots, surge, initial_radius_m and surge_offers (all-time count of this restaurant's offers made during surge). At least two READY orders without a rider or valid offer, exceeding nearby spare slots, trigger a 4 km initial search instead of 1 km. Nearest-first ordering, the 16 km cap and the 30-second claim deadline still apply.

### Rate limits

Limits use independent 60-second windows per authenticated actor and category across replicas. The public evaluation hook has one shared budget. Its cost is the number of actors requested, with a minimum of 10 credits per call.

| Category | Budget |
|---|---:|
| Support | 30 |
| Location and online status combined | 120 |
| Offer polling | 1,200 |
| Offer claims | 240 |
| Route reads | 180 |
| Restaurant pressure reads | 120 |
| Checkout | 600 |
| Status changes | 1,800 |
| Evaluation provisioning | 10,000 credits |

Read RateLimit-Limit, RateLimit-Remaining and RateLimit-Reset (seconds). HTTP 429 returns error.code RATE_LIMITED and Retry-After in seconds. Payment webhooks, SSE, order reads, identity, health and documentation are outside these quotas.

### Verify the bonuses

Run `docker compose exec -T api node tests/bonus.mjs` after rebuilding with `docker compose up --build --wait`. The test uses only HTTP. It creates synthetic actors, signs payments, completes four orders, checks owner access, compares ETAs, verifies demand and recovery, and exhausts a test customer's support quota. Use an isolated evaluation deployment.

## Live tracking

Open a second PowerShell terminal with the customer token and order URL from checkout, or run this in the same shell before advancing the order elsewhere.

```powershell
curl.exe -N -H "Authorization: Bearer $($a.customers[0].token)" "$url/orders/$($order.id)/track"
```

GET /api/orders/{id}/track with the owning customer or admin bearer token. Use curl -N to disable client buffering. Browser EventSource may use ?token= instead. Prefer headers and redact query strings in access logs. Never share the URL containing a token.

- snapshot on connect or reconnect contains id, status, rider_id, location and eta_seconds.
- status announces state or rider assignment. location carries lat and lng. eta carries eta_seconds, null when unavailable and zero on delivery.
- Heartbeats are comments every 20 seconds. Stop reconnecting on DELIVERED or CANCELLED. A reconnect gets current state regardless of Last-Event-ID.

## Render deployment and checks

Use render.yaml as a Blueprint with a dedicated PostgreSQL DATABASE_URL including TLS from your database provider. Use a database that will remain available for the full evaluation period. The Blueprint creates a Docker web service and private Redis-compatible Key Value instance. Only use these public test credentials and ENABLE_EVAL on isolated demo data. Free plans offer no uptime guarantee. Keep one API replica.

Run the test against an isolated live deployment using Node 22. It creates evaluation data and completes a real mock checkout. Run the optional second command once with CRON_JOB_API_KEY set privately to create a ten-minute readiness check.

```sh
node tests/tracking.mjs https://tomato-live-vk2006.onrender.com
node scripts/monitor.mjs https://YOUR-DEPLOYMENT
```

GET /health runs SELECT 1 and Redis PING. A failing dependency returns 503.

## Order support

POST /api/support/ask with the owning customer or admin bearer token and JSON
`{"order_id":"<uuid>","question":"Why is it late?"}`.
A small local multinomial naive Bayes classifier routes English questions to status, ETA, timeline or delay tools. No external model key is needed. Training examples are embedded in src/support.ts. Unrecognized vocabulary returns guidance. Ambiguous phrasing can select the wrong tool. The database lookup enforces ownership before reading rider coordinates. Tool responses use the stored timeline and the same freshness and ETA rules as SSE. The ops field delay_reason identifies the current stage or missing signal. It does not establish lateness, traffic conditions or fault. stage_seconds measures time since the last order status event.

### Optional model routing

Without GOOGLE_API_KEY, questions stay local. Set this secret privately in Render or the Compose environment to enable [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling). GEMINI_MODEL defaults to gemini-3.1-flash-lite. The API verifies ownership before contacting Google. Only the question, fixed instructions, tool declarations, model history and tool availability flags go to Google. Avoid personal information in questions. The service adds no JWT, order records, coordinates or actual tool results to the prompt.

The response field provider is gemini when a valid model-selected tool produced the result and local when the local classifier supplied it. The API accepts at most three distinct argument-free tools over three rounds with one five-second deadline and 256 output tokens per round. Single questions finish after the first selection. Compound phrasing can trigger additional rounds. Signed model parts are preserved for follow-up calls. The server ignores generated prose. Failed requests use local classification if no tool was selected. Unknown and unauthorized customer orders return 404 before inference. Test a configured evaluation deployment with `node tests/gemini.mjs https://YOUR-DEPLOYMENT`. This creates and cancels one synthetic order and verifies Gemini selections for timeline, status and delay.

## Reproduce the workload

Run `node scripts/simulate.mjs http://localhost:3000` against a fresh isolated evaluation stack with the default webhook secret or matching WEBHOOK_SECRET. This creates persistent test data. It moves 100 riders approximately every five seconds, pays for 200 orders, polls for offers concurrently with checkout, counts rejected claims separately, checks unique acceptance and capacity, then completes deliveries. Do not run competing simulations in the same radius.

[Live API docs](https://tomato-live-vk2006.onrender.com/docs/) · [Readiness](https://tomato-live-vk2006.onrender.com/health)

## Evaluation monitoring

[Readiness runs](https://github.com/Vivek-kumar2006/Tomato-Real-Time-Order-Tracking-Backend/actions/workflows/readiness.yml) check the public endpoint at ten-minute intervals during evaluation. The workflow also runs on changes to its own file. It stops probing after January 31, 2027 IST. Scheduling delays, free compute quotas and cold starts can interrupt availability. The cron-job.org script above is an alternative. Avoid running duplicate monitors.

Run `docker compose exec -T api node tests/invariants.mjs` after the local simulator to check persisted assignments. The public simulator checks accepted IDs and capacity through HTTP. It has no direct database access.
