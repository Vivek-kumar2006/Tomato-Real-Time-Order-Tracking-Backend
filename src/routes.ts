import {randomUUID} from 'node:crypto'
import type {Order,Prisma,PrismaClient} from '@prisma/client'

export type Point={lat:number,lng:number}
export function metres(a:Point,b:Point){
  const rad=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lng-b.lng)*rad/2)**2
  return 12742000*Math.asin(Math.sqrt(Math.min(1,h)))
}

type Stop=Pick<Order,'id'|'dropoff'>
export function planPair(shop:Point,a:Stop,b:Stop){
  const x=a.dropoff as Point,y=b.dropoff as Point
  const between=metres(x,y)
  const ax=metres(shop,x),by=metres(shop,y)
  // Visit the closer drop first. Bound the extra distance for the farther customer.
  const detour=Math.min(ax,by)+between-Math.max(ax,by)
  if(between>1500||detour>500)return null
  const stops=ax<by||(ax===by&&a.id<b.id)?[a.id,b.id]:[b.id,a.id]
  return {stops,detour}
}

// Called inside acceptance with the rider and newly claimed order locked.
export async function pairReady(tx:Prisma.TransactionClient,riderId:string,orderId:string){
  const current=await tx.order.findUniqueOrThrow({where:{id:orderId},
    include:{restaurant:{select:{lat:true,lng:true}}}})
  const candidates=await tx.order.findMany({where:{riderId,status:'READY',batchId:null,
    restaurantId:current.restaurantId,id:{not:orderId}},select:{id:true,dropoff:true},orderBy:{id:'asc'}})
  const pairs=candidates.flatMap(other=>{
    const plan=planPair(current.restaurant,current,other)
    return plan?[{...plan,other:other.id}]:[]
  })
  const best=pairs.sort((a,b)=>a.detour-b.detour)[0]
  if(!best)return null
  const batchId=randomUUID()
  const batchStop=best.stops[0]===best.other?1:2
  // A concurrent pickup can win here. In that case leave both as ordinary deliveries.
  const saved=await tx.order.updateMany({where:{id:best.other,riderId,status:'READY',batchId:null},
    data:{batchId,batchStop}})
  if(!saved.count)return null
  await tx.order.update({where:{id:orderId},data:{batchId,batchStop:3-batchStop}})
  return best.other
}

export async function priorStop(db:PrismaClient,o:Order){
  if(!o.batchId||o.batchStop!==2||o.status==='DELIVERED')return null
  const first=await db.order.findUnique({where:{batchId_batchStop:{batchId:o.batchId,batchStop:1}},
    select:{status:true,dropoff:true}})
  return first&&first.status!=='DELIVERED'?first.dropoff as Point:null
}
