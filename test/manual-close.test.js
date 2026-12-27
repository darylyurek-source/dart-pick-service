import assert from 'node:assert/strict';
import http from 'node:http';
import {createHmac,randomBytes} from 'node:crypto';
import {test} from 'node:test';
import {manualControls} from '../src/manual-close.mjs';

const origin='https://dart.example';
const secret='fixture-control-key-for-isolated-tests';
const owner='darylyurek@gmail.com';
const target={account:'b_afternoon',symbol:'TEST',position:'a'.repeat(32)+'-1'};

async function fixture(t){
 let stamp=100000;
 let who={email:owner,email_verified:true,sub:'verified-owner'}, available=true;
 const controller=manualControls({
  env:{DART_GOOGLE_CLIENT_ID:'local-test-client',DART_GOOGLE_CLIENT_SECRET:'test-only',
   DART_CLOSE_RELAY_SECRET:secret,DART_PUBLIC_ORIGIN:origin},
  now:()=>stamp,
  hasPosition:(account,symbol,position)=>available&&account===target.account&&symbol===target.symbol&&position===target.position,
  fetcher:async(url,options)=>{
   if(url.includes('/token')){
    assert.ok(options.body.get('code_verifier'));
    return Response.json({access_token:'fixture'});
   }
   assert.equal(options.headers.Authorization,'Bearer fixture');
   if(!who)throw Error('Google unavailable');
   return Response.json(who);
  }
 });
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,origin);
  if(url.pathname==='/manual-controls')return controller.privateRoute(req,res);
  if(!await controller.publicRoute(req,res,url)){
   res.writeHead(200,{'Content-Type':'text/plain'}).end('public dashboard');
  }
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const root='http://127.0.0.1:'+server.address().port;
 const get=(path,session)=>fetch(root+path,{headers:session?{Cookie:session}:{},redirect:'manual'});
 const post=(path,body,session,site=origin)=>fetch(root+'/dart2/manual/'+path,{
  method:'POST',headers:{Origin:site,'Content-Type':'application/json',Cookie:session||''},body:JSON.stringify(body)
 });
 const signIn=async ()=>{
  const first=await get('/dart2/sign-in');
  const state=new URL(first.headers.get('Location')).searchParams.get('state');
  const response=await get('/dart2/sign-in/callback?code=fixture&state='+state,
   first.headers.getSetCookie()[0].split(';')[0]);
  const issued=response.headers.getSetCookie().find(x=>x.startsWith('__Host-dart-owner='));
  return {issued,session:issued?.split(';')[0],location:response.headers.get('Location')};
 };
 const ticket=async session=>(await (await post('ticket',target,session)).json()).ticket;
 const poll=async(results=[],nonce=randomBytes(16).toString('hex'))=>{
  const body=JSON.stringify({ms:stamp,results});
  const sign=(kind,value)=>createHmac('sha256',secret).update('dart-close-v1\n'+kind+'\n'+nonce+'\n'+value).digest('hex');
  const response=await fetch(root+'/manual-controls',{
   method:'POST',body,headers:{'X-Close-Nonce':nonce,'X-Close-Mac':sign('poll',body)}
  });
  if(!response.ok)return {status:response.status};
  const raw=await response.text();
  assert.equal(response.headers.get('x-close-mac'),sign('commands',raw));
  return {status:response.status,items:JSON.parse(raw)};
 };
 return {get,post,signIn,ticket,poll,advance:ms=>{stamp+=ms},who:value=>{who=value},available:value=>{available=value}};
}

test('owner session only, secure cookie for twelve hours, and sign out',async t=>{
 const f=await fixture(t);
 assert.equal((await f.get('/dart2/')).status,200);
 assert.equal((await f.post('ticket',target)).status,401);
 const {session,issued}=await f.signIn();
 assert.match(issued,/Max-Age=43200; HttpOnly; Secure; SameSite=Lax/);
 f.advance(43199999);
 assert.equal((await (await f.get('/dart2/manual/session',session)).json()).signedIn,true);
 f.advance(1);
 assert.equal((await f.post('ticket',target,session)).status,401);
 const other=(await f.signIn()).session;
 assert.equal((await f.post('sign-out',{},other)).status,200);
 assert.equal((await f.post('ticket',target,other)).status,401);
});

test('reject any other or unverified Google account and preserve public view on failure',async t=>{
 const f=await fixture(t);
 for(const who of [{email:'other@gmail.com',email_verified:true,sub:'x'},
                    {email:owner,email_verified:false,sub:'x'},null]){
  f.who(who);
  const attempt=await f.signIn();
  assert.equal(attempt.session,undefined);
  assert.equal(attempt.location,'/dart2/?sign-in=failed');
  assert.equal((await f.get('/dart2/')).status,200);
  assert.equal((await f.post('close',target)).status,401);
 }
});

test('double submit sends one command and worker result is visible to the owner',async t=>{
 const f=await fixture(t), {session}=await f.signIn();
 const close={...target,ticket:await f.ticket(session)};
 const replies=await Promise.all([f.post('close',close,session),f.post('close',close,session)]);
 assert.deepEqual(replies.map(r=>r.status).sort(),[202,409]);
 const {id}=await replies.find(r=>r.status===202).json();
 const read=await f.poll();
 assert.deepEqual(read.items,[{id,...target,expires:110000}]);
 assert.deepEqual((await f.poll([{id,result:'closing'}])).items,[]);
 assert.equal((await (await f.get('/dart2/manual/status?id='+id,session)).json()).result,'closing');
 assert.equal((await f.get('/dart2/manual/status?id='+id)).status,401);
 assert.equal((await f.post('close',close,session)).status,409);
});

test('expire at ten seconds and refuse wrong account, cross-origin and stale position',async t=>{
 const f=await fixture(t), {session}=await f.signIn();
 const expired={...target,ticket:await f.ticket(session)};
 f.advance(10000);
 assert.equal((await f.post('close',expired,session)).status,409);
 const fresh={...target,ticket:await f.ticket(session)};
 assert.equal((await f.post('close',{...fresh,account:'morning'},session)).status,409);
 assert.equal((await f.post('close',fresh,session,'https://other.example')).status,403);
 f.available(false);
 assert.equal((await f.post('close',fresh,session)).status,409);
 assert.deepEqual((await f.poll()).items,[]);
});

test('signed worker poll is single-use and a command expires while waiting for the worker',async t=>{
 const f=await fixture(t), {session}=await f.signIn();
 const accepted=await f.post('close',{...target,ticket:await f.ticket(session)},session);
 const {id}=await accepted.json();
 const nonce='1'.repeat(32);
 assert.equal((await f.poll([],nonce)).items.length,1);
 assert.equal((await f.poll([],nonce)).status,403);
 f.advance(10000);
 assert.equal((await f.poll()).items.length,0);
 assert.equal((await (await f.get('/dart2/manual/status?id='+id,session)).json()).result,'expired');
});
