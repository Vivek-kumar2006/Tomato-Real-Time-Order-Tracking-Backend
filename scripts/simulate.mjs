import assert from 'node:assert/strict'
import {createHmac,randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
const base=(process.argv[2]||'http://127.0.0.1:3000').replace(/\/$/,'')
const signal=AbortSignal.timeout(240000)
async function call(path,user,data,headers={},expected=200,allowConflict=false){
  const r=await fetch(base+path,{signal,method:data?'POST':'GET',
    headers:{'Content-Type':'application/json',...(user?{Authorization:'Bearer '+user.token}:{}),...headers},
    body:data==null?undefined:typeof data==='string'?data:JSON.stringify(data)})
  if(allowConflict&&r.status===409){await r.text();return r}
  assert.equal(r.status,expected,path.split('?')[0])
  return r
}
const near={lat:14+Math.random(),lng:76+Math.random()*4}
const {customers,riders,restaurants:[shop]}=await (await call('/api/eval/actors',null,
  {customers:200,riders:100,restaurants:1,rider_capacity:2,near})).json()
async function pool(items,fn){
  const queue=items.entries()
  await Promise.all(Array.from({length:12},async()=>{
    for(const [i,item] of queue)await fn(item,i)
  }))
}
const pending=new Set(), assigned=new Map()
const path=r=>'/api/riders/'+r.id
let tick=0
async function move(){
  tick++
  await pool(riders,(r,i)=>call(path(r)+'/location',r,{lat:near.lat+i/10000,lng:near.lng+tick/10000}))
}
await move()
let moving=true
const heartbeat=(async()=>{while(moving){await wait(5000);if(moving)await move()}})()
try{
  let created=0, conflicts=0
  const checkout=async()=>pool(customers,async c=>{
    const {id}=await (await call('/api/orders',c,{restaurant_id:shop.id,total:50000,dropoff:near},
      {'Idempotency-Key':randomUUID()},201)).json()
    const order='/api/orders/'+id
    pending.add(id)
    created++
    const raw=JSON.stringify({id:randomUUID(),type:'payment.succeeded',data:{order_id:id,amount:50000}})
    const t=Math.floor(Date.now()/1000)
    const sig=createHmac('sha256',process.env.WEBHOOK_SECRET||'whsec_aiopen_r2_test').update(t+'.'+raw).digest('hex')
    await call('/api/payments/webhook',null,raw,{'X-Signature':'t='+t+',v1='+sig})
    const change=(status,user)=>call(order+'/status',user,{status})
    await change('ACCEPTED',shop)
    await change('READY',shop)
  })
  const claim=async()=>{
    while(moving&&(created<customers.length||pending.size)){
      await pool(riders,async r=>{
        const {offers}=await (await call(path(r)+'/offers',r)).json()
        for(const o of offers){
          const result=await call(path(r)+'/offers/'+o.offer_id+'/accept',r,{}, {},200,true)
          if(result.status===409){conflicts++;continue}
          await result.text()
          assert(pending.delete(o.order_id),'Duplicate or unexpected assignment')
          assigned.set(o.order_id,r)
          const load=[...assigned.values()].filter(x=>x===r).length
          assert(load<=r.capacity,'Capacity exceeded')
        }
      })
      console.log('Assigned',assigned.size)
      await wait(1000)
    }
  }
  await Promise.all([checkout(),claim()])
  assert.equal(assigned.size,customers.length)
  console.log('Rejected stale or conflicting claims',conflicts)
  await pool([...assigned],async ([id,r])=>{
    for(const status of ['PICKED_UP','DELIVERED'])await call('/api/orders/'+id+'/status',r,{status})
  })
  console.log('Delivered',assigned.size,'orders with',riders.length,'riders')
}finally{moving=false;await heartbeat}
