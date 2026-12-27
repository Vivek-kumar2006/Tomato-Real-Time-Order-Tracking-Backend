import {limit} from './limits.js'
import {pairReady} from './routes.js'
import {changed} from './tracking.js'
import {Router,type RequestHandler} from 'express'
import {z} from 'zod'
import {type PrismaClient,Prisma} from '@prisma/client'
import {guard,fail} from './auth.js'

type Tx=Prisma.TransactionClient
async function lockReady(tx:Tx,id:string){
  const rows=await tx.$queryRaw<{id:string}[]>`
    SELECT id FROM "Order" WHERE id=${id}::uuid AND status='READY'
    AND "riderId" IS NULL FOR UPDATE`
  return rows.length===1
}
async function active(tx:Tx,riderId:string){
  return tx.order.count({where:{riderId,status:{in:['READY','PICKED_UP']}}})
}

// null means stop. undefined means expand the radius and retry.
export function makeOffer(db:PrismaClient,orderId:string,nearest:string[],policy?:{surge:boolean,searchRadius:number}){
  return db.$transaction(async tx=>{
    if(!await lockReady(tx,orderId))return null
    await tx.$executeRaw`UPDATE "Offer" SET state='EXPIRED'
      WHERE "orderId"=${orderId}::uuid AND state='OPEN' AND "expiresAt"<=clock_timestamp()`
    const existing=await tx.offer.findFirst({where:{orderId,state:'OPEN'}})
    if(existing)return existing

    // Try unvisited riders first. Revisit the least recently offered after a cooldown.
    const history=await tx.offer.findMany({where:{orderId,state:'EXPIRED'},orderBy:{expiresAt:'asc'}})
    const last=new Map(history.map(h=>[h.riderId,h.expiresAt.getTime()]))
    const ids=nearest.filter(id=>(last.get(id)??0)<=Date.now()-30000)
      .sort((a,b)=>(last.get(a)??0)-(last.get(b)??0))
    if(!ids.length)return undefined
    const riders=await tx.$queryRaw<{id:string,capacity:number}[]>`
      SELECT a.id,a.capacity FROM unnest(ARRAY[${Prisma.join(ids)}]::uuid[]) WITH ORDINALITY AS n(id,pos)
      JOIN "Actor" a ON a.id=n.id
      WHERE a.role='rider' AND a.capacity > (
        (SELECT count(*) FROM "Order" o WHERE o."riderId"=a.id AND o.status IN ('READY','PICKED_UP')) +
        (SELECT count(*) FROM "Offer" f WHERE f."riderId"=a.id AND f.state='OPEN' AND f."expiresAt">clock_timestamp())
      ) ORDER BY n.pos LIMIT 1 FOR UPDATE OF a SKIP LOCKED`
    const rider=riders[0]
    if(!rider)return undefined
    // Re-read after locking: another worker may have committed during selection.
    const pending=await tx.offer.count({where:{riderId:rider.id,state:'OPEN',expiresAt:{gt:new Date()}}})
    if(await active(tx,rider.id)+pending>=rider.capacity)return undefined
    return tx.offer.create({data:{orderId,riderId:rider.id,...policy}})
  })
}

class Conflict extends Error {}
async function accept(db:PrismaClient,orderId:string,riderId:string,id:string){
  return db.$transaction(async tx=>{
    // Match the worker's lock order. Any failed condition rolls back the whole claim.
    if(!await lockReady(tx,orderId))throw new Conflict()
    const [rider]=await tx.$queryRaw<{capacity:number}[]>`
      SELECT capacity FROM "Actor" WHERE id=${riderId}::uuid AND role='rider' FOR UPDATE`
    if(!rider||await active(tx,riderId)>=rider.capacity)throw new Conflict()
    const won=await tx.$executeRaw`
      WITH claim AS MATERIALIZED (SELECT clock_timestamp()::timestamptz(3) AS instant)
      UPDATE "Offer" f SET state='ACCEPTED',"acceptedAt"=claim.instant FROM claim
      WHERE f.id=${id}::uuid AND f."orderId"=${orderId}::uuid AND f."riderId"=${riderId}::uuid
        AND f.state='OPEN' AND f."expiresAt">claim.instant`
    if(won!==1)throw new Conflict()
    const updated=await tx.order.updateMany({where:{id:orderId,riderId:null,status:'READY'},data:{riderId}})
    if(updated.count!==1)throw new Conflict()
    return rider.capacity>1?pairReady(tx,riderId,orderId):null
  },{isolationLevel:'ReadCommitted',maxWait:10000})
}

export function offerRoutes(db:PrismaClient,secret:string){
  const router=Router()
  const owner:RequestHandler=(req,res,next)=>{
    if(req.params.id!==res.locals.actor.id)return fail(res,403,'FORBIDDEN','Use your own rider ID')
    next()
  }
  const checks=[guard(secret,['rider']),owner]
  router.get('/:id/route',...checks,limit('route',180),async(_,res)=>{
    const rows=await db.order.findMany({where:{riderId:res.locals.actor.id,status:{in:['READY','PICKED_UP']}},
      select:{id:true,batchId:true,batchStop:true,restaurantId:true,restaurant:{select:{lat:true,lng:true}},dropoff:true,status:true},
      orderBy:[{batchId:'asc'},{batchStop:'asc'},{id:'asc'}]})
    const groups=new Map<string,typeof rows>()
    for(const row of rows){
      const key=row.batchId??row.id
      const group=groups.get(key)??[]
      group.push(row)
      groups.set(key,group)
    }
    res.set('Cache-Control','no-store').json({routes:[...groups.values()].map(group=>({
      batch_id:group[0].batchId,
      pickup:{restaurant_id:group[0].restaurantId,...group[0].restaurant,
        order_ids:group.filter(o=>o.status==='READY').map(o=>o.id)},
      stops:group.map(o=>({order_id:o.id,sequence:o.batchStop??1,dropoff:o.dropoff,status:o.status}))
    }))})
  })
  router.get('/:id/offers',...checks,limit('offers',1200),async(_,res)=>{
    const riderId:string=res.locals.actor.id
    const offers=await db.$queryRaw`
      SELECT id AS offer_id,"orderId" AS order_id FROM "Offer"
      WHERE "riderId"=${riderId}::uuid AND state='OPEN' AND "expiresAt">clock_timestamp()
      ORDER BY "expiresAt",id`
    res.set('Cache-Control','no-store').json({offers})
  })
  router.post('/:id/offers/:offerId/accept',...checks,limit('accept',240),async(req,res)=>{
    const parsed=z.string().uuid().safeParse(req.params.offerId)
    if(!parsed.success)return fail(res,400,'INVALID_INPUT','Expected offer UUID')
    const offer=await db.offer.findUnique({where:{id:parsed.data}})
    if(!offer)return fail(res,404,'NOT_FOUND','Unknown offer')
    if(offer.riderId!==res.locals.actor.id)return fail(res,403,'FORBIDDEN','Offer belongs to another rider')
    try {
      const paired=await accept(db,offer.orderId,offer.riderId,offer.id)
      changed(offer.orderId)
      if(paired)changed(paired)
      res.json({offer_id:offer.id,order_id:offer.orderId,rider_id:offer.riderId})
    } catch(err){
      if(err instanceof Conflict)return fail(res,409,'OFFER_UNAVAILABLE','Offer closed, expired or capacity reached')
      throw err
    }
  })
  return router
}
