(() => {
 const panel = document.querySelector('#positions');
 if (!panel) return;
 const bar = document.createElement('div');
 const notice = document.createElement('div');
 notice.setAttribute('role','status');
 bar.hidden = true;
 panel.before(bar,notice);
 const inFlight = new Map();
 const exits = new Set(['manual_close','hard_loss','trailing_exit','mandatory']);
 const errors = {
  expired:'The close request expired before the worker accepted it.',
  window_closed:'The trading window has closed.',
  position_unavailable:'That position is no longer available in this account.'
 };
 let approved = false;
 const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

 async function request(path, body) {
  const options = {cache:'no-store',signal:AbortSignal.timeout(4000)};
  if (body !== undefined) Object.assign(options, {method:'POST',
   headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response = await fetch('/dart2/manual/'+path,options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'The close service is unavailable.');
  return result;
 }

 function controls() {
  const table = panel.querySelector('table'), book = data.accounts[selected];
  if (!table || !book) return;
  for(const el of table.querySelectorAll('[data-close-control]'))el.remove();
  if (!approved || !online) return;
  const holdings = book.positions.filter(p=>p.shares>0);
  const rows = [...table.querySelectorAll('tbody tr')];
  if (!holdings.length || rows.length !== holdings.length) return;
  const header = document.createElement('th');
  header.dataset.closeControl='';
  header.scope='col';
  header.textContent='Close';
  table.querySelector('thead tr').append(header);
  rows.forEach((row,index)=>{
   const position=holdings[index];
   if(row.cells[1]?.textContent!==position.symbol||!position.position_id) return;
   const cell=document.createElement('td');
   cell.dataset.closeControl='';
   const button=document.createElement('button');
   const closing=inFlight.has(position.position_id)||exits.has(position.pending);
   button.type='button';
   button.disabled=closing||book.status!=='Trading';
   button.textContent=closing?'Closing…':'Close Position Now';
   button.onclick=()=>closePosition(selected,position,button);
   cell.append(button);row.append(cell);
  });
 }

 async function closePosition(account, position, button) {
  const key=position.position_id;
  if (!approved||button.disabled||inFlight.has(key)) return;
  inFlight.set(key,'queued');
  button.disabled=true;button.textContent='Closing…';
  notice.textContent='';
  const target={account,symbol:position.symbol,position:key};
  try {
   const {ticket}=await request('ticket',target);
   const {id}=await request('close',{...target,ticket});
   const end=Date.now()+15000;
   while(Date.now()<end) {
    const {result}=await request('status?id='+encodeURIComponent(id));
    if(['closing','already_closing'].includes(result)){inFlight.set(key,'accepted');return}
    if(result!=='queued')throw Error(errors[result]||'The close request failed.');
    await delay(500);
   }
   throw Error('The worker did not confirm the close request.');
  } catch(error) {
   inFlight.delete(key);
   notice.textContent=error?.message||'The close request failed.';
   controls();
  }
 }

 async function session() {
  try {
   const {enabled,signedIn}=await request('session');
   approved=signedIn;
   bar.hidden=!enabled;
   bar.replaceChildren();
   if(signedIn){
    const out=document.createElement('button');
    out.type='button';out.textContent='Sign Out';
    out.onclick=async()=>{
     try{await request('sign-out',{});await session()}
     catch{notice.textContent='Sign out failed.'}
    };
    bar.append(out);
   }else if(enabled){
    const link=document.createElement('a');
    link.href='/dart2/sign-in';link.textContent='Sign In';
    bar.append(link);
   }
  }catch{approved=false;bar.hidden=true}
  controls();
 }
 if(new URLSearchParams(location.search).get('sign-in')==='failed')
  notice.textContent='Google sign-in failed. Use the approved account and try again.';
 new MutationObserver(()=>{
  const open=new Set(Object.values(data.accounts).flatMap(book=>book.positions.map(p=>p.position_id)));
  for(const key of inFlight.keys())if(!open.has(key))inFlight.delete(key);
  controls();
 }).observe(panel,{childList:true});
 session();
 setInterval(session,30000);
})();
