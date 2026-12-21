# Tomato Live design

## Implemented boundary

Express serves GET /health (process liveness), /docs and /openapi.json. POST /api/eval/actors validates counts, coordinates and capacity before a single atomic Prisma batch. All actors start at the supplied point. A seed coordinate is not a rider heartbeat. GET /api/me returns the verified subject and role.

The guard verifies signature, issuer, audience, expiry and claim types before any protected handler runs. Centralizing the role check keeps permission rules consistent across routes. Future handlers must also check resource ownership. The same response helper formats routing, validation, parser, authentication and unexpected errors as `{"error":{"code":"UNAUTHORIZED","message":"A valid bearer token is required"}}`. Missing or invalid credentials yield 401 and insufficient permissions yield 403.

## Data model

| Table | Keys and purpose |
|---|---|
| Actor (implemented) | UUID, role, seed lat/lng, capacity required only for riders, createdAt |
| orders | id, customer_id, restaurant_id, nullable rider_id, status, total in paise, paid_at, dropoff |
| order_events | order_id, sequence, status, actor_id, time |
| idempotency | unique customer_id + key, request hash, HTTP status and response |
| payment_events | provider event ID primary key, order_id, amount |
| offers | id, order_id, rider_id, state, expires_at, partial unique open offer per order |
| outbox | durable job ID, event, payload, published_at |

## Planned API and state machine

- POST /api/orders creates PLACED. A retry with the same customer, key and payload replays the original response. Changed payload returns 409. Persist key, order and response together to survive concurrent retries.
- POST /api/payments/webhook verifies the timestamp and signature over raw bytes. Deduplicate event IDs and check amount before marking paid in one transaction.
- POST /api/orders/:id/status permits restaurant ACCEPTED after payment, then READY. Only the assigned rider can advance READY to PICKED_UP and then DELIVERED. Assume customer cancellation from PLACED and restaurant cancellation from PLACED or ACCEPTED. CANCELLED and DELIVERED are terminal. Guard updates on prior status and append events atomically.
- POST /api/riders/:id/location updates Redis GEO and last-seen sorted set using server time. Filter at query time when age reaches 60 seconds. Prune stale entries asynchronously.
- GET /api/riders/:id/offers lists unexpired offers. POST /api/riders/:id/offers/:offerId/accept claims one.
- GET /api/orders/:id returns id, status and total. GET /api/orders/:id/track streams SSE with initial snapshot, status, location and ETA based on remaining route distance.
- POST /api/support/ask calls ownership-scoped order and timeline tools. Report unavailable data explicitly and classify observed delays for ops.

## Decisions and invariants for later milestones

1. A single rider_id on orders plus a conditional claim prevents two assignments. Require READY and no existing rider.
2. Serialize claims on the rider row before counting active assigned READY and PICKED_UP orders. Reject at capacity. Use a consistent lock order across writers.
3. Allow only the transitions above. Payment success alone leaves status PLACED until restaurant acceptance.
4. A unique provider event ID makes payment effects happen once even after retries.
5. Each offer lasts 30 seconds. Recheck database wall time after locking. Reject expired claims even if the timeout job runs late.

READY writes an outbox record in the same transaction. A relay enqueues BullMQ jobs for a separate worker, keeping dispatch outside HTTP. Select nearest fresh riders within a configurable radius, retry the next candidate on expiry and recheck capacity on acceptance. Redis accelerates lookups while PostgreSQL owns assignments. Redis is provisioned only on Day 1.
