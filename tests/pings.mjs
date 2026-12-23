import assert from 'node:assert/strict'
import {Redis} from 'ioredis'
import {setTimeout as wait} from 'node:timers/promises'

const redis=new Redis(process.env.REDIS_URL)
const base='http://127.0.0.1:3000/api'
const rounds=Number(process.argv[2]??4)
assert(Number.isInteger(rounds)&&rounds>=2)
async function post(path,data,token){
  const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',
    ...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(data)})
  await r.arrayBuffer()
  assert.equal(r.status,200)
  return r
}
async function stats(){
  const info=await redis.info('commandstats')
  return Object.fromEntries([...info.matchAll(/cmdstat_(\w+):calls=(\d+)/g)].map(m=>[m[1],Number(m[2])]))
}
try{
  const actors=await fetch(base+'/eval/actors',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({riders:100,restaurants:0,customers:0,near:{lat:25,lng:87},rider_capacity:2})})
  assert.equal(actors.status,200)
  const {riders}=await actors.json()
  assert.equal(riders.length,100)
  const before=await stats()
  const times=[]
  const start=performance.now()
  await Promise.all(riders.map(async({id,token},i)=>{
    for(let j=0;j<rounds;j++){
      await wait(Math.max(0,start+i*50+j*5000-performance.now()))
      const t=performance.now()
      await post('/riders/'+id+'/location',{lat:25+i/10000,lng:87+j/100000},token)
      times.push(performance.now()-t)
    }
  }))
  const after=await stats()
  times.sort((a,b)=>a-b)
  const calls=Object.fromEntries(['geoadd','zadd','multi','exec'].map(k=>[k,(after[k]??0)-(before[k]??0)]))
  console.log('PING_REPORT',JSON.stringify({riders:100,rounds,pings:times.length,
    seconds:(performance.now()-start)/1000,p95_ms:times[Math.ceil(times.length*.95)-1],calls,
    writes_per_ping:(calls.geoadd+calls.zadd)/times.length,
    commands_per_ping:Object.values(calls).reduce((a,b)=>a+b,0)/times.length}))
  assert.equal(calls.geoadd,times.length)
  assert.equal(calls.zadd,times.length)
} finally {redis.disconnect()}
