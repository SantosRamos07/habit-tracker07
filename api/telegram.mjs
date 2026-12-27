import {get,put} from '@vercel/blob'
import {send,handleCallback} from '@vercel/queue'
import {createHash,createHmac,randomUUID} from 'node:crypto'
const token=process.env.TELEGRAM_BOT_TOKEN?.trim()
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
 if(!answer.ok)throw Error('Telegram unavailable')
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
async function deliver(job){
 if(!token||!job)return
 const {id,rev,d,run,sig}=job
 if(sig!==sign(id+':'+rev+':'+d+':'+run))return
 const path=config(id),old=await read(path),setting=old?.data
 if(!setting?.enabled||setting.rev!==rev)return
 const now=Date.now(),due=at(d,setting.time)
 if(now<due-900)return schedule(id,setting,d)
 const next=Math.max(d+1,localDay(now)+(at(localDay(now),setting.time)<=now?1:0))
 await schedule(id,setting,next)
 if(now-due>1800000||localDay(now)!==d||setting.last===d)return
 const profile=await read('profiles/'+id+'.json')
 if(!profile)return
 const names=pending(profile.data.items,d)
 if(!names.length)return
 const locked=await write(path,{...setting,last:d},old)
 try{
 let text='⏰ HabitBro · '+names.length+' pendiente'+(names.length===1?'':'s')+' para hoy\n\n'
 for(const name of names){if(text.length+name.length>3800){text+='… y más en HabitBro';break}text+='• '+name+'\n'}
 await telegram('sendMessage',{chat_id:setting.chat,text:text+'\n¡Todavía estás a tiempo! 💪',reply_markup:{inline_keyboard:[[{text:'Abrir HabitBro',url:'https://habit-tracker07.vercel.app/'}]]}})
 }catch{
 await write(path,setting,locked);throw Error('Delivery failed')
 }
}
export const POST=handleCallback(deliver)
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}})
export async function PUT(request){
 const code=request.headers.get('x-habit-key')
 if(!/^[a-f0-9]{32}$/.test(code||''))return reply({error:'Vinculá tu perfil primero.'},401)
 const id=hash(code),path=config(id)
 try{
 const {action,time,stamp}=await request.json()
 if(!token)return reply({configured:false})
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
 const bot=await telegram('getMe'),stamp=Date.now()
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
