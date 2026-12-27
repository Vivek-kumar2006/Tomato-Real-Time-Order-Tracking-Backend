import {limit} from './limits.js'
import {pressure} from './surge.js'
import {support} from './support.js'
import {tracking} from './tracking.js'
import type {Redis} from 'ioredis'
import {offerRoutes} from './offers.js'
import type {PrismaClient} from '@prisma/client'
import {orders} from './orders.js'
import {payments} from './payments.js'
import {riderRoutes,type Locations} from './locations.js'
import express,{type ErrorRequestHandler} from 'express'
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import swagger from 'swagger-ui-express'
import {guard,issue,fail} from './auth.js'
import {roles,type Role} from './roles.js'
import {spec} from './docs.js'

const count=z.number().int().min(0).max(1000)
const input=z.object({
  riders:count, restaurants:count, customers:count,
  near:z.object({lat:z.number().min(-90).max(90),lng:z.number().min(-180).max(180)}).strict(),
  rider_capacity:z.number().int().min(1).max(100).default(2)
}).strict()
export type Actor={id:string,role:Role,lat:number,lng:number,capacity:number|null}

export function createApp(secret:string,enabled:boolean,save:(rows:Actor[])=>Promise<void>,services?:{db:PrismaClient,webhookSecret:string,locations:Locations,redis:Redis}){
  const app=express()
  app.locals.rateStore=services?.redis
  app.disable('x-powered-by')
  app.get('/health',async(_,res)=>{
    try{
      if(services)await Promise.all([services.db.$queryRaw`SELECT 1`,services.redis.ping()])
      res.json({status:'ok'})
    }catch{fail(res,503,'UNAVAILABLE','Dependency unavailable')}
  })
  const document=spec(enabled)
  app.get('/openapi.json',(_,res)=>{res.json(document)})
  app.use('/docs',swagger.serve,swagger.setup(document))
  app.get('/api/me',guard(secret,roles),(_,res)=>{res.json(res.locals.actor)})

  if(enabled) app.post('/api/eval/actors',express.json({limit:'16kb'}),(req,res,next)=>{
    const parsed=input.safeParse(req.body)
    if(!parsed.success) return fail(res,400,'INVALID_INPUT',parsed.error.issues[0].message)
    req.body=parsed.data
    next()
  },limit('eval',10000),async(req,res)=>{
    const data:z.infer<typeof input>=req.body
    const rows:Actor[]=[]
    function group(role:Exclude<Role,'admin'>,size:number){
      return Array.from({length:size},()=>{
        const id=randomUUID()
        const capacity=role==='rider'?data.rider_capacity:null
        rows.push({id,role,capacity,...data.near})
        return {id,token:issue(secret,id,role),...(capacity===null?{}:{capacity})}
      })
    }
    const result={riders:group('rider',data.riders),restaurants:group('restaurant',data.restaurants),
      customers:group('customer',data.customers)}
    if(rows.length) await save(rows)
    res.set('Cache-Control','no-store').json(result)
  })
  if(services){
    app.get('/api/restaurants/:id/dispatch',guard(secret,['restaurant','admin']),limit('pressure',120),async(req,res)=>{
      const actor=res.locals.actor
      const parsed=z.string().uuid().safeParse(req.params.id)
      if(!parsed.success)return fail(res,400,'INVALID_INPUT','Expected restaurant UUID')
      if(actor.role!=='admin'&&actor.id!==parsed.data.toLowerCase())return fail(res,403,'FORBIDDEN','Use your own restaurant')
      const shop=await services.db.actor.findFirst({where:{id:parsed.data,role:'restaurant'}})
      if(!shop)return fail(res,404,'NOT_FOUND','Restaurant missing')
      const nearby=await services.locations.nearby({lat:shop.lat,lng:shop.lng},1000)
      const stats=await pressure(services.db,shop.id,nearby.map(r=>r.id))
      const surgeOffers=await services.db.offer.count({where:{order:{restaurantId:shop.id},surge:true}})
      res.json({...stats,surge_offers:surgeOffers})
    })
    app.use('/api/support',support(services.db,services.redis,services.locations.keys,secret))
    app.get('/',(_,res)=>{res.redirect('/docs/')})
    app.use('/api/orders',tracking(services.db,services.redis,services.locations.keys,secret))
    app.use('/api/riders',offerRoutes(services.db,secret))
    app.use('/api/riders',riderRoutes(services.locations,secret))
    app.use('/api/payments',payments(services.db,services.webhookSecret))
    app.use('/api/orders',orders(services.db,secret))
  }
  app.use((_,res)=>fail(res,404,'NOT_FOUND','Route not found'))
  const errors:ErrorRequestHandler=(err,_,res,next)=>{
    if(res.headersSent) return next(err)
    if(err.status===413) return fail(res,413,'TOO_LARGE','Body exceeds 16 KB')
    if(err.status===415) return fail(res,415,'UNSUPPORTED','Unsupported encoding')
    if(err.status===400) return fail(res,400,'INVALID_INPUT','Invalid request body')
    fail(res,500,'INTERNAL','Request failed')
  }
  app.use(errors)
  return app
}
