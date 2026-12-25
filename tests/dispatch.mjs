import {makeOffer} from '../dist/offers.js'
import assert from 'node:assert/strict'
import {PrismaClient} from '@prisma/client'
import {setTimeout as wait} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'
const db=new PrismaClient()
const base='http://127.0.0.1:3000/api'
async function request(path,actor,body){
  return fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',
    ...(actor?{Authorization:'Bearer '+actor.token}:{})},body:JSON.stringify(body)})
}
const accept=(a,id)=>request('/riders/'+a.id+'/offers/'+id+'/accept',a,{})
async function offers(a){
  const res=await request('/riders/'+a.id+'/offers',a)
  assert.equal(res.status,200)
  return (await res.json()).offers
}
async function until(a,id,ms=10000){
  const deadline=Date.now()+ms
  while(Date.now()<deadline){
    const found=(await offers(a)).find(o=>o.order_id===id)
    if(found)return found.offer_id
    await wait(200)
  }
  throw Error('Timed out waiting for offer '+id)
}
try {
  const near={lat:13+Math.random()/10,lng:77}
  const res=await request('/eval/actors',null,{near,riders:3,restaurants:1,customers:1,rider_capacity:2})
  const {riders:[a,b,c],restaurants:[r],customers:[customer]}=await res.json()
  const ready=(jobs=true)=>db.order.create({data:{customerId:customer.id,restaurantId:r.id,
    total:500,paidAt:new Date(),status:'READY',dropoff:near,
    ...(jobs?{jobs:{create:{type:'ORDER_READY'}}}:{})}})
  for(const [who,lat] of [[a,near.lat],[b,near.lat+.002]]){
    assert.equal((await request('/riders/'+who.id+'/location',who,{...near,lat})).status,200)
  }
  const first=await ready()
  const expiring=await until(a,first.id)
  assert.equal((await request('/riders/'+a.id+'/offers',b)).status,403)
  assert.equal((await accept(b,expiring)).status,403)
  const repeats=await Promise.all(Array.from({length:6},()=>makeOffer(db,first.id,[b.id])))
  assert.ok(repeats.every(o=>o?.id===expiring))
  const remote=await db.actor.create({data:{id:randomUUID(),role:'restaurant',lat:47,lng:9}})
  const late=await db.order.create({data:{customerId:customer.id,restaurantId:remote.id,total:500,
    paidAt:new Date(),status:'READY',dropoff:near,
    offers:{create:{riderId:c.id,expiresAt:new Date(Date.now()-1000)}}},include:{offers:true}})
  assert.equal((await accept(c,late.offers[0].id)).status,409)
  assert.equal((await db.order.findUniqueOrThrow({where:{id:late.id}})).riderId,null)
  console.log('Duplicate worker delivery and overdue OPEN claim passed')
  const race=await ready()
  const id=await until(a,race.id)
  const results=await Promise.all(Array.from({length:25},()=>accept(a,id)))
  assert.equal(results.filter(r=>r.status===200).length,1)
  assert.equal(results.filter(r=>r.status===409).length,24)
  assert.equal((await db.order.findUniqueOrThrow({where:{id:race.id}})).riderId,a.id)
  console.log('25 parallel attempts: 1 winner')
  // Seed five open offers directly to force the race independently of worker admission.
  const fixtures=await Promise.all(Array.from({length:5},()=>db.order.create({data:{
    customerId:customer.id,restaurantId:r.id,total:500,paidAt:new Date(),status:'READY',dropoff:near,
    offers:{create:{id:randomUUID(),riderId:c.id}}
  },include:{offers:true}})))
  const cap=await Promise.all(fixtures.map(o=>accept(c,o.offers[0].id)))
  assert.equal(cap.filter(r=>r.status===200).length,2)
  assert.equal(cap.filter(r=>r.status===409).length,3)
  assert.equal(await db.order.count({where:{riderId:c.id}}),2)
  console.log('Capacity 2: 2 winners out of 5')
  const lost=await ready(false)
  const next=await until(b,first.id,41000)
  assert.equal((await accept(a,expiring)).status,409)
  assert.equal((await accept(b,next)).status,200)
  for(let i=0;i<50&&!await db.offer.count({where:{orderId:lost.id}});i++)await wait(200)
  const repaired=await db.offer.count({where:{orderId:lost.id}})
  assert.ok(repaired>0)
  console.log('Nearest, real 30s expiry, late 409, next rider and reconciliation passed')
} finally {await db.$disconnect()}
