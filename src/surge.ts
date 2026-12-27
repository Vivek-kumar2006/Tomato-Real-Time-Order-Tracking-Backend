import {Prisma,type PrismaClient} from '@prisma/client'

// This snapshot guides search only. The worker rechecks capacity under row locks.
export async function pressure(db:PrismaClient,shopId:string,local:string[]){
  const ids=local.length?Prisma.sql`ARRAY[${Prisma.join(local)}]::uuid[]`:Prisma.sql`ARRAY[]::uuid[]`
  const [row]=await db.$queryRaw<{waiting:number,free_slots:number}[]>`
    SELECT (SELECT count(*)::int FROM "Order" o
      WHERE o."restaurantId"=${shopId}::uuid AND o.status='READY' AND o."riderId" IS NULL
      AND NOT EXISTS (SELECT 1 FROM "Offer" f WHERE f."orderId"=o.id AND f.state='OPEN'
        AND f."expiresAt">clock_timestamp())) AS waiting,
      COALESCE(sum(GREATEST(0,a.capacity
        -(SELECT count(*) FROM "Order" o WHERE o."riderId"=a.id AND o.status IN ('READY','PICKED_UP'))
        -(SELECT count(*) FROM "Offer" f WHERE f."riderId"=a.id AND f.state='OPEN'
          AND f."expiresAt">clock_timestamp()))),0)::int AS free_slots
      FROM "Actor" a WHERE a.role='rider' AND a.id=ANY(${ids})`
  const surge=row.waiting>=2&&row.waiting>row.free_slots
  return {...row,surge,initial_radius_m:surge?4000:1000}
}

export function searchPolicy(db:PrismaClient){
  // Coalesce bursts for one restaurant. Never cache rider coordinates or eligibility.
  const cache=new Map<string,ReturnType<typeof pressure>>()
  return async(shop:string,local:string[],attempt:number)=>{
    let load=cache.get(shop)
    if(!load){
      load=pressure(db,shop,local)
      cache.set(shop,load)
      setTimeout(()=>cache.delete(shop),1000).unref()
    }
    const {surge,initial_radius_m}=await load
    return {surge,searchRadius:Math.min(16000,initial_radius_m*2**Math.min(attempt,4))}
  }
}
