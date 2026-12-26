import {shutdownStreams} from './tracking.js'
import {startDispatch} from './dispatch.js'
import {Redis} from 'ioredis'
import {Locations} from './locations.js'
import {PrismaClient} from '@prisma/client'
import {z} from 'zod'
import {createApp} from './app.js'

const env=z.object({
  DATABASE_URL:z.string().url().regex(/^postgres(ql)?:\/\//),
  REDIS_URL:z.string().url().regex(/^rediss?:\/\//),
  WEBHOOK_SECRET:z.string().min(1),
  JWT_SECRET:z.string().trim().min(32),
  ENABLE_EVAL:z.enum(['true','false']).default('false'),
  PORT:z.coerce.number().int().min(1).max(65535).default(3000)
}).safeParse(process.env)
if(!env.success) throw Error('Check configuration: '+Object.keys(env.error.flatten().fieldErrors).join(', '))
const config=env.data
const db=new PrismaClient()
await db.$connect()
const redis=new Redis(config.REDIS_URL,{enableOfflineQueue:false,maxRetriesPerRequest:1,commandTimeout:2500,lazyConnect:true})
redis.on('error',()=>console.warn('Location Redis unavailable'))
await redis.connect()
const locations=new Locations(redis)
const app=createApp(config.JWT_SECRET,config.ENABLE_EVAL==='true',async rows=>{
  await db.$transaction([db.actor.createMany({data:rows})])
},{db,redis,locations,webhookSecret:config.WEBHOOK_SECRET})
const stopDispatch=startDispatch(db,locations,config.REDIS_URL)
const server=app.listen(config.PORT,()=>console.log('Tomato listening on',config.PORT))
for(const signal of ['SIGINT','SIGTERM']){
  process.once(signal,()=>{shutdownStreams();server.close(async()=>{await stopDispatch();redis.disconnect();await db.$disconnect()})})
}
