import {expect,it,vi} from 'vitest'
import {chooseTool} from '../src/supportRouter.js'

const model=(name:string,args='{}')=>vi.fn(async()=>Response.json({
  choices:[{message:{content:'Order delivered',tool_calls:[{function:{name,arguments:args}}]}}]
}))
it('uses an allowed function and ignores provider prose',async()=>{
  const send=model('timeline')
  expect(await chooseTool('Show my journey','test',send)).toBe('timeline')
  expect(send).toHaveBeenCalledTimes(1)
})
it('rejects injected IDs, unknown tools and inherited names',async()=>{
  for(const send of [model('eta','{"order_id":"other"}'),model('cancel'),model('constructor')]){
    expect(await chooseTool('Why is it late?','test',send)).toBe('delay')
  }
})
it('falls back on provider failure or missing configuration',async()=>{
  expect(await chooseTool('When will it arrive?','test',async()=>{throw Error('timeout')})).toBe('eta')
  expect(await chooseTool('Where is my order?','')).toBe('status')
  expect(await chooseTool('Show the timeline','')).toBe('timeline')
  expect(await chooseTool('Tell a joke','')).toBe('unknown')
})
