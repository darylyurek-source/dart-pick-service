import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';

const owner = 'darylyurek@gmail.com';
const cookieName = '__Host-dart-owner';
const stateCookie = '__Host-dart-oauth';
const hours12 = 43200000;
const id = () => randomBytes(24).toString('hex');
const validID = value => typeof value === 'string' && /^[a-f0-9]{48}$/.test(value);
const accountPattern = /^(?:[bcd]_)?(?:morning|afternoon|adaptive)$/;
const cookie = (req, name) => req.headers.cookie?.split(';').map(s => s.trim())
 .find(s => s.startsWith(name+'='))?.slice(name.length+1);
const setCookie = (name, value, seconds) =>
 name+'='+value+'; Path=/; Max-Age='+seconds+'; HttpOnly; Secure; SameSite=Lax';
const json = (res, status, value) => res.writeHead(status, {
 'Content-Type':'application/json', 'Cache-Control':'no-store'
}).end(JSON.stringify(value));
const redirect = (res, location, cookies=[]) =>
 res.writeHead(303, {Location:location, 'Set-Cookie':cookies, 'Cache-Control':'no-store'}).end();

function message(req, max) {
 return new Promise((resolve,reject)=>{
  let size=0;const chunks=[];
  req.setTimeout(3000,()=>req.destroy());
  req.on('error',reject);
  req.on('aborted',()=>reject(Error('Aborted')));
  req.on('data',chunk=>{size+=chunk.length;if(size>max){reject(Error('Too large'));req.destroy()}else chunks.push(chunk)});
  req.on('end',()=>resolve(Buffer.concat(chunks)));
 });
}

export function manualControls({
 env=process.env, now=Date.now, fetcher=fetch, hasPosition
}={}) {
 const clientID=env.DART_GOOGLE_CLIENT_ID, clientSecret=env.DART_GOOGLE_CLIENT_SECRET;
 const secret=env.DART_CLOSE_RELAY_SECRET||'';
 const origin=env.DART_PUBLIC_ORIGIN;
 const enabled=Boolean(clientID&&clientSecret&&secret.length>=32&&origin&&/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin));
 const callback=origin+'/dart2/sign-in/callback';
 const sessions=new Map(), states=new Map(), tickets=new Map(), commands=new Map(), polls=new Map();
 const signature=(direction,nonce,body)=>createHmac('sha256',secret)
  .update('dart-close-v1\n'+direction+'\n'+nonce+'\n').update(body).digest('hex');
 const signatureMatches=(actual,expected)=>typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)
  &&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));

 function prune() {
  const stamp=now();
  for(const map of [sessions,states,tickets,polls])
   for(const [key,item] of map)if(item.expires<=stamp)map.delete(key);
  for(const [key,item] of commands)if(item.expires+60000<=stamp)commands.delete(key);
 }
 function identity(req) {
  const key=cookie(req,cookieName), session=sessions.get(key);
  return enabled&&session?.email===owner&&session.verified===true&&session.expires>now()?key:null;
 }

 async function publicRoute(req,res,url) {
  const path=url.pathname;
  const routes=['/dart2/sign-in','/dart2/sign-in/callback','/dart2/manual/session',
   '/dart2/manual/sign-out','/dart2/manual/ticket','/dart2/manual/close','/dart2/manual/status'];
  if(!routes.includes(path))return false;
  prune();
  if(path==='/dart2/manual/session'&&req.method==='GET'){
   json(res,200,{enabled,signedIn:Boolean(identity(req))});return true;
  }
  if(!enabled){json(res,503,{error:'Owner sign-in is unavailable.'});return true}
  if(path==='/dart2/sign-in'&&req.method==='GET'){
   if(states.size>=200){json(res,503,{error:'Sign-in is temporarily busy.'});return true}
   const state=id(), verifier=randomBytes(48).toString('base64url');
   states.set(state,{verifier,expires:now()+300000});
   const params=new URLSearchParams({client_id:clientID,redirect_uri:callback,response_type:'code',
    scope:'openid email',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method:'S256',prompt:'select_account'});
   redirect(res,'https://accounts.google.com/o/oauth2/v2/auth?'+params,[setCookie(stateCookie,state,300)]);
   return true;
  }
  if(path==='/dart2/sign-in/callback'&&req.method==='GET'){
   const state=url.searchParams.get('state'), code=url.searchParams.get('code');
   const saved=state===cookie(req,stateCookie)?states.get(state):null;
   const clear=setCookie(stateCookie,'',0);
   if(!saved||!code||saved.expires<=now()){
    redirect(res,'/dart2/?sign-in=failed',[clear]);return true;
   }
   states.delete(state);
   try {
    const exchange=await fetcher('https://oauth2.googleapis.com/token',{
     method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
     body:new URLSearchParams({client_id:clientID,client_secret:clientSecret,code,
      code_verifier:saved.verifier,redirect_uri:callback,grant_type:'authorization_code'})
    });
    if(!exchange.ok)throw Error();
    const {access_token:token}=await exchange.json();
    if(typeof token!=='string'||!token)throw Error();
    const response=await fetcher('https://openidconnect.googleapis.com/v1/userinfo',{
     headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)
    });
    if(!response.ok)throw Error();
    const info=await response.json();
    if(info.email!==owner||info.email_verified!==true||typeof info.sub!=='string'||!info.sub)throw Error();
    const key=id();
    const previous=identity(req);
    if(previous)sessions.delete(previous);
    sessions.set(key,{email:info.email,verified:true,sub:info.sub,expires:now()+hours12});
    redirect(res,'/dart2/',[clear,setCookie(cookieName,key,43200)]);
   }catch{redirect(res,'/dart2/?sign-in=failed',[clear])}
   return true;
  }

  const session=identity(req);
  if(!session){json(res,401,{error:'Sign in with the approved Google account.'});return true}
  if(path==='/dart2/manual/status'&&req.method==='GET'){
   const command=commands.get(url.searchParams.get('id'));
   if(command?.session!==session)json(res,404,{error:'Close request not found.'});
   else json(res,200,{result:command.result||(now()>=command.expires?'expired':'queued')});
   return true;
  }
  if(req.method!=='POST'||req.headers.origin!==origin||
    req.headers['content-type']?.split(';')[0]!=='application/json'){
   json(res,403,{error:'Close request rejected.'});return true;
  }
  if(path==='/dart2/manual/sign-out'){
   sessions.delete(session);
   for(const [key,item] of tickets)if(item.session===session)tickets.delete(key);
   jsonWithSignout(res);return true;
  }

  let input;
  try{input=JSON.parse(await message(req,2048))}catch{
   json(res,400,{error:'Invalid close request.'});return true;
  }
  if(identity(req)!==session){json(res,401,{error:'Sign-in expired.'});return true}
  if(path==='/dart2/manual/ticket'){
   const {account,symbol,position}=input||{};
   if(typeof account!=='string'||!accountPattern.test(account)||
     !hasPosition?.(account,symbol,position)){
    json(res,409,{error:'That position is unavailable or already closing.'});return true;
   }
   if(tickets.size>=100){json(res,429,{error:'Too many close requests.'});return true}
   const token=id();
   tickets.set(token,{session,account,symbol,position,expires:now()+10000});
   json(res,200,{ticket:token});return true;
  }
  if(path==='/dart2/manual/close'){
   const token=input?.ticket, ticket=validID(token)?tickets.get(token):null;
   if(!ticket||ticket.session!==session||ticket.expires<=now()||
     ['account','symbol','position'].some(field=>input[field]!==ticket[field])){
    json(res,409,{error:'Close request expired or already used.'});return true;
   }
   tickets.delete(token);
   if(!hasPosition?.(ticket.account,ticket.symbol,ticket.position)){
    json(res,409,{error:'That position is unavailable or already closing.'});return true;
   }
   if([...commands.values()].some(c=>c.position===ticket.position&&c.account===ticket.account&&
     (!c.result&&c.expires>now()||['closing','already_closing'].includes(c.result)))){
    json(res,409,{error:'This position already has a close request.'});return true;
   }
   if([...commands.values()].filter(c=>!c.result&&c.expires>now()).length>=20){
    json(res,429,{error:'The worker close queue is full.'});return true;
   }
   commands.set(token,{...ticket});
   json(res,202,{id:token});return true;
  }
  json(res,405,{error:'Method not allowed.'});return true;
 }

 function jsonWithSignout(res) {
  res.setHeader('Set-Cookie',setCookie(cookieName,'',0));
  json(res,200,{signedIn:false});
 }

 async function privateRoute(req,res) {
  if(!enabled||req.method!=='POST')return res.writeHead(403).end();
  const nonce=req.headers['x-close-nonce'];
  if(typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce))return res.writeHead(403).end();
  let raw, input;
  try{raw=await message(req,8192);input=JSON.parse(raw)}catch{return res.writeHead(400).end()}
  if(!signatureMatches(req.headers['x-close-mac'],signature('poll',nonce,raw))||
    !Number.isSafeInteger(input?.ms)||Math.abs(now()-input.ms)>10000||
    !Array.isArray(input.results)||input.results.length>20)return res.writeHead(403).end();
  prune();
  if(polls.has(nonce))return res.writeHead(403).end();
  polls.set(nonce,{expires:now()+20000});
  for(const ack of input.results){
   const command=commands.get(ack?.id);
   if(command&&!command.result&&['closing','already_closing','position_unavailable',
      'window_closed','expired'].includes(ack.result))command.result=ack.result;
  }
  const pending=[];
  for(const [id,c] of commands)if(!c.result&&now()<c.expires&&sessions.has(c.session)){
   const {account,symbol,position,expires}=c;
   pending.push({id,account,symbol,position,expires});
  }
  const body=Buffer.from(JSON.stringify(pending));
  res.writeHead(200,{'Content-Type':'application/json','X-Close-Mac':signature('commands',nonce,body)}).end(body);
 }
 return {publicRoute,privateRoute};
}
