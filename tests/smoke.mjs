import assert from 'node:assert/strict'
const base='http://127.0.0.1:3000'
const response=await fetch(base+'/api/eval/actors',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({riders:2,restaurants:1,customers:1,near:{lat:25.25,lng:86.98},rider_capacity:2})})
assert.equal(response.status,200)
const actors=await response.json()
assert.equal(actors.riders.length,2)
assert.equal(actors.riders[0].capacity,2)
for(const role of ['rider','restaurant','customer']){
  const {id,token}=actors[role+'s'][0]
  const me=await fetch(base+'/api/me',{headers:{Authorization:'Bearer '+token}})
  assert.deepEqual(await me.json(),{id,role})
}
assert.equal((await fetch(base+'/docs')).status,200)
console.log('Actor tokens and docs OK')
