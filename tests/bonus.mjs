import assert from 'node:assert/strict'
import {createHmac,randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'

const base=(process.argv[2]||'http://127.0.0.1:3000').replace(/\/$/,'')+'/api'
async function call(path,user,data,headers={},expected=200){
  const res=await fetch(base+path,{signal:AbortSignal.timeout(25000),method:data?'POST':'GET',
    headers:{'Content-Type':'application/json',...(user?{Authorization:'Bearer '+user.token}:{}),...headers},
    body:data?JSON.stringify(data):undefined})
  const body=await res.json()
  assert.equal(res.status,expected,path+' '+(body.error?.code??res.status))
  return {body,headers:res.headers}
}
const near={lat:30+Math.random(),lng:74+Math.random()}
const {riders:[r,other],restaurants:[shop],customers:[customer,second]}=(await call('/eval/actors',null,
  {customers:2,riders:2,restaurants:1,rider_capacity:2,near})).body
const rider='/riders/'+r.id
const stats='/restaurants/'+shop.id+'/dispatch'
const change=(id,status,actor)=>call('/orders/'+id+'/status',actor,{status})
async function prepare(user,dropoff){
  const {body:{id}}=await call('/orders',user,{restaurant_id:shop.id,total:12000,dropoff},
    {'Idempotency-Key':randomUUID()},201)
  const event={id:randomUUID(),type:'payment.succeeded',data:{order_id:id,amount:12000}}
  const t=Math.floor(Date.now()/1000)
  const digest=createHmac('sha256',process.env.WEBHOOK_SECRET||'whsec_aiopen_r2_test')
    .update(t+'.'+JSON.stringify(event)).digest('hex')
  await call('/payments/webhook',null,event,{'X-Signature':'t='+t+',v1='+digest})
  await change(id,'ACCEPTED',shop)
  return id
}
async function claim(ids){
  const deadline=Date.now()+20000
  while(Date.now()<deadline){
    const offers=(await call(rider+'/offers',r)).body.offers.filter(o=>ids.includes(o.order_id))
    if(offers.length===ids.length){
      await Promise.all(offers.map(o=>call(rider+'/offers/'+o.offer_id+'/accept',r,{})))
      return
    }
    await wait(350)
  }
  throw Error('Missing offers')
}
async function finish(ids){
  for(const id of ids)await change(id,'PICKED_UP',r)
  for(const id of ids)await change(id,'DELIVERED',r)
}

await call(stats,customer,null,{},403)
await call(rider+'/route',other,null,{},403)
const initial=(await call(stats,shop)).body
assert.equal(initial.surge,false)
assert.equal(initial.initial_radius_m,1000)
const [a,b]=await Promise.all([prepare(customer,{...near,lat:near.lat+.005}),
  prepare(second,{lat:near.lat+.009,lng:near.lng+.004})])
await Promise.all([a,b].map(id=>change(id,'READY',shop)))
const peak=(await call(stats,shop)).body
assert.equal(peak.waiting,2)
assert.equal(peak.free_slots,0)
assert.equal(peak.surge,true)
assert.equal(peak.initial_radius_m,4000)
await wait(1250)
await call(rider+'/location',r,{...near,lat:near.lat-.02})
await claim([a,b])
const after=(await call(stats,shop)).body
assert.equal(after.surge,false)
assert.ok(after.surge_offers>=1)
console.log('Surge: 2 waiting, 0 local slots, 4 km search, returned to normal')
const routes=(await call(rider+'/route',r)).body.routes
assert.equal(routes.length,1)
assert.ok(routes[0].batch_id)
assert.deepEqual(routes[0].pickup.order_ids,[a,b])
assert.deepEqual(routes[0].stops.map(s=>[s.order_id,s.sequence]),[[a,1],[b,2]])
await call(rider+'/location',r,near)
for(const id of [a,b])await change(id,'PICKED_UP',r)
const ask=async()=> (await call('/support/ask',second,{order_id:b,question:'When will it arrive?'})).body
const before=await ask()
assert.ok(!JSON.stringify(before).includes(a))
await change(a,'DELIVERED',r)
assert.ok((await ask()).eta_seconds<before.eta_seconds)
await change(b,'DELIVERED',r)
assert.deepEqual((await call(rider+'/route',r)).body.routes,[])
console.log('Batch: one pickup, two ordered stops, private ETA updated')
const more=await Promise.all([-.006,.006].map(delta=>prepare(customer,{...near,lat:near.lat+delta})))
await Promise.all(more.map(id=>change(id,'READY',shop)))
await claim(more)
const split=(await call(rider+'/route',r)).body.routes
assert.equal(split.length,2)
assert.ok(split.every(item=>item.batch_id===null))
await finish(more)
console.log('Opposite-direction deliveries stayed separate')
const missing={order_id:randomUUID(),question:'Where is my order?'}
const checks=await Promise.all(Array.from({length:30},()=>call('/support/ask',customer,missing,{},404)))
assert.equal(Math.min(...checks.map(v=>Number(v.headers.get('ratelimit-remaining')))),0)
const blocked=await call('/support/ask',customer,missing,{},429)
assert.equal(blocked.body.error.code,'RATE_LIMITED')
assert.ok(Number(blocked.headers.get('retry-after'))>0)
await call('/support/ask',second,missing,{},404)
await call('/orders/'+a,customer)
console.log('Quota: 30 concurrent calls, 429 on overflow, other actor and route unaffected')
