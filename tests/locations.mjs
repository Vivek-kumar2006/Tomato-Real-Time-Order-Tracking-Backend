import {strict as assert} from 'node:assert'
import {Redis} from 'ioredis'
import {randomUUID} from 'node:crypto'
import {Locations} from '../dist/locations.js'

const redis=new Redis(process.env.REDIS_URL)
const api='http://localhost:3000/api'
const origin={lat:25,lng:87}
let now=1700000000000
const store=new Locations(redis,()=>now,'{test-'+randomUUID()+'}')
async function post(path,data,token,expected=200){
  const r=await fetch(api+path,{method:'POST',headers:{'Content-Type':'application/json',
    ...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(data)})
  assert.equal(r.status,expected,path)
  return r.json()
}
try {
  const {riders:[a,b],customers:[customer]}=await post('/eval/actors',{
    near:origin,riders:2,customers:1,restaurants:0,rider_capacity:2})
  const path='/riders/'+a.id
  const live=new Locations(redis)
  const visible=async()=> (await live.nearby(origin,1000)).some(x=>x.id===a.id)
  assert.equal(await visible(),false)
  await post(path+'/location',origin,null,401)
  await post(path+'/location',origin,customer.token,403)
  await post(path+'/location',origin,b.token,403)
  await post(path+'/location',{lat:86,lng:87},a.token,400)
  await post(path+'/location',{...origin,lng:181},a.token,400)
  assert.equal(await visible(),false)
  await post(path+'/location',origin,a.token)
  assert.equal(await visible(),true)
  await post(path+'/online',{online:false},a.token)
  await post(path+'/location',origin,a.token)
  assert.equal(await visible(),false)
  await post(path+'/online',{online:true},a.token)
  assert.equal(await visible(),true)
  await post(path+'/location',{...origin,lat:26},a.token)
  assert.equal(await visible(),false)

  const ids=async()=> (await store.nearby(origin,1000)).map(x=>x.id)
  await store.ping('far',{...origin,lat:25.006})
  await store.ping('outside',{...origin,lat:25.02})
  await store.ping('near',{...origin,lat:25.001})
  assert.deepEqual(await ids(),['near','far'])
  const [first]=await store.nearby(origin,1000)
  assert.ok(Math.abs(first.distance_m-111.2)<2)
  now+=59999
  assert.deepEqual(await ids(),['near','far'])
  await store.ping('far',{...origin,lat:25.006})
  now++
  assert.deepEqual(await ids(),['far'])
  await store.ping('near',origin)
  assert.deepEqual(await ids(),['near','far'])
  console.log('PASS location auth, validation, movement, online status, distance, radius, 59999/60000ms and recovery')
} finally {
  await redis.del(...store.keys)
  redis.disconnect()
}
