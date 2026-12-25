# Day 4 · Dispatch

```mermaid
stateDiagram-v2
    [*] --> Waiting: READY committed
    Waiting --> Open: nearest eligible rider
    Open --> Accepted: conditional assignment
    Open --> Expired: database deadline reached
    Expired --> Waiting: try next rider
    Accepted --> [*]
```

| Failure or race | Expected behaviour |
|---|---|
| Worker dies before commit | PostgreSQL rolls back. Retry the job. |
| Worker dies after offer commit | The offer remains visible. Reconciliation repairs missing timers. |
| Duplicate enqueue | Lock the order and check for an existing offer. Partial unique indexes enforce at most one OPEN and one ACCEPTED per order. |
| Accept at 29.9 seconds | Eligible if the database claim executes before expiry after lock acquisition. |
| Accept at 30.1 seconds | 409 even if the expiry job has not run yet. |
| Two accepts, capacity one | Serialize on the rider row. Recount READY and PICKED_UP assignments after locking. One succeeds. |
| Redis loses jobs | Every 30 seconds reconcile unassigned READY orders without a live offer, including overdue rows. |

Assignment keeps the order READY. Pickup changes it to PICKED_UP. Delivery releases capacity. Location writes keep one position and last-seen score per rider, each O(log N). Redis ranks riders and PostgreSQL owns assignments.

## Scheduling and locking

A relay publishes committed ORDER_READY records in batches of 100 and acknowledges them after queue insertion. Duplicate delivery is safe. The same deployable runs a BullMQ worker with concurrency 12. Empty searches retry after 0.5–2.5 seconds. Radii grow from 1 to 2, 4, 8 and 16 km around the restaurant. Expiry wakes the worker, which rechecks the current order and deadline. No eligible rider leaves the order waiting. The 30 second reconciler also covers lost retries.

Lock order is order row first, rider row second. Candidate selection uses SKIP LOCKED to avoid waiting for a busy rider. Prefer unused riders by distance and revisit expired candidates in oldest-first order after a 30 second cooldown. Count live pending offers against available slots when selecting. This avoids flooding one nearby rider with all the work. Acceptance waits for the rider lock, checks actual active assignments again and checks the expiry with database wall time. This sequence avoids a deadlock between the worker and acceptance. A failed conditional assignment rolls the offer claim back.

The online and distance snapshot comes from Redis at search time. The assignment decision uses PostgreSQL. The queue runs at least once, so an obsolete wake-up must never assign a rider by itself.
