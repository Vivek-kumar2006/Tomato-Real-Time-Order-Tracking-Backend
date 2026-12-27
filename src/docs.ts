const str={type:'string'}
const count={type:'integer',minimum:0,maximum:1000}
function obj(properties:Record<string,unknown>,required=Object.keys(properties)){
  return {type:'object',properties,required,additionalProperties:false}
}
function json(schema:unknown){
  return {'application/json':{schema}}
}
const actor={id:{...str,format:'uuid'},token:str}
const list=(items:unknown)=>({type:'array',items})
const response={description:'Success'}
const error={description:'Request failed',content:json(obj({error:obj({code:str,message:str})}))}
const create={
  summary:'Provision evaluation actors',
  requestBody:{required:true,content:json(obj({
    riders:count,restaurants:count,customers:count,
    rider_capacity:{type:'integer',minimum:1,maximum:100,default:2},
    near:obj({lat:{type:'number',minimum:-90,maximum:90},lng:{type:'number',minimum:-180,maximum:180}})
  },['riders','restaurants','customers','near']))},
  responses:{200:{...response,content:json(obj({
    riders:list(obj({...actor,capacity:{type:'integer'}})),
    restaurants:list(obj(actor)),customers:list(obj(actor))
  }))},default:error}
}
const security=[{bearer:[]}]
const id={type:'string',format:'uuid'}
const orderId={in:'path',name:'id',required:true,schema:id}
const money={type:'integer',minimum:1,maximum:2147483647,description:'Paise'}
const status={type:'string',enum:['PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED']}
const point=obj({lat:{type:'number',minimum:-90,maximum:90},lng:{type:'number',minimum:-180,maximum:180}})
const fields={id,status,total:money,customer_id:id,restaurant_id:id,rider_id:{...id,nullable:true},
  dropoff:point,payment_status:{type:'string',enum:['PENDING','PAID']},created_at:{type:'string',format:'date-time'}}
const success=(schema:unknown)=>({...response,content:json(schema)})
const body=(schema:unknown)=>({required:true,content:json(schema)})
const orderPaths={
  '/api/orders':{post:{summary:'Create or replay checkout',security,
    parameters:[{name:'Idempotency-Key',in:'header',required:true,schema:{...str,minLength:1,maxLength:255}}],
    requestBody:body(obj({restaurant_id:id,total:money,dropoff:point},['restaurant_id','total'])),
    responses:{201:success(obj(fields)),409:error,default:error}}},
  '/api/orders/{id}':{get:{summary:'Read order and timeline',security,parameters:[orderId],
    responses:{200:success(obj({...fields,events:list(obj({status,at:{type:'string',format:'date-time'}}))})),default:error}}},
  '/api/orders/{id}/status':{post:{summary:'Advance or cancel an order',security,parameters:[orderId],
    requestBody:body(obj({status})),responses:{200:success(obj(fields)),403:error,409:error,default:error}}},
  '/api/payments/webhook':{post:{summary:'Receive payment confirmation',
    parameters:[{in:'header',name:'X-Signature',required:true,schema:str,description:'t=<seconds>,v1=<hex HMAC-SHA256 of timestamp, dot and raw body>'}],
    requestBody:body(obj({id:str,type:{type:'string',enum:['payment.succeeded']},data:obj({order_id:id,amount:money})})),
    responses:{200:success(obj({result:str})),400:error,422:error,default:error}}}
}
export function spec(enabled:boolean){
  return {
    openapi:'3.0.3',info:{title:'Tomato Live',version:'1.0.0',description:'Separate per-actor budgets for checkout, transitions, support and rider traffic. Evaluation provisioning uses a shared budget. On 429 wait Retry-After seconds.'},
    components:{securitySchemes:{bearer:{type:'http',scheme:'bearer',bearerFormat:'JWT'}}},
    paths:{
      ...orderPaths,
      '/api/orders/{id}/track':{get:{security,summary:'Owner or admin SSE stream',
        description:'Snapshot on every connection, then status, location and eta. Heartbeats every 20 seconds. EventSource may pass token in the query.',
        parameters:[orderId],responses:{200:{description:'Tracking stream',content:{'text/event-stream':{schema:str}}},default:error}}},
      '/api/restaurants/{id}/dispatch':{get:{security,summary:'Restaurant or admin. Current demand and available slots within 1 km',parameters:[orderId],
        responses:{200:success(obj({waiting:{type:'integer'},free_slots:{type:'integer'},surge:{type:'boolean'},initial_radius_m:{type:'integer'},surge_offers:{type:'integer'}})),429:error,default:error}}},
      '/api/riders/{id}/route':{get:{security,summary:'Rider only. Shared pickup and suggested delivery sequence',parameters:[orderId],
        responses:{200:success(obj({routes:list(obj({batch_id:{...id,nullable:true},
          pickup:obj({restaurant_id:id,lat:{type:'number'},lng:{type:'number'},order_ids:list(id)}),
          stops:list(obj({order_id:id,sequence:{type:'integer'},dropoff:point,status}))}))})),429:error,default:error}}},
      '/api/riders/{id}/offers':{get:{security,summary:'List your live dispatch offers',parameters:[orderId],
        responses:{200:success(obj({offers:list(obj({offer_id:id,order_id:id}))})),default:error}}},
      '/api/riders/{id}/offers/{offerId}/accept':{post:{security,summary:'Claim before the 30 second cutoff',
        parameters:[orderId,{...orderId,name:'offerId'}],
        responses:{200:success(obj({offer_id:id,order_id:id,rider_id:id})),403:error,409:error,default:error}}},
      '/api/riders/{id}/location':{post:{
        summary:'Update your location every five seconds',security,parameters:[orderId],
        requestBody:body(obj({lat:{type:'number',minimum:-85.05112878,maximum:85.05112878},lng:{type:'number',minimum:-180,maximum:180}})),
        responses:{200:success(obj({ok:{type:'boolean'}})),400:error,403:error,503:error,default:error}}},
      '/api/riders/{id}/online':{post:{
        summary:'Set your availability. A fresh ping is still required.',security,parameters:[orderId],
        requestBody:body(obj({online:{type:'boolean'}})),
        responses:{200:success(obj({online:{type:'boolean'}})),default:error}}},
      '/health':{get:{summary:'PostgreSQL and Redis readiness',responses:{200:{...response,content:json(obj({status:str}))}}}},
      '/api/support/ask':{post:{summary:'Ask about status, ETA or delay (owner or admin)',security,
        requestBody:{required:true,content:json(obj({order_id:id,question:{...str,example:'Why is it late?',maxLength:500}}))},
        responses:{200:{description:'Grounded answer, status, eta_seconds, delay_reason, timeline and provider (gemini or local). Provider labels tool selection only.'},default:error}}},
      '/api/me':{get:{summary:'Check token',security:[{bearer:[]}],
        responses:{200:{...response,content:json(obj({id:str,role:str}))},401:error}}},
      ...(enabled?{'/api/eval/actors':{post:create}}:{})
    }
  }
}
