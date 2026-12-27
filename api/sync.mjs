import { get, put } from '@vercel/blob'
import { createHash } from 'node:crypto'

export default async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  const code=req.headers['x-habit-key']
  if(!/^[a-f0-9]{32}$/.test(code||''))return res.status(401).end()
  const path='profiles/'+createHash('sha256').update(code).digest('hex')+'.json'
  try {
    if(req.method==='GET'){
      const result=await get(path,{access:'private',useCache:false})
      if(!result)return res.status(404).end()
      const data=await new Response(result.stream).json()
      return res.json({version:result.blob.etag,data})
    }
    if(req.method!=='PUT')return res.status(405).end()
    const {version,data}=req.body||{}
    if(!Array.isArray(data?.items)||!Array.isArray(data?.rewards)||!(version===null||typeof version==='string'&&version.length>0&&version.length<150))return res.status(400).end()
    const body=JSON.stringify(data)
    if(Buffer.byteLength(body)>500000)return res.status(413).end()
    const file=await put(path,body,{access:'private',contentType:'application/json',addRandomSuffix:false,allowOverwrite:!!version,...(version?{ifMatch:version}:{})})
    return res.json({version:file.etag})
  }catch(e){
    if(/precondition|already exists/i.test(e.name+' '+e.message))return res.status(409).end()
    return res.status(503).end()
  }
}
