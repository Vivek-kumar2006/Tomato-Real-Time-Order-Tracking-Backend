import {limit} from './limits.js'
import {priorStop} from './routes.js'
import {runTools} from './supportRouter.js'
import {Router,json} from 'express'
import {z} from 'zod'
import type {PrismaClient} from '@prisma/client'
import type {Redis} from 'ioredis'
import {guard,fail} from './auth.js'
import {eta} from './tracking.js'

const input=z.object({order_id:z.string().uuid(),question:z.string().trim().min(1).max(500)}).strict()
export function support(db:PrismaClient,redis:Redis,keys:string[],secret:string){
  const router=Router()
  router.post('/ask',guard(secret,['customer','admin']),limit('support',30),json({limit:'16kb'}),async(req,res)=>{
    const parsed=input.safeParse(req.body)
    if(!parsed.success)return fail(res,400,'INVALID_INPUT','Expected order_id and question')
    const actor=res.locals.actor
    const getOrder=()=>db.order.findFirst({
      where:{id:parsed.data.order_id.toLowerCase(),...(actor.role==='admin'?{}:{customerId:actor.id})},
      include:{restaurant:{select:{lat:true,lng:true}},events:{select:{status:true,at:true},orderBy:{id:'asc'}}}
    })
    const o=await getOrder()
    if(!o||(actor.role!=='admin'&&o.customerId!==actor.id))return fail(res,404,'NOT_FOUND','Order not found')
    async function getPosition(id:string){
      const [p,seen]=await Promise.all([redis.geopos(keys[0],id),redis.zscore(keys[1],id)])
      return p[0]&&Date.now()-Number(seen)<60000?{lat:Number(p[0][1]),lng:Number(p[0][0])}:null
    }
    const closed=['CANCELLED','DELIVERED'].includes(o.status)
    const position=o.riderId&&!closed?await getPosition(o.riderId):null
    const seconds=eta({...o,via:await priorStop(db,o)},position)
    const stage=closed?'CLOSED':!o.paidAt?'PAYMENT_PENDING':
      o.status==='PLACED'?'RESTAURANT_CONFIRMATION':o.status==='ACCEPTED'?'PREPARATION':
      !o.riderId?'AWAITING_RIDER':!position?'STALE_LOCATION':
      o.status==='READY'?'AWAITING_PICKUP':'IN_TRANSIT'
    const elapsed=Math.max(0,Math.floor((Date.now()-(o.events.at(-1)?.at??o.createdAt).getTime())/1000))
    const tools={
      timeline:()=>!o.events.length?'I do not have the order history.':o.events.map(e=>e.status+' at '+e.at.toISOString()).join(' → '),
      status:()=>closed?'':position?'Rider at '+position.lat.toFixed(5)+', '+position.lng.toFixed(5)+'.':stage.replaceAll('_',' ')+'.',
      eta:()=>closed?'':seconds===null?'I do not have a current ETA.':'Estimated '+Math.ceil(seconds/60)+' minutes remaining.',
      delay:()=>closed?'':'Current stage is '+stage.replaceAll('_',' ')+'. Order status unchanged for '+elapsed+' seconds. No confirmed cause of delay.',
      unknown:()=> 'I do not have that information. Ask about status, ETA, delays or history.'
    }
    const {intent,detail,provider}=await runTools(parsed.data.question,tools)
    res.json({order_id:o.id,status:o.status,intent,provider,answer:('Order is '+o.status+'. '+detail).trim(),
      eta_seconds:seconds,delay_reason:stage,stage_seconds:elapsed,timeline:o.events})
  })
  return router
}
