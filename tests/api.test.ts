import {it,expect,vi} from 'vitest'
import request from 'supertest'
import {createApp} from '../src/app'
import {roles} from '../src/roles'
import {guard, issue} from '../src/auth'
import {randomUUID} from 'node:crypto'

const secret = 'x'.repeat(48)
const save = vi.fn(async () => {})
const app = createApp(secret,true,save)
const body = {riders:2,restaurants:1,customers:1,near:{lat:25,lng:87},rider_capacity:2}
const path = '/api/eval/actors'
it('hides the hook when disabled',async()=>{
  await request(createApp(secret,false,save)).post(path).send(body).expect(404)
})
it('rejects invalid input and malformed JSON',async()=>{
  for(const data of [{...body,riders:-1},{...body,admin:1},'{']){
    const r = await request(app).post(path).type('json').send(data).expect(400)
    expect(r.body.error.code).toBeTruthy()
  }
})
it('issues usable actor tokens',async()=>{
  const {body:b} = await request(app).post(path).send(body).expect(200)
  expect(b.riders).toHaveLength(2)
  expect(b.riders[0].capacity).toBe(2)
  for(const role of roles.slice(0,3)){
    const actor = b[role+'s'][0]
    await request(app).get('/api/me').auth(actor.token,{type:'bearer'}).expect(200,{id:actor.id,role})
  }
})
it('rejects missing and incorrectly signed credentials',async()=>{
  await request(app).get('/api/me').expect(401)
  await request(app).get('/api/me').auth(issue('y'.repeat(48),randomUUID(),'admin'),{type:'bearer'}).expect(401)
})
it('enforces every role pair in HTTP middleware',async()=>{
  const {default:express}=await import('express')
  for(const required of roles){
    const router=express()
    router.get('/',guard(secret,[required]),(_,res)=>{res.sendStatus(204)})
    for(const role of roles){
      const token=issue(secret,randomUUID(),role)
      await request(router).get('/').auth(token,{type:'bearer'}).expect(role===required?204:403)
    }
  }
})
