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
