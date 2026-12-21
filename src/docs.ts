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
export function spec(enabled:boolean){
  return {
    openapi:'3.0.3',info:{title:'Tomato Live',version:'0.1.0'},
    components:{securitySchemes:{bearer:{type:'http',scheme:'bearer',bearerFormat:'JWT'}}},
    paths:{
      '/health':{get:{summary:'Liveness',responses:{200:{...response,content:json(obj({status:str}))}}}},
      '/api/me':{get:{summary:'Check token',security:[{bearer:[]}],
        responses:{200:{...response,content:json(obj({id:str,role:str}))},401:error}}},
      ...(enabled?{'/api/eval/actors':{post:create}}:{})
    }
  }
}
