import type {Order,PrismaClient} from '@prisma/client'
import type {Redis} from 'ioredis'
import {Router,type Response} from 'express'
import {z} from 'zod'
import {guard,fail} from './auth.js'

type Point={lat:number,lng:number}
type State=Order & {restaurant:Point}
function metres(a:Point,b:Point){
  const rad=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 12742000*Math.asin(Math.sqrt(Math.min(1,h)))
}
export function eta(o:State,p:Point|null){
  if(o.status==='DELIVERED')return 0
  if(o.status==='CANCELLED'||(o.riderId&&!p))return null
  const dest=o.dropoff as Point
  if(o.status==='PICKED_UP')return p?Math.ceil(metres(p,dest)/5):null
  const prep=['PLACED','ACCEPTED'].includes(o.status)
    ?Math.max(0,900-(Date.now()-o.createdAt.getTime())/1000):0
  return Math.ceil(prep+((p?metres(p,o.restaurant):0)+metres(o.restaurant,dest))/5)
}

type Listener={refresh:()=>void,move:(p:Point)=>void,close:()=>void}
const streams=new Map<string,Set<Listener>>()
const riders=new Map<string,Set<string>>()
export function changed(id:string){
  for(const client of streams.get(id)??[])client.refresh()
}
export function moved(id:string,p:Point){
  for(const key of riders.get(id)??[])for(const client of streams.get(key)??[])client.move(p)
}
export function shutdownStreams(){
  for(const group of streams.values())for(const client of group)client.close()
}
export function tracking(db:PrismaClient,redis:Redis,keys:string[],secret:string){
  const router=Router()
  router.get('/:id/track',(req,res,next)=>{
    if(!req.headers.authorization&&typeof req.query.token==='string')
      req.headers.authorization='Bearer '+req.query.token
    next()
  },guard(secret,['customer','admin']),async(req,res)=>{
    const parsed=z.string().uuid().safeParse(req.params.id)
    if(!parsed.success)return fail(res,400,'INVALID_INPUT','Expected order UUID')
    const id=parsed.data.toLowerCase()
    const read=()=>db.order.findUniqueOrThrow({where:{id},include:{restaurant:{select:{lat:true,lng:true}}}})
    const owner=await db.order.findUnique({where:{id},select:{customerId:true}})
    if(!owner)return fail(res,404,'NOT_FOUND','Unknown order')
    if(res.locals.actor.role!=='admin'&&owner.customerId!==res.locals.actor.id)
      return fail(res,403,'FORBIDDEN','Order belongs to someone else')
    if(res.destroyed)return
    res.set({'Content-Type':'text/event-stream','Cache-Control':'private, no-cache, no-transform',
      'X-Accel-Buffering':'no','Referrer-Policy':'no-referrer'})
    res.flushHeaders()
    subscribe(id,res,read,redis,keys)
  })
  return router
}

function subscribe(id:string,res:Response,read:()=>Promise<State>,redis:Redis,keys:string[]){
  let state:State|undefined,point:Point|null=null,seq=0,closed=false,last=0
  let pending:NodeJS.Timeout|undefined,stale:NodeJS.Timeout|undefined
  function emit(name:string,data:object){
    if(!closed&&!res.write('id: '+(++seq)+'\nevent: '+name+'\ndata: '+JSON.stringify(data)+'\n\n'))close()
  }
  function setPoint(p:Point|null,age=0){
    clearTimeout(stale)
    point=p
    if(p)stale=setTimeout(()=>{point=null;flush()},Math.max(0,60000-age))
  }
  function flush(){
    clearTimeout(pending)
    pending=undefined
    if(!state||closed)return
    last=Date.now()
    if(point)emit('location',point)
    emit('eta',{eta_seconds:eta(state,point)})
  }
  function move(p:Point){
    setPoint(p)
    if(!pending)pending=setTimeout(flush,Math.max(0,last+1000-Date.now()))
  }
  let serial=Promise.resolve()
  function refresh(){
    serial=serial.then(async()=>{
      if(closed)return
      const o=await read()
      if(closed)return
      const terminal=['DELIVERED','CANCELLED'].includes(o.status)
      if(o.riderId&&!terminal&&state?.riderId!==o.riderId){
        const group=riders.get(o.riderId)??new Set<string>()
        group.add(id)
        riders.set(o.riderId,group)
        const [pos,seen]=await Promise.all([redis.geopos(keys[0],o.riderId),redis.zscore(keys[1],o.riderId)])
        if(closed)return
        const age=Date.now()-Number(seen)
        if(!point&&pos[0]&&age<60000)setPoint({lng:Number(pos[0][0]),lat:Number(pos[0][1])},age)
      }
      if(terminal)setPoint(null)
      const first=!state
      state=o
      const data={id,status:o.status,rider_id:o.riderId}
      if(first)emit('snapshot',{...data,location:point,eta_seconds:eta(o,point)})
      else {emit('status',data);flush()}
      if(terminal)close()
    }).catch(close)
  }
  const beat=setInterval(()=>{if(!res.write(': heartbeat\n\n'))close()},20000)
  const expiry=setTimeout(close,Math.max(0,res.locals.exp*1000-Date.now()))
  const client={refresh,move,close}
  const clients=streams.get(id)??new Set<Listener>()
  clients.add(client)
  streams.set(id,clients)
  function close(){
    if(closed)return
    closed=true
    clearTimeout(expiry)
    clearTimeout(stale)
    clearTimeout(pending)
    clearInterval(beat)
    clients.delete(client)
    if(!clients.size){
      streams.delete(id)
      for(const [r,group] of riders)if(group.delete(id)&&!group.size)riders.delete(r)
    }
    res.end()
  }
  res.on('close',close)
  refresh()
}
