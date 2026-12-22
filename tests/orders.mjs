import assert from 'node:assert/strict'
import {randomUUID,createHmac} from 'node:crypto'
import {PrismaClient} from '@prisma/client'

const db=new PrismaClient()
const base='http://127.0.0.1:3000/api'
async function call(path,token,body,headers={},expected=200){
  const res=await fetch(base+path,{
    method:body===undefined?'GET':'POST',
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},
    body:typeof body==='string'?body:JSON.stringify(body)
  })
  const data=await res.json()
  assert.equal(res.status,expected,path+' '+(data.error?.code??''))
  return data
}
try {
  const {restaurants:[r,r2],customers:[c,c2],riders:[driver]}=await call('/eval/actors',null,
    {riders:1,customers:2,restaurants:2,near:{lat:25,lng:87},rider_capacity:2})
  const body={restaurant_id:r.id,total:50000,dropoff:{lat:25.1,lng:87.1}}
  const key=randomUUID()
  const create=(k=key,payload=body,status=201,user=c)=>call('/orders',user.token,payload,{'Idempotency-Key':k},status)
  await call('/orders',c.token,body,{},400)
  await create(key,body,403,r)
  const [first,...rest]=await Promise.all(Array.from({length:50},()=>create()))
  for(const order of rest) assert.deepEqual(order,first)
  assert.equal(await db.order.count({where:{customerId:c.id}}),1)
  assert.equal(first.total,50000)
  assert.equal(first.status,'PLACED')
  await create(key,{...body,total:1},409)
  assert.notEqual((await create(key,body,201,c2)).id,first.id)
  const path='/orders/'+first.id
  const read=()=>call(path,c.token)
  await call(path,c2.token,undefined,{},403)
  const change=(status,expected=200,user=r)=>call(path+'/status',user.token,{status},{},expected)
  await change('ACCEPTED',409)
  await change('READY',409)
  await change('ACCEPTED',403,r2)
  await change('CANCELLED',403,c2)
  console.log('50 parallel creates, key scoping, ownership and payment gate passed')

  const event=(amount=50000,id=first.id)=>({id:randomUUID(),type:'payment.succeeded',data:{order_id:id,amount}})
  const send=(e,status=200,offset=0,secret=process.env.WEBHOOK_SECRET,suffix='')=>{
    const raw=JSON.stringify(e,null,2)
    const t=Math.floor(Date.now()/1000)+offset
    const mac=createHmac('sha256',secret).update(t+'.'+raw).digest('hex')
    return call('/payments/webhook',null,raw+suffix,{'X-Signature':'t='+t+',v1='+mac},status)
  }
  const paid=event()
  await call('/payments/webhook',null,paid,{},400)
  await send(paid,400,0,'wrong')
  await send(paid,400,0,undefined,' ')
  await send(paid,400,-600)
  await send(paid,400,600)
  await send(event(1),422)
  assert.equal((await read()).payment_status,'PENDING')
  await Promise.all(Array.from({length:10},()=>send(paid)))
  await send(paid)
  await send(event())
  assert.equal(await db.paymentEvent.count({where:{orderId:first.id,applied:true}}),1)
  assert.equal((await read()).payment_status,'PAID')
  assert.equal((await read()).status,'PLACED')
  await change('ACCEPTED')
  await change('CANCELLED',409,c)
  await change('READY')
  await change('READY',409)
  await change('PICKED_UP',403,driver)
  assert.deepEqual(await create(),first)
  assert.deepEqual((await read()).events.map(e=>e.status),['PLACED','ACCEPTED','READY'])
  assert.equal(await db.outbox.count({where:{orderId:first.id}}),1)
  const other=await create(randomUUID())
  await call('/orders/'+other.id+'/status',c.token,{status:'CANCELLED'})
  await send(event(50000,other.id))
  assert.equal((await call('/orders/'+other.id,c.token)).status,'CANCELLED')
  console.log('Raw signatures, concurrent replay, amount, history, cancellation and outbox passed')
  const concurrent=await create(randomUUID())
  await send(event(50000,concurrent.id))
  const racePath='/orders/'+concurrent.id
  const results=await Promise.all([[c,'CANCELLED'],[r,'ACCEPTED']].map(([actor,status])=>
    fetch(base+racePath+'/status',{method:'POST',headers:{Authorization:'Bearer '+actor.token,
      'Content-Type':'application/json'},body:JSON.stringify({status})})))
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
  const after=await call(racePath,c.token)
  assert.equal(after.events.length,2)
  assert.equal(after.events[1].status,after.status)
  console.log('Concurrent acceptance and cancellation produced exactly one transition')
} finally {await db.$disconnect()}
