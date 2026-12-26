import {expect,it,vi,afterEach} from 'vitest'
import request from 'supertest'
import express from 'express'
import {randomUUID} from 'node:crypto'
import {issue} from '../src/auth.js'
import {support} from '../src/support.js'
import {runTools} from '../src/supportRouter.js'

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()})
function reply(name?:string,args='{}'){
  return Response.json({choices:[{message:{content:'DELIVERED due to traffic',tool_calls:name?
    [{type:'function',id:randomUUID(),function:{name,arguments:args}}]:[]}}]})
}
const actions={status:()=> 'private position',eta:()=> '5 min',timeline:()=> 'history',delay:()=> 'waiting',unknown:()=> 'unknown'}
it('stops at three calls with one deadline, limits tokens and hides results',async()=>{
  const bodies:any[]=[],signals:unknown[]=[]
  const result=await runTools('Track my order',actions,'test',async(_,init)=>{
    bodies.push(JSON.parse(String(init?.body)))
    signals.push(init?.signal)
    return reply(['status','eta','timeline','delay'][bodies.length-1])
  })
  expect(result.detail).toBe('private position 5 min history')
  expect(bodies).toHaveLength(3)
  expect(bodies.every(b=>b.max_tokens===96)).toBe(true)
  expect(signals[0]).toBeInstanceOf(AbortSignal)
  expect(new Set(signals).size).toBe(1)
  expect(bodies[1].messages.at(-1).tool_call_id).toBe(bodies[1].messages.at(-2).tool_calls[0].id)
  expect(JSON.stringify(bodies)).not.toContain('private position')
})
it('rejects model IDs, unknown and inherited names and handles timeout',async()=>{
  for(const mock of [()=>reply('eta','{"order_id":"other"}'),()=>reply('cancel'),()=>reply('constructor'),()=>{throw Error('timeout')}]){
    expect((await runTools('Why is it late?',actions,'test',async()=>mock())).intent).toBe('delay')
  }
  expect((await runTools('When will it arrive?',actions,'')).intent).toBe('eta')
  expect((await runTools('Tell a joke',actions,'')).intent).toBe('unknown')
})
function scenario(status:string,tool:string){
  const secret=randomUUID(),owner=randomUUID(),id=randomUUID()
  const at=new Date(Date.now()-1800000)
  const order={id,status,customerId:owner,paidAt:at,createdAt:at,events:[{status,at}],
    riderId:status==='PICKED_UP'?randomUUID():null,dropoff:{lat:17,lng:73},restaurant:{lat:17,lng:73.1}}
  const findFirst=vi.fn(async({where})=>where.id===id&&where.customerId===owner?order:null)
  const redis={geopos:async()=>[['73.02','17']],zscore:async()=>String(Date.now())}
  const app=express()
  app.use('/api/support',support({order:{findFirst}} as any,redis as any,['geo','seen'],secret))
  const model=vi.fn().mockResolvedValueOnce(reply(tool)).mockResolvedValueOnce(reply())
  vi.stubEnv('GROQ_API_KEY','test')
  vi.stubGlobal('fetch',model)
  const ask=(question:string,user=owner,order_id=id)=>request(app).post('/api/support/ask')
    .set('Authorization','Bearer '+issue(secret,user,'customer')).send({order_id,question})
  return {ask,model,owner}
}
it('rejects missing orders before model access',async()=>{
  const {ask,model,owner}=scenario('READY','status')
  await ask('Where?',owner,randomUUID()).expect(404)
  expect(model).not.toHaveBeenCalled()
})
it('rejects another customer before model access',async()=>{
  const {ask,model}=scenario('READY','status')
  await ask('Where?',randomUUID()).expect(404)
  expect(model).not.toHaveBeenCalled()
})
it('uses the in-flight status despite fabricated model prose',async()=>{
  const {ask,model}=scenario('PICKED_UP','status')
  const {body}=await ask('Where is my order?').expect(200)
  expect(model).toHaveBeenCalledTimes(2)
  expect(body.answer).toContain('PICKED_UP')
  expect(body.answer).not.toContain('DELIVERED')
  expect(body.eta_seconds).toBeGreaterThan(0)
})
it('reports a long wait without inventing a cause',async()=>{
  const {ask,model}=scenario('READY','delay')
  const {body}=await ask('Why is it late?').expect(200)
  expect(model).toHaveBeenCalledTimes(2)
  expect(body.stage_seconds).toBeGreaterThanOrEqual(1800)
  expect(body.delay_reason).toBe('AWAITING_RIDER')
  expect(body.answer).not.toContain('traffic')
})
