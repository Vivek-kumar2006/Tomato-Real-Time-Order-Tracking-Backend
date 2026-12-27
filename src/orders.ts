import {limit} from './limits.js'
import {changed as notify} from './tracking.js'
import {createHash} from 'node:crypto'
import {Router,json} from 'express'
import type {Order,PrismaClient,Status} from '@prisma/client'
import {z} from 'zod'
import {guard,fail} from './auth.js'
import {roles,type Role} from './roles.js'

const uuid=z.string().uuid().transform(s=>s.toLowerCase())
const point=z.object({lat:z.number().min(-90).max(90),lng:z.number().min(-180).max(180)}).strict()
const checkout=z.object({
  restaurant_id:uuid,total:z.number().int().positive().max(2147483647),dropoff:point.optional()
}).strict()
const change=z.object({status:z.enum(['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED'])}).strict()
const transitions:Record<Status,Partial<Record<Status,Role[]>>>={
  PLACED:{ACCEPTED:['restaurant'],CANCELLED:['customer','restaurant']},
  ACCEPTED:{READY:['restaurant'],CANCELLED:['restaurant']},
  READY:{PICKED_UP:['rider']},
  PICKED_UP:{DELIVERED:['rider']},
  DELIVERED:{},CANCELLED:{}
}
function view(o:Order){
  return {id:o.id,status:o.status,total:o.total,customer_id:o.customerId,
    restaurant_id:o.restaurantId,rider_id:o.riderId,dropoff:o.dropoff,
    payment_status:o.paidAt?'PAID':'PENDING',created_at:o.createdAt.toISOString()}
}
function owns(o:Order,a:{role:Role,id:string}){
  return a.role==='admin'||(a.role==='customer'&&a.id===o.customerId)||
    (a.role==='restaurant'&&a.id===o.restaurantId)||(a.role==='rider'&&a.id===o.riderId)
}

export function orders(db:PrismaClient,secret:string){
  const router=Router()
  router.post('/',guard(secret,['customer']),limit('checkout',600),json({limit:'16kb'}),async(req,res)=>{
    const key=req.get('Idempotency-Key')
    if(!key || !/^[!-~]{1,255}$/.test(key)) return fail(res,400,'INVALID_KEY','Supply a single Idempotency-Key')
    const parsed=checkout.safeParse(req.body)
    if(!parsed.success) return fail(res,400,'INVALID_INPUT',parsed.error.issues[0].message)
    const data=parsed.data
    const customerId:string=res.locals.actor.id
    const restaurantId=data.restaurant_id
    const requestHash=createHash('sha256').update(JSON.stringify(data)).digest('hex')
    const result=await db.$transaction(async tx=>{
      const where={customerId_key:{customerId,key}}
      const reserved=await tx.idempotencyKey.createMany({
        data:[{customerId,key,requestHash}],skipDuplicates:true
      })
      if(!reserved.count){
        const saved=await tx.idempotencyKey.findUniqueOrThrow({where})
        if(saved.requestHash!==requestHash) return null
        return {code:saved.code!,response:saved.response}
      }
      const restaurant=await tx.actor.findFirst({where:{id:restaurantId,role:'restaurant'}})
      if(!restaurant){
        await tx.idempotencyKey.delete({where})
        return undefined
      }
      const {lat,lng}=data.dropoff??await tx.actor.findUniqueOrThrow({where:{id:customerId}})
      const order=await tx.order.create({data:{
        customerId,restaurantId,total:data.total,dropoff:{lat,lng},
        events:{create:{status:'PLACED',actorId:customerId}}
      }})
      const response=view(order)
      await tx.idempotencyKey.update({where,data:{code:201,response}})
      return {code:201,response}
    },{maxWait:15000})
    if(result===null) return fail(res,409,'IDEMPOTENCY_CONFLICT','Key used with different checkout data')
    if(!result) return fail(res,404,'NOT_FOUND','Unknown restaurant')
    res.status(result.code).json(result.response)
  })
  router.get('/:id',guard(secret,roles),async(req,res)=>{
    const parsedId=uuid.safeParse(req.params.id)
    if(!parsedId.success) return fail(res,400,'INVALID_INPUT','Expected order UUID')
    const order=await db.order.findUnique({where:{id:parsedId.data},include:{
      events:{select:{status:true,at:true},orderBy:{id:'asc'}}
    }})
    if(!order) return fail(res,404,'NOT_FOUND','Unknown order')
    if(!owns(order,res.locals.actor)) return fail(res,403,'FORBIDDEN','Order belongs to someone else')
    res.json({...view(order),events:order.events})
  })
  router.post('/:id/status',guard(secret,['restaurant','customer','rider']),limit('transition',1800),json({limit:'16kb'}),async(req,res)=>{
    const actor:{id:string,role:Role}=res.locals.actor
    const input=change.safeParse(req.body)
    const parsedId=uuid.safeParse(req.params.id)
    if(!input.success||!parsedId.success) return fail(res,400,'INVALID_INPUT','Expected order UUID and status')
    const id=parsedId.data
    const status=input.data.status
    const order=await db.order.findUnique({where:{id}})
    if(!order) return fail(res,404,'NOT_FOUND','Unknown order')
    if(!owns(order,actor)) return fail(res,403,'FORBIDDEN','Order belongs to someone else')
    if(status==='CANCELLED'&&actor.role==='customer'&&order.status!=='PLACED')
      return fail(res,409,'CANCELLATION_CLOSED','Customers can only cancel before acceptance')
    const permitted=transitions[order.status][status]
    if(!permitted) return fail(res,409,'INVALID_TRANSITION','Transition unavailable')
    if(!permitted.includes(actor.role)) return fail(res,403,'FORBIDDEN','Role cannot make this change')
    if(status==='ACCEPTED'&&!order.paidAt) return fail(res,409,'PAYMENT_REQUIRED','Payment pending')
    const changed=await db.$transaction(async tx=>{
      const result=await tx.order.updateMany({where:{
        id,status:order.status,customerId:order.customerId,restaurantId:order.restaurantId,riderId:order.riderId,
        ...(status==='ACCEPTED'?{paidAt:{not:null}}:{})
      },data:{status}})
      if(!result.count) return null
      await tx.orderEvent.create({data:{orderId:id,status,actorId:actor.id}})
      if(status==='READY') await tx.outbox.create({data:{orderId:id,type:'ORDER_READY'}})
      const updated=await tx.order.findUniqueOrThrow({where:{id}})
      const next=updated.batchId&&updated.batchStop===1&&status==='DELIVERED'
        ?await tx.order.findUnique({where:{batchId_batchStop:{batchId:updated.batchId,batchStop:2}},select:{id:true}})
        :null
      return {updated,next}
    })
    if(!changed) return fail(res,409,'ORDER_CHANGED','Refresh the order')
    notify(id)
    if(changed.next)notify(changed.next.id)
    res.json(view(changed.updated))
  })
  return router
}
