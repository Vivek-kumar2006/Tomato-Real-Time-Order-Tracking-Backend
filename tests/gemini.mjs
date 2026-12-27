import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
const base=new URL(process.argv[2])
async function post(path,data,token,headers={}){
  const r=await fetch(new URL('/api/'+path,base),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},
    body:JSON.stringify(data)
  })
  assert.ok(r.ok,'HTTP '+r.status+' on '+path.split('/')[0])
  return r.json()
}
const actors=await post('eval/actors',{restaurants:1,customers:1,riders:0,near:{lat:25,lng:87},rider_capacity:2})
const token=actors.customers[0].token
const {id}=await post('orders',{restaurant_id:actors.restaurants[0].id,total:10000},token,
  {'Idempotency-Key':randomUUID()})
try{
  // No local vocabulary matches this paraphrase, so a local answer cannot pass.
  const answer=await post('support/ask',{order_id:id,question:'Please reconstruct the chronology of this purchase.'},token)
  console.log('Support verification',answer.provider,answer.intent,answer.status)
  assert.equal(answer.provider,'gemini')
  assert.equal(answer.intent,'timeline')
  assert.equal(answer.status,'PLACED')
  assert.ok(answer.answer.includes('PLACED at '+answer.timeline[0].at))
  console.log('Gemini selected timeline and returned the stored event')
  for(const [question,intent] of [['Where is my order?','status'],['Why is it late?','delay']]){
    const start=Date.now()
    const result=await post('support/ask',{order_id:id,question},token)
    console.log('Support verification',result.provider,result.intent,result.status,Date.now()-start,'ms')
    assert.equal(result.provider,'gemini')
    assert.equal(result.intent,intent)
    assert.equal(result.status,'PLACED')
    assert.equal(result.delay_reason,'PAYMENT_PENDING')
  }
}finally{
  const result=await post('orders/'+id+'/status',{status:'CANCELLED'},token)
  assert.equal(result.status,'CANCELLED')
  console.log('Synthetic order cancelled')
}
