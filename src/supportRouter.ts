const tokens=(s:string)=>s.toLowerCase().match(/[a-z]+/g)??[]
// Multinomial naive Bayes with equal priors and Laplace smoothing.
const samples={
  timeline:'history timeline events changes stages previous progress happened sequence',
  status:'where where location track tracking rider driver food order status current now reached update',
  eta:'when when arrive arrival how long minutes time eta delivery expected coming soon',
  delay:'why why late late delayed delay delays slow stuck taking forever waiting overdue reason'
}
const vocab=new Set(tokens(Object.values(samples).join(' ')))
function classify(question:string):Intent{
  const words=tokens(question).filter(w=>vocab.has(w))
  if(!words.length)return 'unknown'
  return Object.entries(samples).map(([intent,s])=>{
    const bag=tokens(s)
    const score=words.reduce((sum,w)=>sum+Math.log((1+bag.filter(t=>t===w).length)/(bag.length+vocab.size)),0)
    return {intent,score}
  }).sort((a,b)=>b.score-a.score)[0].intent as Intent
}


type Intent=keyof typeof samples|'unknown'
const descriptions={
  status:'Where is the order or rider now?',
  eta:'When is delivery expected?',
  timeline:'What happened to this order, in time order?',
  delay:'Why is this order late? Identify the observed stage only.'
}
const tools=Object.entries(descriptions).map(([name,description])=>({
  type:'function',function:{name,description,parameters:{type:'object',properties:{},additionalProperties:false}}
}))

// Only the question leaves the service. The server binds the authorized order.
export async function chooseTool(question:string,key=process.env.GROQ_API_KEY,send=fetch):Promise<Intent>{
  const fallback=classify(question)
  if(!key)return fallback
  try{
    const response=await send('https://api.groq.com/openai/v1/chat/completions',{
      method:'POST',signal:AbortSignal.timeout(2500),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({
        model:process.env.GROQ_MODEL||'llama-3.3-70b-versatile',
        messages:[
          {role:'system',content:'Select one tool for the delivery question. Never supply IDs or arguments. For unrelated requests use no tool.'},
          {role:'user',content:question}
        ],tools,tool_choice:'auto',temperature:0,max_tokens:96
      })
    })
    if(!response.ok)return fallback
    const calls=(await response.json()).choices[0].message.tool_calls
    if(!Array.isArray(calls)||calls.length!==1)return fallback
    const fn=calls[0].function
    if(typeof fn.name!=='string'||!Object.hasOwn(descriptions,fn.name))return fallback
    const args=JSON.parse(fn.arguments)
    if(!args||Array.isArray(args)||typeof args!=='object'||Object.keys(args).length)return fallback
    return fn.name as keyof typeof descriptions
  }catch{return fallback}
}
