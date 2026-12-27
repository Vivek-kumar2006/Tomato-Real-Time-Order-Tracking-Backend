import type {RequestHandler} from 'express'
import type {Redis} from 'ioredis'
import {fail} from './auth.js'

// One operation across all API replicas. A rejected request never extends the window.
const consume=`
local used=tonumber(redis.call('GET',KEYS[1]) or '0')
local cost=tonumber(ARGV[1])
local budget=tonumber(ARGV[2])
if used+cost>budget then
  return {0,budget-used,redis.call('PTTL',KEYS[1])}
end
local total=redis.call('INCRBY',KEYS[1],cost)
if total==cost then redis.call('PEXPIRE',KEYS[1],60000) end
return {1,budget-total,redis.call('PTTL',KEYS[1])}
`

export function limit(scope:string,budget:number):RequestHandler{
  return async(req,res,next)=>{
    const redis:Redis|undefined=req.app.locals.rateStore
    if(!redis)return next() // Standalone router tests without service dependencies.
    const subject=scope==='eval'?'shared':res.locals.actor.id
    const cost=scope==='eval'?Math.max(10,req.body.riders+req.body.customers+req.body.restaurants):1
    try{
      const [allowed,left,ttl]=await redis.eval(consume,1,'tomato:rate:'+scope+':'+subject,cost,budget) as number[]
      const seconds=Math.max(1,Math.ceil(ttl/1000))
      res.set({'RateLimit-Limit':String(budget),'RateLimit-Remaining':String(left),'RateLimit-Reset':String(seconds)})
      if(!allowed){
        res.set('Retry-After',String(seconds))
        return fail(res,429,'RATE_LIMITED','Retry after '+seconds+' seconds')
      }
    }catch{
      // Preserve transactional checkout and offer acceptance during a cache outage.
      if(scope==='support'||scope==='eval')return fail(res,503,'UNAVAILABLE','Quota service unavailable')
    }
    next()
  }
}
