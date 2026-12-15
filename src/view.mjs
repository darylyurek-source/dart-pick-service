// Add only the read-only paper desk to the existing public HTTP listener.
// The private snapshot inbox does not expose a public route or send commands.
import http from 'node:http';
import {randomBytes,createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
const relay=process.env.DART_RELAY_SECRET;
const template=readFileSync(new URL('./desk.html',import.meta.url),'utf8');
const hashes=JSON.parse(readFileSync(new URL('./auth.json',import.meta.url),'utf8'));
const random=()=>randomBytes(32).toString('hex');
const same=(a,b)=>typeof a==='string' && /^[0-9a-f]{64}$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
const sessions=new Map();
let last=0,data,used=false;
function read(req,max,done){
 let body='',size=0;
 req.setTimeout(5000,()=>req.destroy());
 req.on('error',()=>{});
 req.setEncoding('utf8');
 req.on('data',b=>{size+=Buffer.byteLength(b);if(size>max)req.destroy();else body+=b});
 req.on('end',()=>{if(req.complete&&size<=max)done(body)});
}
if(relay?.length>=32){
 const inbox=http.createServer((req,res)=>{
  const t=Number(req.headers['x-desk-ms']);
  if(req.method!=='POST'||req.url!=='/snapshot'||!Number.isSafeInteger(t)||Math.abs(Date.now()-t)>12000){
   res.writeHead(403).end();return;
  }
  read(req,131072,body=>{
   const mac=createHmac('sha256',relay).update('desk-v1\n'+t+'\n'+body).digest('hex');
   if(t<=last||!same(req.headers['x-desk-mac'],mac)){res.writeHead(403).end();return}
   try{
    const d=JSON.parse(body);
    if(!['morning','afternoon','adaptive'].every(k=>d.accounts[k]?.label))throw Error();
    if(!last)console.log('Paper dashboard received authenticated snapshot');
    data=body;last=t;res.writeHead(204).end();
   }catch{res.writeHead(400).end()}
  });
 });
 inbox.on('error',()=>console.error('Private paper dashboard inbox unavailable'));
 inbox.listen(9844,'0.0.0.0');
}
const login='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>DART B2 | Sign in</title><style>body{font:16px system-ui;background:#102940;color:white;margin:12vh auto;padding:20px;max-width:360px}button,input{display:block;padding:14px;width:100%;border:0;border-radius:6px;box-sizing:border-box;font:inherit;margin:12px 0}button{background:#53dfc5;font-weight:bold;cursor:pointer}small{color:#a2dcd3}</style><small>PAPER TRADING · READ ONLY</small><h1>DART B2</h1><form action="/dart2/sign-in" method="post"><label>Dashboard password<input type="password" autocomplete="current-password" name="pass" required></label><button>Sign in</button></form>';
// Only locked DART A decisions. Never shift dates or recompute a market label.
const lockedPicks = new Map();
let lastCalendarRead=0, calendarRequest, calendarStatus='Archive only';
async function readCalendar(){
 const key=process.env.DART2_CALENDAR_BRIDGE_KEY;
 if(!key)return;
 const response=await fetch('https://dart-prod-ro-bridge-ox4qhz6boa-pd.a.run.app/db',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
  body:JSON.stringify({operation:'filterEntities',params:{entity_name:'ASelPick',limit:1000}})
 });
 if(!response.ok)throw Error('Calendar read failed');
 const {ok,result}=await response.json();
 if(!ok||!Array.isArray(result)||result.length>=1000)throw Error('Incomplete calendar');
 const rows=result.filter(r=>r.locked===true&&r.status==='decided'&&r.trade_date>='2026-11-01')
  .sort((a,b)=>Date.parse(a.decided_at)-Date.parse(b.decided_at));
 if(!rows.length)throw Error('No calendar records');
 let conflict=false;
 for(const {trade_date:day,decision:side,decided_at:stamp,mode,choice_rule:rule} of rows){
   if(!/^\d{4}-\d\d-\d\d$/.test(day)||!['B','C'].includes(side)||!Number.isFinite(Date.parse(stamp))){
    conflict=true;continue;
   }
   const item=[side,stamp,mode,Boolean(rule?.startsWith('fewer than 30 prior values'))];
   if(!lockedPicks.has(day))lockedPicks.set(day,item);
   else if(JSON.stringify(lockedPicks.get(day))!==JSON.stringify(item)) conflict=true;
  }
  calendarStatus=conflict?'Conflicting records · first decision retained':'';

}
async function calendarResponse(res){
 if(Date.now()-lastCalendarRead>=60000&&!calendarRequest){
  calendarRequest=readCalendar().catch(()=>{calendarStatus='Calendar source unavailable'}).finally(()=>{
   lastCalendarRead=Date.now();calendarRequest=null;
  });
 }
 await calendarRequest;
 res.setHeader('Content-Type','application/json');
 res.end(JSON.stringify({picks:Object.fromEntries(lockedPicks),status:calendarStatus}));
}
function desk(req,res){
 const path=req.url.split('?')[0], nonce=random();
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; connect-src 'self'");
 res.setHeader('Content-Type','text/html; charset=utf-8');
 const sid=/(?:^|;\s*)__Secure-dartdesk=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1];
 const cookie=(v,age)=>res.setHeader('Set-Cookie','__Secure-dartdesk='+v+'; HttpOnly; Secure; SameSite=Strict; Path=/dart2; Max-Age='+age);
 if(path==='/dart2/sign-in'&&req.method==='POST'){
  return read(req,512,body=>{
   const pass=new URLSearchParams(body).get('pass')||'';
   const digest=createHash('sha256').update(pass).digest('hex');
   const first=!used && Date.now()<Date.parse('2026-12-14T02:05:00Z') && same(digest,hashes[1]);
   if(!same(digest,hashes[0])&&!first)return res.writeHead(401).end(login+'<p>Sign-in failed.</p>');
   if(first)used=true;
   for(const [key,until] of sessions)if(until<Date.now())sessions.delete(key);
   const id=random();sessions.set(id,Date.now()+7*86400000);cookie(id,604800);
   res.writeHead(303,{Location:'/dart2/'}).end();
  });
 }
 if(path==='/dart2/logout'&&req.method==='POST'){
  sessions.delete(sid);cookie('',0);return res.writeHead(303,{Location:'/dart2/'}).end();
 }
 if(req.method!=='GET')return res.writeHead(405).end();
 const calendar=path==='/dart2/calendar';
 const state=path==='/dart2/state'||calendar;
 if(!state && !['/dart2','/dart2/'].includes(path))return res.writeHead(404).end();
 if(!(sessions.get(sid)>Date.now()))return state?res.writeHead(401).end():res.end(login);
 if(calendar)return calendarResponse(res);
 if(Date.now()-last>10000)return res.writeHead(503).end(state?'':'<meta http-equiv="refresh" content="5">Dashboard disconnected. Waiting for the paper worker.');
 if(state){res.setHeader('Content-Type','application/json');return res.end(data)}
 res.end(template.replace('<script>','<script nonce="'+nonce+'">').replace('__DESK__',()=>data.replaceAll('<','\\u003c')));
}
// Preserve existing application handling for every other URL and server.
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(...args){
 const port=args[0]?.port??args[0];
 if(Number(port)===Number(process.env.PORT||10000)&&this.listenerCount('request')===1){
  const original=this.listeners('request')[0];
  this.off('request',original);
  this.on('request',function(req,res){
   if(/^\/dart2(?:[/?]|$)/.test(req.url))return desk(req,res);
   return original.call(this,req,res);
  });
  console.log('Read-only paper dashboard route installed');
 }
 return listen.apply(this,args);
};
