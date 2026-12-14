// Run separately from the existing HTTP server, on a private-only Render port.
import net from 'node:net';
import {randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
const secret=process.env.DART_RELAY_SECRET;
if(!secret || secret.length<32) throw Error('Missing relay secret');
const endpoint=process.env.DART_RELAY_PORT || '9843';
const waiting=new Map();
const sign=x=>createHmac('sha256',secret).update(x).digest('hex');
const server=net.createServer(s=>{
 const challenge=randomBytes(32).toString('hex');
 s.setTimeout(10000,()=>s.destroy());
 s.on('error',()=>s.destroy());
 s.write(challenge+'\n');
 let auth=Buffer.alloc(0);
 function identify(buf){
  auth=Buffer.concat([auth,buf]);
  if(auth.length<67)return;
  const role=String.fromCharCode(auth[0]);
  if(auth.length!==67 || !['P','B'].includes(role) ||
    !timingSafeEqual(auth,Buffer.from(role+' '+sign(role+challenge)+'\n')) || waiting.has(role))return s.destroy();
  s.off('data',identify);
  s.setTimeout(0);
  s.setKeepAlive(true,10000);
  waiting.set(role,s);
  s.on('close',()=>{if(waiting.get(role)===s)waiting.delete(role)});
  const peer=waiting.get(role==='P'?'B':'P');
  if(!peer)return;
  const id=randomBytes(32).toString('hex');
  for(const [a,b] of [[s,peer],[peer,s]]){
   a.on('close',()=>b.destroy());
   a.write(id+' '+sign('pair'+a._nonce+id)+'\n');
   a.pipe(b);
  }
 }
 s._nonce=challenge;
 s.on('data',identify);
});
server.maxConnections=12;
server.listen(Number(endpoint),process.env.DART_RELAY_BIND||'0.0.0.0',()=>console.log('Feed relay listening'));
