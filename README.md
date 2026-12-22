# Tomato Live · Day 2

Express 5, TypeScript, PostgreSQL and Prisma. Redis is provisioned for dispatch. See [architecture](ARCHITECTURE.md) for invariants and future work.

## Run and test

Start Docker Desktop in Linux container mode. From the project root run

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

Then POST /api/orders/{id}/status with the restaurant token and `{"status":"ACCEPTED"}`, followed by `{"status":"READY"}`. A READY order gets an outbox record. Dispatch, assignment, live tracking and support are future work.

## Configuration

Compose binds localhost, generates a JWT key in a private volume and uses the public hackathon signing value for mock payments. Never use this shared test value for real money. Outside Compose supply DATABASE_URL, REDIS_URL, JWT_SECRET (32+ high-entropy characters), WEBHOOK_SECRET and optionally PORT (3000). ENABLE_EVAL defaults off outside Compose. Enable only on isolated test deployments. Anyone with access can create actors. Tokens last 24 hours. No admin token is issued by the hook.

For Node 22.17+ development run npm install, npm run build and npm test. Supply environment variables before npm start.
