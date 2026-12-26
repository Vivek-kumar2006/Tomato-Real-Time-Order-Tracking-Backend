// Run once per deployment. This creates a cron-job.org check.
const url=new URL('/health',process.argv[2])
const key=process.env.CRON_JOB_API_KEY
if(url.protocol!=='https:'||!key)throw Error('Provide an HTTPS deployment URL and CRON_JOB_API_KEY')
const check=await fetch(url)
if(!check.ok||(await check.json()).status!=='ok')throw Error('Deployment is not ready')
const response=await fetch('https://api.cron-job.org/jobs',{method:'PUT',
  headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
  body:JSON.stringify({job:{title:'Tomato readiness',url:url.href,enabled:true,saveResponses:false,
    schedule:{timezone:'UTC',expiresAt:0,hours:[-1],mdays:[-1],minutes:[0,10,20,30,40,50],months:[-1],wdays:[-1]}}})})
if(!response.ok)throw Error('Monitor creation failed '+response.status)
console.log('Created monitor',(await response.json()).jobId)
