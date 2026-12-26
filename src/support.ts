import {Router,json} from 'express'
import {z} from 'zod'
import type {PrismaClient} from '@prisma/client'
import type {Redis} from 'ioredis'
import {guard,fail} from './auth.js'
import {eta} from './tracking.js'

const tokens=(s:string)=>s.toLowerCase().match(/[a-z]+/g)??[]
// Multinomial naive Bayes with equal priors and Laplace smoothing.
const samples={
  status:'where where location track tracking rider driver food order status current now reached update',
  eta:'when when arrive arrival how long minutes time eta delivery expected coming soon',
  delay:'why why late late delayed delay delays slow stuck taking forever waiting overdue reason'
}
const vocab=new Set(tokens(Object.values(samples).join(' ')))
function classify(question:string){
  const words=tokens(question).filter(w=>vocab.has(w))
  if(!words.length)return 'unknown'
  return Object.entries(samples).map(([intent,s])=>{
    const bag=tokens(s)
    const score=words.reduce((sum,w)=>sum+Math.log((1+bag.filter(t=>t===w).length)/(bag.length+vocab.size)),0)
    return {intent,score}
  }).sort((a,b)=>b.score-a.score)[0].intent
}

const input=z.object({order_id:z.string().uuid(),question:z.string().trim().min(1).max(500)}).strict()
export function support(db:PrismaClient,redis:Redis,keys:string[],secret:string){
  const router=Router()
  router.post('/ask',guard(secret,['customer','admin']),json({limit:'16kb'}),async(req,res)=>{
    const parsed=input.safeParse(req.body)
    if(!parsed.success)return fail(res,400,'INVALID_INPUT','Expected order_id and question')
    const actor=res.locals.actor
    const intent=classify(parsed.data.question)
    const getOrder=()=>db.order.findFirst({
      where:{id:parsed.data.order_id.toLowerCase(),...(actor.role==='admin'?{}:{customerId:actor.id})},
      include:{restaurant:{select:{lat:true,lng:true}},events:{select:{status:true,at:true},orderBy:{id:'asc'}}}
    })
    const o=await getOrder()
    if(!o)return fail(res,404,'NOT_FOUND','Order not found')
    async function getPosition(id:string){
      const [p,seen]=await Promise.all([redis.geopos(keys[0],id),redis.zscore(keys[1],id)])
      return p[0]&&Date.now()-Number(seen)<60000?{lat:Number(p[0][1]),lng:Number(p[0][0])}:null
    }
    const closed=['CANCELLED','DELIVERED'].includes(o.status)
    const position=o.riderId&&!closed?await getPosition(o.riderId):null
    const seconds=eta(o,position)
    const stage=closed?'CLOSED':!o.paidAt?'PAYMENT_PENDING':
      o.status==='PLACED'?'RESTAURANT_CONFIRMATION':o.status==='ACCEPTED'?'PREPARATION':
      !o.riderId?'AWAITING_RIDER':!position?'STALE_LOCATION':
      o.status==='READY'?'AWAITING_PICKUP':'IN_TRANSIT'
    const elapsed=Math.max(0,Math.floor((Date.now()-(o.events.at(-1)?.at??o.createdAt).getTime())/1000))
    const tools={
      status:()=>position?'Rider at '+position.lat.toFixed(5)+', '+position.lng.toFixed(5)+'.':stage.replaceAll('_',' ')+'.',
      eta:()=>seconds===null?'ETA unavailable.':'Estimated '+Math.ceil(seconds/60)+' minutes remaining.',
      delay:()=>'Current stage is '+stage.replaceAll('_',' ')+'. Order status unchanged for '+elapsed+' seconds. No confirmed cause of delay.',
      unknown:()=>'Ask about order status, ETA or delays.'
    }
    const detail=closed?'':tools[intent as keyof typeof tools]()
    res.json({order_id:o.id,status:o.status,intent,answer:('Order is '+o.status+'. '+detail).trim(),
      eta_seconds:seconds,delay_reason:stage,stage_seconds:elapsed,timeline:o.events})
  })
  return router
}
