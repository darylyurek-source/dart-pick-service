// Preserve the public paper desk and keep authenticated controls on a separate route.
import http from 'node:http';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {manualControls} from './manual-close.mjs';
const relay=process.env.DART_RELAY_SECRET;
const template=readFileSync(new URL('./desk.html',import.meta.url),'utf8');
const random=()=>randomBytes(32).toString('hex');
const same=(a,b)=>typeof a==='string' && /^[0-9a-f]{64}$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
let last=0,data,snapshot;
const controlsScript=readFileSync(new URL('./manual-close-browser.js',import.meta.url),'utf8');
const controls=manualControls({hasPosition:(account,symbol,position)=>{
 const book=snapshot?.accounts?.[account];
 return Date.now()-last<=10000 && book?.status==='Trading' &&
  typeof position==='string' && /^[a-f0-9]{32}-[0-9]+$/.test(position) &&
  book.positions?.some(p=>p.symbol===symbol&&p.position_id===position&&p.shares>0&&
   !['manual_close','hard_loss','trailing_exit','mandatory'].includes(p.pending));
}});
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
  if(req.url==='/manual-controls'){
   controls.privateRoute(req,res).catch(()=>{if(!res.headersSent)res.writeHead(503).end();else res.end()});
   return;
  }
  const t=Number(req.headers['x-desk-ms']);
  if(req.method!=='POST'||req.url!=='/snapshot'||!Number.isSafeInteger(t)||Math.abs(Date.now()-t)>12000){
   res.writeHead(403).end();return;
  }
  read(req,524288,body=>{
   const mac=createHmac('sha256',relay).update('desk-v1\n'+t+'\n'+body).digest('hex');
   if(t<=last||!same(req.headers['x-desk-mac'],mac)){res.writeHead(403).end();return}
   try{
    const d=JSON.parse(body);
    if(!['morning','afternoon','adaptive'].every(k=>d.accounts[k]?.label))throw Error();
    if(!last)console.log('Paper dashboard received authenticated snapshot');
    data=body;snapshot=d;last=t;res.writeHead(204).end();
   }catch{res.writeHead(400).end()}
  });
 });
 inbox.on('error',()=>console.error('Private paper dashboard inbox unavailable'));
 inbox.listen(9844,'0.0.0.0');
}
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
async function desk(req,res){
 const path=req.url.split('?')[0], nonce=random();
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-"+nonce+"'; connect-src 'self'");
 res.setHeader('Content-Type','text/html; charset=utf-8');
 if(await controls.publicRoute(req,res,new URL(req.url,'http://dart.invalid')))return;
 if(req.method!=='GET')return res.writeHead(405).end();
 const calendar=path==='/dart2/calendar';
 const state=path==='/dart2/state'||calendar;
 if(!state && !['/dart2','/dart2/'].includes(path))return res.writeHead(404).end();
 if(calendar)return calendarResponse(res);
 if(Date.now()-last>10000)return res.writeHead(503).end(state?'':'<meta http-equiv="refresh" content="5">Dashboard disconnected. Waiting for the paper worker.');
 if(state){res.setHeader('Content-Type','application/json');return res.end(data)}
 res.end(template.replace('<script>','<script nonce="'+nonce+'">').replace('__DESK__',()=>data.replaceAll('<','\\u003c'))
  .replace("mandatory:'Mandatory close'","manual_close:'Manual close',mandatory:'Mandatory close'")
  .replace('</script></html>',()=>'</script><script nonce="'+nonce+'">'+controlsScript+'</script></html>'));
}
// Preserve existing application handling for every other URL and server.
const listen=http.Server.prototype.listen;
http.Server.prototype.listen=function(...args){
 const port=args[0]?.port??args[0];
 if(Number(port)===Number(process.env.PORT||10000)&&this.listenerCount('request')===1){
  const original=this.listeners('request')[0];
  this.off('request',original);
  this.on('request',function(req,res){
   if(/^\/dart2(?:[/?]|$)/.test(req.url)){
    desk(req,res).catch(()=>{if(!res.headersSent)res.writeHead(503).end();else res.end()});
    return;
   }
   return original.call(this,req,res);
  });
  console.log('Read-only paper dashboard route installed');
 }
 return listen.apply(this,args);
};
