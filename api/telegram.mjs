import {get,put} from '@vercel/blob'
import {send} from '@vercel/queue'
import {createHash,createHmac,randomUUID} from 'node:crypto'
const raw=process.env.TELEGRAM_BOT_TOKEN?.trim()
const matches=raw?.match(/\b\d{6,16}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g)
const token=matches?.length===1?matches[0]:null
const DAY=86400000, zone=21600000
const localDay=ms=>Math.floor((ms-zone)/DAY)
const at=(day,time)=>day*DAY+zone+Number(time.slice(0,2))*3600000+Number(time.slice(3))*60000
const sign=value=>createHmac('sha256',token).update(value).digest('hex').slice(0,40)
const config=id=>'reminders/'+id+'.json'
const hash=s=>createHash('sha256').update(s).digest('hex')
async function read(path){
 const item=await get(path,{access:'private',useCache:false})
 return item?{data:await new Response(item.stream).json(),etag:item.blob.etag}:null
}
async function write(path,data,old){
 return put(path,JSON.stringify(data),{access:'private',contentType:'application/json',addRandomSuffix:false,allowOverwrite:!!old,...(old?{ifMatch:old.etag}:{})})
}
async function telegram(method,body={}){
 const response=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(9000)})
 const answer=await response.json()
 if(!answer.ok)throw Error('tg'+response.status)
 return answer.result
}
function pending(items,d){
 return items.filter(h=>h.start<=d&&h.week.includes((d+3)%7)&&!h.days.includes(d)&&!h.ice.includes(d)).map(h=>String(h.name).replace(/[\r\n]+/g,' ').slice(0,65))
}
async function schedule(id,setting,d){
 const due=at(d,setting.time),now=Date.now()
 const run=Math.min(due,now+12*3600000)
 const tag=id+':'+setting.rev+':'+d+':'+run
 await send('habitbro-reminders',{id,rev:setting.rev,d,run,sig:sign(tag)},{delaySeconds:Math.max(0,Math.ceil((run-now)/1000)),retentionSeconds:86400,idempotencyKey:hash(id+setting.rev+d+':'+Math.floor(run/60000))})
}
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})
async function PUT(request){
 const code=request.headers['x-habit-key']
 if(!/^[a-f0-9]{32}$/.test(code||''))return reply({error:'Vinculá tu perfil primero.'},401)
 const id=hash(code),path=config(id)
 try{
 const {action,time,stamp}=request.body||{}
 if(!raw)return reply({configured:false})
 if(!token)return reply({error:'El token de BotFather guardado en Vercel tiene un formato incorrecto. Copiá la clave completa.'},422)
 const old=await read(path),setting=old?.data
 const status=s=>reply({configured:true,linked:!!s?.chat,enabled:!!s?.enabled,time:s?.time})
 if(action==='status')return status(setting)
 if(action==='off'){
 if(setting)await write(path,{...setting,enabled:false,rev:randomUUID()},old)
 return status({...setting,enabled:false})
 }
 if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||typeof time!=='string')return reply({error:'Elegí una hora válida.'},400)
 if(!await read('profiles/'+id+'.json'))return reply({error:'Sincronizá tu perfil antes de vincular.'},400)
 if(action==='start'){
 let bot
 try{bot=await telegram('getMe')}catch(e){
 return reply({error:['tg401','tg404'].includes(e.message)?'Telegram rechazó la clave. Revisá el token de BotFather.':e.message==='tg429'?'Telegram pidió esperar antes de reintentar.':'Telegram no respondió a tiempo. Volvé a intentar.'},502)
 }
 const stamp=Date.now()
 return reply({url:'https://t.me/'+bot.username+'?start='+sign('pair:'+id+':'+stamp),stamp})
 }
 let chat=setting?.chat
 if(action==='confirm'){
 if(!Number.isSafeInteger(stamp)||stamp>Date.now()||Date.now()-stamp>600000)return reply({error:'El enlace venció. Volvé a vincular.'},400)
 const command='/start '+sign('pair:'+id+':'+stamp)
 const updates=await telegram('getUpdates',{offset:-50,timeout:0,allowed_updates:['message']})
 const message=updates.map(u=>u.message).find(m=>m?.chat.type==='private'&&m.text===command)
 if(!message)return reply({error:'Abrí Telegram, pulsá Iniciar y luego confirmá aquí.'},400)
 chat=message.chat.id
 }else if(action!=='save'||!chat)return reply({error:'Vinculá Telegram primero.'},400)
 const current={chat,time,enabled:true,rev:randomUUID(),last:setting?.last??null}
 const now=Date.now(),today=localDay(now)
 const record=await write(path,current,old)
 try{await schedule(id,current,today+(at(today,time)<=now||current.last===today?1:0))}
 catch{await write(path,setting||{enabled:false},record);return reply({error:'No se pudo programar. Intentá de nuevo.'},503)}
 return status(current)
 }catch{return reply({error:'No se pudo conectar. Revisá el bot y volvé a intentar.'},503)}
}
export default async function handler(req,res){
 const response=req.method==='PUT'?await PUT(req):reply({error:'Método no permitido'},405)
 res.setHeader('Cache-Control','private, no-store')
 return res.status(response.status).json(await response.json())
}

