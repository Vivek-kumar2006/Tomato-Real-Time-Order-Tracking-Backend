# Tomato Live

## Boundaries

src/app.ts mounts the evaluation actor hook, health, Swagger and JWT middleware. src/orders.ts handles checkout and lifecycle. src/payments.ts owns the raw signed webhook. src/server.ts validates configuration and connects Prisma. All HTTP errors use the same error.code and error.message envelope. JWT verification establishes identity before protected handlers check ownership.

## Storage and invariants

| Table | Purpose |
|---|---|
| Actor | UUID, role, seed coordinates, capacity for riders |
| Order | Customer, restaurant, optional rider, total in paise, dropoff, current status, paidAt |
| IdempotencyKey | Customer and key form the primary key. The request hash, HTTP code and body survive retries. |
| OrderEvent | One row per lifecycle state reached. The sequence ID orders the timeline. |
| PaymentEvent | Unique provider ID and a partial unique index limiting applied payments to one per order |
| Outbox | One durable ORDER_READY record per order |

## Decisions

1. A checkout uses the customer JWT subject and a client key. Zod produces fields in schema order before hashing. A unique insertion inside the transaction arbitrates concurrent claims. Under PostgreSQL Read Committed a losing insert can read the winner in its next query. A different hash yields 409. The winner commits the order, PLACED event and response together. Keys are retained throughout evaluation. A new checkout needs a new key.
2. The mock provider authenticates bytes. JSON parsing can alter spaces and property ordering. Verify HMAC on the timestamp, period and raw Buffer before parsing. Check the header shape before constant-time comparison of equal-length bytes. Reject timestamps more than 300 seconds away in either direction. This tolerance is an assumption.
3. Validate the event and amount, then reserve the provider ID and conditionally set paidAt together. Duplicate deliveries return 200 without a second effect. A conflicting event ID yields 409. A different ID for a paid order is recorded without applying a second payment. Late payment on a cancelled order leaves it cancelled and flags reconciliation in the response. Refund automation is out of scope.
4. Assume payment unlocks restaurant acceptance. Payment alone leaves the order PLACED. The owning restaurant advances PLACED to ACCEPTED to READY. The assigned rider advances READY to PICKED_UP to DELIVERED. Assume customers can cancel their own PLACED orders and restaurants can cancel PLACED or ACCEPTED orders. CANCELLED and DELIVERED are terminal.
5. A conditional update checks the previously read state and ownership again. Only the winning transition appends history. READY writes the outbox in the same transaction so the relay can retry queue publication after a crash.

## Dispatch and tracking

[The dispatch relay](DISPATCH.md) publishes jobs to BullMQ. The worker selects nearby riders from Redis GEO with pings less than 60 seconds old. Expire offers at 30 seconds using database time even if timeout processing runs late. Serialize capacity checks on the rider row and claim only READY orders without riders. Count assigned READY and PICKED_UP orders toward capacity. No dispatch in HTTP. A seeded coordinate is not a heartbeat.

SSE fits the one-way feed. Riders already publish over HTTP. The single API process maps subscribed orders to clients and riders to active subscriptions. Status and assignment notifications follow commits. Pings fan out without SQL, coalescing movement to one location/ETA pair per second per order stream. Status changes bypass throttling. Close listeners release timers and maps. A restart drops connections. Reconnect reauthorizes and rebuilds from PostgreSQL and Redis with a fresh snapshot instead of replaying ephemeral event IDs. Multiple replicas would need shared pub/sub.

ETA uses haversine metres at 5 m/s plus remaining assumed 15 minutes of prep from placement until READY. Include the pickup leg when assigned before pickup. After pickup use only rider-to-dropoff distance. This excludes road traffic and dispatch waiting time. After 60 seconds of silence an assigned rider's ETA becomes unknown. Delivery reports zero. 

## Rider location storage

The API shares an ioredis client. The location route checks the rider JWT and validates coordinates before sending two writes in a pipelined Redis transaction. GEOADD receives longitude first. ZADD uses server receipt time in milliseconds. The rider UUID identifies both members so updates replace prior values. No SQL, historical inserts or dispatch work occur in the ping handler.

- {tomato:city}:positions stores the latest coordinates.
- {tomato:city}:last_seen stores the latest heartbeat as a sorted-set score.
- {tomato:city}:offline is an explicit opt-out set managed by the rider's online endpoint.

The keys share a cluster hash tag. A Lua read runs GEOSEARCH ASC WITHDIST within a positive radius capped at 50 km, checks ZSCORE > now - 60000 and excludes SISMEMBER matches. One script keeps distances and freshness consistent. Stale rows remain stored but disappear from results at exactly 60 seconds. Returning to online status does not refresh the timestamp. Redis is ephemeral in this local deployment. Restarting it clears positions and explicit opt-outs. A production off-duty preference would need persistence.

Two O(log N) position and freshness writes per ping plus a constant-time quota check use O(N) storage for N distinct riders, including stale entries. Search costs grow with density and sorting. The script blocks Redis while examining matches, so keep radii small. If density grows, split keys by city or cell, query neighbouring cells across boundaries, deduplicate and merge by distance. Use a common clock across instances.

## Order support

POST /api/support/ask with the owning customer or admin bearer token and JSON
`{"order_id":"<uuid>","question":"Why is it late?"}`.
A small local multinomial naive Bayes classifier routes English questions to status, ETA, timeline or delay tools. No external model key is needed. Training examples are embedded in src/support.ts. Unrecognized vocabulary returns guidance. Ambiguous phrasing can select the wrong tool. The database lookup enforces ownership before reading rider coordinates. Tool responses use the stored timeline and the same freshness and ETA rules as SSE. The ops field delay_reason identifies the current stage or missing signal. It does not establish lateness, traffic conditions or fault. stage_seconds measures time since the last order status event.

### Optional model routing

Without GOOGLE_API_KEY, questions stay local. Set this secret privately in Render or the Compose environment to enable [Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling). GEMINI_MODEL defaults to gemini-3.1-flash-lite. The API verifies ownership before contacting Google. Only the question, fixed instructions, tool declarations, model history and tool availability flags go to Google. Avoid personal information in questions. The service adds no JWT, order records, coordinates or actual tool results to the prompt.

The response field provider is gemini when a valid model-selected tool produced the result and local when the local classifier supplied it. The API accepts at most three distinct argument-free tools over three rounds with one five-second deadline and 256 output tokens per round. Single questions finish after the first selection. Compound phrasing can trigger additional rounds. Signed model parts are preserved for follow-up calls. The server ignores generated prose. Failed requests use local classification if no tool was selected. Unknown and unauthorized customer orders return 404 before inference. Test a configured evaluation deployment with `node tests/gemini.mjs https://YOUR-DEPLOYMENT`. This creates and cancels one synthetic order and verifies Gemini selections for timeline, status and delay.

## Batching and demand

The worker still ranks eligible riders by pickup distance. Pairing occurs on the second successful claim inside the same transaction, after locking the rider and verifying capacity. Look only at that rider's unbatched READY orders at this pickup. For stops A and B with direct distances a and b, the shorter two-stop route measures min(a,b) + distance(A,B). Reject a gap above 1,500 m or a detour over max(a,b) above 500 m. Choose the smallest detour and break equal-distance ties by order ID. These distances use haversine geometry.

A conditional write skips pairing if another request already picked up the earlier order. A UUID and distinct stop numbers persist on both rows, protected by a check constraint and unique index. The invariant checker audits pair size, restaurant and rider. Delivery sequence is advisory so clients can still advance each order independently. The second stop's ETA uses the first drop-off until that order is delivered. Only the rider route endpoint exposes both stops.

Surge compares unassigned READY orders without a live offer at one restaurant with total spare slots among online riders within 1 km. Subtract active deliveries and unexpired offers per rider, flooring at zero. If demand is at least two and exceeds slots, start at 4 km and double on retries up to 16 km. One worker process shares a pressure calculation per restaurant for one second. The restaurant endpoint samples fresh values. Offer rows retain the actual decision and radius. A stale estimate can change search cost but cannot override eligibility, row locks or the assignment limit. This is a local heuristic. It does not forecast traffic or change prices.

## Admission control

One Redis Lua operation per limited request consumes credits and sets expiry on first use. Keys use verified JWT subjects or a shared evaluation bucket independent of proxy headers. Rejections never extend the deadline. Fixed windows permit boundary bursts. Redis loss can clear counters. Support and provisioning return 503 when quota checks fail. Other limited routes continue to their normal checks, including the Redis dependency for locations. This protects the checkout path from quota-store interruptions. See [quotas](README.md#rate-limits).

## Failure modes and recovery

| Failure | Behaviour and recovery |
|---|---|
| Two riders race, or one rider accepts concurrent orders | Lock the order then the rider. Check active load and conditionally claim before database expiry. Losing claims return 409. |
| Crash between READY and enqueue | A 250 ms relay reads up to 100 unpublished rows. It marks them published only after enqueue. Repeated jobs recheck state under lock. |
| Queue lost or delayed | Every 30 seconds reconciliation finds unassigned READY orders without a valid offer. The worker starts at 1 km (4 km in surge) and can expand to 16 km. Offer expiry uses database time independently of timers. |
| Redis restarts | Riders must ping again. Explicit opt-outs can be lost. PostgreSQL retains accepted assignments. A failed location write returns 503. |
| PostgreSQL unavailable | Readiness fails. Retry checkout using the original key and webhook using the same event ID with a fresh signature. |
| API sleeps or restarts | Dispatch pauses and open streams disconnect. Reconnect for a new snapshot. No event-by-event replay guarantee. |
| Model times out or emits invalid calls | Local intent selection and server-side facts remain available. |

## Capacity and trade-offs

50,000 orders per day averages about 0.58 checkouts per second. Meal peaks and rider density matter more than that average. At five-second intervals, 100 riders generate about 20 pings per second. Each active stream consumes process memory and a connection. One replica avoids cross-process subscription coordination but shares CPU between HTTP and 12 worker slots.

Scale HTTP and workers separately after adding shared notifications for SSE. Partition dense geo searches by area, measure queue age and database lock waits, and monitor connection pool saturation. A popular rider's claims must still serialize. Archive old history and published outbox rows with a defined retention policy. Continuous polling and readiness probes can keep serverless PostgreSQL active, so track compute hours as well as request counts.

The simulator checks unique acceptance and capacity for 200 orders. It does not certify the 300-order two-minute target. See [run instructions](README.md#reproduce-the-workload).
