import {createHmac,timingSafeEqual} from 'node:crypto'
import {Router,raw} from 'express'
import type {PrismaClient} from '@prisma/client'
import {z} from 'zod'
import {fail} from './auth.js'

export function verifyWebhookSignature(body:Buffer,header:string,secret:string){
  const parts=/^t=([0-9]{1,12}),\s*v1=([a-fA-F0-9]{64})$/.exec(header)
  if(!parts||!Buffer.isBuffer(body)||!secret) return false
  const [,timestamp,hex]=parts
  const expected=createHmac('sha256',secret).update(timestamp+'.').update(body).digest()
  // Exactly 64 hex digits above guarantee 32 bytes on both sides.
  return timingSafeEqual(expected,Buffer.from(hex,'hex')) &&
    Math.abs(Math.floor(Date.now()/1000)-Number(timestamp))<=300
}

const payment=z.object({
  id:z.string().min(1).max(255).regex(/^[^\x00]+$/),
  type:z.literal('payment.succeeded'),
  data:z.object({order_id:z.string().uuid().transform(v=>v.toLowerCase()),amount:z.number().int().positive().max(2147483647)})
})
export function payments(db:PrismaClient,secret:string){
  const router=Router()
  router.post('/webhook',raw({type:'application/json',inflate:false,limit:'16kb'}),async(req,res)=>{
    if(!verifyWebhookSignature(req.body,req.get('X-Signature')??'',secret))
      return fail(res,400,'INVALID_SIGNATURE','Invalid or expired signature')
    let value:unknown
    try {value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(req.body))}
    catch {return fail(res,400,'INVALID_INPUT','Invalid JSON')}
    const parsed=payment.safeParse(value)
    if(!parsed.success) return fail(res,400,'INVALID_INPUT','Invalid payment event')
    const {id,data:{order_id:orderId,amount}}=parsed.data
    const outcome=await db.$transaction(async tx=>{
      const order=await tx.order.findUnique({where:{id:orderId}})
      if(!order) return 'missing'
      if(order.total!==amount) return 'mismatch'
      const reserved=await tx.paymentEvent.createMany({data:[{id,orderId,amount}],skipDuplicates:true})
      if(!reserved.count){
        const prior=await tx.paymentEvent.findUniqueOrThrow({where:{id}})
        return prior.orderId===orderId&&prior.amount===amount?'duplicate':'conflict'
      }
      // A second distinct notification cannot replace the first paid timestamp.
      const update=await tx.order.updateMany({where:{id:orderId,paidAt:null,total:amount},data:{paidAt:new Date()}})
      if(!update.count) return 'already_paid'
      await tx.paymentEvent.update({where:{id},data:{applied:true}})
      // Capture late payments without reopening cancelled orders.
      const current=await tx.order.findUniqueOrThrow({where:{id:orderId}})
      return current.status==='CANCELLED'?'reconciliation_required':'paid'
    })
    if(outcome==='missing') return fail(res,404,'NOT_FOUND','Unknown order')
    if(outcome==='mismatch') return fail(res,422,'AMOUNT_MISMATCH','Amount differs from order total')
    if(outcome==='conflict') return fail(res,409,'EVENT_CONFLICT','Event ID already used')
    res.json({result:outcome})
  })
  return router
}
