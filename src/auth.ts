import jwt from 'jsonwebtoken'
import type {RequestHandler,Response} from 'express'
import {z} from 'zod'
import {allowed,roles,type Role} from './roles.js'

export function fail(res:Response,status:number,code:string,message:string){
  res.status(status).json({error:{code,message}})
}

const audience='tomato-api'
const issuer='tomato-live'
const claims=z.object({sub:z.string().uuid(),role:z.enum(roles),exp:z.number()})

export function issue(secret:string,id:string,role:Role){
  return jwt.sign({role},secret,{algorithm:'HS256',subject:id,issuer,audience,expiresIn:'24h'})
}

export function guard(secret:string,accepted:readonly Role[]):RequestHandler{
  return (req,res,next)=>{
    const token=/^Bearer (\S+)$/i.exec(req.get('Authorization')??'')?.[1]
    try{
      const {sub,role,exp}=claims.parse(jwt.verify(token??'',secret,{algorithms:['HS256'],audience,issuer}))
      if(!allowed(role,accepted)) return fail(res,403,'FORBIDDEN','Role not permitted')
      res.locals.exp=exp
      res.locals.actor={id:sub,role}
    }catch{
      return fail(res,401,'UNAUTHORIZED','A valid bearer token is required')
    }
    next()
  }
}
