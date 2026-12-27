import {PrismaClient} from '@prisma/client'
import assert from 'node:assert/strict'
const db=new PrismaClient()
try {
  const violations=await db.$queryRaw`
    SELECT 'capacity' AS reason,a.id FROM "Actor" a JOIN "Order" o ON o."riderId"=a.id
    WHERE o.status IN ('READY','PICKED_UP') GROUP BY a.id
    HAVING a.role <> 'rider' OR count(*) > a.capacity
    UNION ALL
    SELECT 'broken batch', "batchId" FROM "Order" WHERE "batchId" IS NOT NULL
      GROUP BY "batchId" HAVING count(*)<>2 OR count(DISTINCT "riderId")<>1
        OR count(DISTINCT "restaurantId")<>1 OR count(DISTINCT "batchStop")<>2
    UNION ALL
    SELECT 'duplicate', "orderId" FROM "Offer" WHERE state IN ('OPEN','ACCEPTED')
      GROUP BY "orderId" HAVING count(*)>1
    UNION ALL
    SELECT 'assignment',o.id FROM "Order" o LEFT JOIN "Offer" f
      ON f."orderId"=o.id AND f.state='ACCEPTED'
      WHERE o."riderId" IS DISTINCT FROM f."riderId"
         OR (f.id IS NOT NULL AND (f."acceptedAt" IS NULL OR f."acceptedAt">=f."expiresAt"))
    UNION ALL
    SELECT 'invalid open offer',o.id FROM "Order" o JOIN "Offer" f ON f."orderId"=o.id
      WHERE f.state='OPEN' AND (o.status<>'READY' OR o."riderId" IS NOT NULL)
  `
  assert.deepEqual(violations,[])
  console.log('Dispatch invariant violations: 0')
} finally { await db.$disconnect() }
