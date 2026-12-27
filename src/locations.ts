import {limit} from './limits.js'
import {moved} from './tracking.js'
import type {Redis} from 'ioredis'
import {Router,json,type RequestHandler} from 'express'
import {z} from 'zod'
import {fail,guard} from './auth.js'

const position=z.object({
  lat:z.number().min(-85.05112878).max(85.05112878),
  lng:z.number().min(-180).max(180)
}).strict()
type Point=z.infer<typeof position>
const online=z.object({online:z.boolean()}).strict()
const maxAge=60000

// One Redis snapshot avoids mixing an old distance with a newer ping.
// Check every match before limiting: the closest entry may be stale.
const search=`
local rows=redis.call('GEOSEARCH',KEYS[1],'FROMLONLAT',ARGV[1],ARGV[2],
  'BYRADIUS',ARGV[3],'m','ASC','WITHDIST')
local result={}
for _,row in ipairs(rows) do
  local last=redis.call('ZSCORE',KEYS[2],row[1])
  if last and tonumber(last)>tonumber(ARGV[4]) and
     redis.call('SISMEMBER',KEYS[3],row[1])==0 then
    table.insert(result,row)
  end
end
return result
`

export class Locations {
  readonly keys:string[]
  constructor(private redis:Redis,private clock:()=>number=Date.now,prefix='{tomato:city}'){
    this.keys=['positions','last_seen','offline'].map(name=>prefix+':'+name)
  }

  async ping(id:string,p:Point){
    const [geo,last]=this.keys
    const results=await this.redis.multi()
      .geoadd(geo,p.lng,p.lat,id)
      .zadd(last,this.clock(),id)
      .exec()
    if(!results||results.some(([err])=>err)) throw Error('Location write failed')
    moved(id,p)
  }

  async setOnline(id:string,enabled:boolean){
    const key=this.keys[2]
    if(enabled) await this.redis.srem(key,id)
    else await this.redis.sadd(key,id)
  }

  async nearby(center:Point,radiusMeters:number){
    position.parse(center)
    z.number().positive().max(50000).parse(radiusMeters)
    const rows=await this.redis.eval(search,3,...this.keys,center.lng,center.lat,
      radiusMeters,this.clock()-maxAge) as [string,string][]
    return rows.map(([id,distance])=>({id,distance_m:Number(distance)}))
  }
}

export function riderRoutes(store:Locations,secret:string){
  const router=Router()
  const owner:RequestHandler=(req,res,next)=>{
    if(req.params.id!==res.locals.actor.id) return fail(res,403,'FORBIDDEN','Use your own rider ID')
    next()
  }
  const checks=[guard(secret,['rider']),owner,limit('location',120),json({limit:'16kb'})]
  router.post('/:id/location',...checks,async(req,res)=>{
    const p=position.safeParse(req.body)
    if(!p.success) return fail(res,400,'INVALID_INPUT','Expected lat within ±85.05112878 and lng within ±180')
    try {await store.ping(res.locals.actor.id,p.data)}
    catch {return fail(res,503,'LOCATION_UNAVAILABLE','Retry location update')}
    res.json({ok:true})
  })
  router.post('/:id/online',...checks,async(req,res)=>{
    const state=online.safeParse(req.body)
    if(!state.success) return fail(res,400,'INVALID_INPUT','Expected online boolean')
    try {await store.setOnline(res.locals.actor.id,state.data.online)}
    catch {return fail(res,503,'LOCATION_UNAVAILABLE','Retry availability update')}
    res.json(state.data)
  })
  return router
}
