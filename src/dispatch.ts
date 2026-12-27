import {searchPolicy} from './surge.js'
import {Queue,Worker} from 'bullmq'
import type {PrismaClient} from '@prisma/client'
import type {Locations} from './locations.js'
import {makeOffer} from './offers.js'

type Task={orderId:string,attempt:number}
export function startDispatch(db:PrismaClient,locations:Locations,url:string){
  const uri=new URL(url)
  const connection={
    host:uri.hostname,port:Number(uri.port||6379),db:Number(uri.pathname.slice(1)||0),
    username:decodeURIComponent(uri.username)||undefined,password:decodeURIComponent(uri.password)||undefined,
    ...(uri.protocol==='rediss:'?{tls:{}}:{})
  }
  const name='tomato-dispatch'
  const queue=new Queue<Task>(name,{connection,defaultJobOptions:{
    attempts:5,backoff:{type:'exponential',delay:500},removeOnComplete:true,removeOnFail:true
  }})
  const policyFor=searchPolicy(db)
  const worker=new Worker<Task>(name,async job=>{
    const {orderId,attempt}=job.data
    const o=await db.order.findUnique({where:{id:orderId},include:{restaurant:true}})
    if(!o||o.status!=='READY'||o.riderId)return
    const pickup={lat:o.restaurant.lat,lng:o.restaurant.lng}
    const local=await locations.nearby(pickup,1000)
    const policy=await policyFor(o.restaurantId,local.map(c=>c.id),attempt)
    const candidates=policy.searchRadius===1000?local:await locations.nearby(pickup,policy.searchRadius)
    const result=await makeOffer(db,orderId,candidates.map(c=>c.id),policy)
    if(result===null)return
    const delay=result?Math.max(10,result.expiresAt.getTime()-Date.now()):Math.min(5000,500*(attempt+1))
    const task={orderId,attempt:Math.min(4,attempt+1)}
    // Alternate IDs because BullMQ retains the currently active job until return.
    const slot=job.id?.endsWith('-a')?'b':'a'
    const key=result?'expiry-'+result.id:'retry-'+orderId
    await queue.add(result?'expire':'retry',task,{delay,jobId:key+'-'+slot,removeOnFail:true})
  },{connection,concurrency:12})
  queue.on('error',err=>console.error('Dispatch queue',err.message))
  worker.on('error',err=>console.error('Dispatch worker',err.message))
  worker.on('failed',(job,err)=>console.error('Dispatch failed',job?.id,err.message))

  // Publish first. A crash before acknowledgement can duplicate work, never lose it.
  async function relay(){
    const rows=await db.outbox.findMany({where:{type:'ORDER_READY',publishedAt:null},
      orderBy:{id:'asc'},take:100})
    if(!rows.length)return
    await queue.addBulk(rows.map(r=>({name:'ready',data:{orderId:r.orderId,attempt:0},
      opts:{jobId:'ready-'+r.id}})))
    await db.outbox.updateMany({where:{id:{in:rows.map(r=>r.id)},publishedAt:null},
      data:{publishedAt:new Date()}})
  }
  async function reconcile(){
    const rows=await db.$queryRaw<{id:string}[]>`
      SELECT o.id FROM "Order" o WHERE o.status='READY' AND o."riderId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "Offer" f WHERE f."orderId"=o.id
          AND f.state='OPEN' AND f."expiresAt">clock_timestamp())`
    for(let i=0;i<rows.length;i+=100){
      await queue.addBulk(rows.slice(i,i+100).map(o=>({name:'repair',data:{orderId:o.id,attempt:0},
        opts:{jobId:'repair-'+o.id}})))
    }
  }
  function poll(task:()=>Promise<void>,ms:number){
    let running:Promise<void>|undefined
    const timer=setInterval(()=>{
      if(!running)running=task().catch(e=>console.error('Dispatch polling',e.message))
        .finally(()=>{running=undefined})
    },ms)
    return ()=>{clearInterval(timer);return running}
  }
  const stopRelay=poll(relay,250)
  const stopRepair=poll(reconcile,30000)
  return async()=>{
    await Promise.all([stopRelay(),stopRepair()])
    await worker.close()
    await queue.close()
  }
}
