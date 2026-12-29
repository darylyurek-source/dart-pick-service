(() => {
 const panel = document.querySelector('#positions');
 if (!panel) return;
 const bar = document.createElement('div');
 const notice = document.createElement('div');
 notice.setAttribute('role','status');
 bar.className = 'close-session';
 notice.className = 'close-notice';
 const style = document.createElement('style');
 style.textContent = `
  .close-session{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:.45em 1em .65em;color:#41536a;font-size:.83em}
  .close-session a,.close-session button{background:#173b65;color:white;border-radius:6px;padding:.38em .8em;text-decoration:none;font:inherit;font-weight:600;white-space:nowrap}
  .close-notice:not(:empty){padding:.25em 1em .65em;color:#a32230;font-size:.87em}
  #positions td,#positions th{padding-inline:clamp(8px,.85vw,16px)}
  #positions [data-close-control]{position:sticky;right:0;text-align:center;background:#fff;box-shadow:-1px 0 #cadff4}
  #positions th[data-close-control]{background:var(--pale)}
  #positions .close-now{background:#b42331;color:#fff;border:0;border-radius:6px;min-width:100px;padding:.46em .7em;font-size:.88em;font-weight:650;white-space:nowrap}
  #positions .close-now:not(:disabled):hover{background:#8e1927}
  #positions .close-now:focus-visible{outline:3px solid #0b6ecb;outline-offset:2px}
  #positions .close-now:disabled{background:#e8edf3;color:#526377;cursor:not-allowed}
 `;
 document.head.append(style);
 bar.textContent = 'Checking owner sign-in…';
 panel.before(bar,notice);
 const inFlight = new Map();
 const exits = new Set(['manual_close','hard_loss','trailing_exit','mandatory']);
 const errors = {
  expired:'The close request expired before the worker accepted it.',
  window_closed:'The trading window has closed.',
  position_unavailable:'That position is no longer available in this account.'
 };
 let approved = false, enabled = false;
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
  const holdings = book.positions.filter(p=>p.shares>0);
  const rows = [...table.querySelectorAll('tbody tr')];
  if (!holdings.length || rows.length !== holdings.length) return;
  const header = document.createElement('th');
  header.dataset.closeControl='';
  header.scope='col';
  header.textContent='Action';
  table.querySelector('thead tr').append(header);
  rows.forEach((row,index)=>{
   const position=holdings[index];
   if(row.cells[1]?.textContent!==position.symbol) return;
   const account = selected;
   const cell=document.createElement('td');
   cell.dataset.closeControl='';
   const button=document.createElement('button');
   const closing=inFlight.has(position.position_id)||exits.has(position.pending);
   button.type='button';
   button.className='close-now';
   button.disabled=!approved||!online||!position.position_id||closing||book.status!=='Trading';
   button.textContent=closing?'Closing…':'Close Now';
   button.setAttribute('aria-label',(closing?'Closing ':'Close Now: ')+position.symbol+' '+position.side);
   button.title=closing?'Exit already pending':!online?'Dashboard disconnected':!enabled?'Owner controls unavailable':!approved?'Sign in to close positions':!position.position_id?'Position ID unavailable':book.status!=='Trading'?'Trading window closed':position.side==='LONG'?'Sell remaining shares':'Cover remaining shares';
   button.onclick=()=>closePosition(account,position,button);
   cell.append(button);row.append(cell);
  });
 }

 async function closePosition(account, position, button) {
  const key=position.position_id;
  if (!approved||!online||button.disabled||inFlight.has(key)||account!==selected) return;
  if (!data.accounts[account]?.positions.some(p=>p.position_id===key&&p.symbol===position.symbol&&p.shares>0)) return;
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
   const state=await request('session');
   enabled=state.enabled===true;
   approved=enabled&&state.signedIn===true;
   bar.replaceChildren();
   const status=document.createElement('span');
   status.textContent=approved?'Owner signed in · Close Now exits the selected paper position.':enabled?'Sign in as owner to enable Close Now.':'Manual-close controls unavailable.';
   bar.append(status);
   if(approved){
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
  }catch{approved=false;enabled=false;bar.textContent='Owner sign-in unavailable. Close Now is disabled.'}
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
