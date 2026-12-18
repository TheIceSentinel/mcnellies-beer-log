import {menuKey,normalize,distinctBeerCount} from './lib/challenge.js';
import {flavorFamily,isNonAlcoholic} from './lib/extras.js';
import {origin} from './lib/filters.js';
import {ratingLabel} from './lib/ratings.js';
let state,derived,render,api,toast,scheduleSync,barNight,esc,fmtDate;
let page='',busy=false,preview=null,who='',draft={},selected='',returnPage='';
const pages={},actions={},hooks=[],links=[],homeLinks=[];
const data=()=>state.data, members=()=>data().drinkers, user=()=>data().user?.drinker||members()[0];
const db=()=>data().club||{}, menus=()=>db().menus||{}, months=()=>Object.keys(menus()).sort();
const key=m=>menuKey(m.brewery,m.name);
function id(m){
  let k=key(m);
  for(let i=0;i<5;i++){
    const a=data().aliases.find(x=>x.verdict==='same'&&menuKey(x.historyBrewery,x.historyName)===k);
    if(!a)break;
    k=a.menuKey;
  }
  return k;
}
const records=()=>db().records||{}, read=k=>records()[k]?.value||{};
const allRows=()=>members().flatMap(dr=>derived().history[dr].map(h=>({...h,dr})));
function catalog(){
  const map=new Map();
  for(const m of [...allRows(),...months().flatMap(t=>menus()[t]),...data().menu])map.set(id(m),m);
  return map;
}
const btn=(label,doIt,val='',cls='secondary')=>`<button class="${cls}" type="button" data-club="${doIt}" data-v="${esc(val)}">${esc(label)}</button>`;
const nav=(label,p)=>btn(label,'page',p);
const section=(label,body)=>`<section class="member stack-sm"><h3>${esc(label)}</h3>${body}</section>`;
const note=t=>`<p class="note">${esc(t)}</p>`;
const field=(key,label,v='',type='text',attrs='')=>`<label class="field"><span>${esc(label)}</span><input data-draft="${key}" type="${type}" value="${esc(draft[key]??v)}" ${attrs}></label>`;
const select=(k,label,options,v)=>`<label class="field"><span>${esc(label)}</span><select data-draft="${k}">${options.map(o=>`<option ${(draft[k]??v)===o?'selected':''}>${esc(o)}</option>`).join('')}</select></label>`;
const title=m=>[m.brewery,m.name].filter(Boolean).join(' · ');
const money=n=>Number.isFinite(n)?'$'+n.toFixed(2):'Unknown';
function price(s){const n=String(s??'').replace(/^\$/,'').trim();return /^\d+(\.\d{1,2})?$/.test(n)?Number(n):null;}
function open(p){page=p;draft={};if(p!=='manage')preview=null;render();window.scrollTo(0,0);}
function download(name,body,type='application/json'){
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([body],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}
async function write(payload){
  if(!navigator.onLine || !db().records)throw Error('Connect and sync before saving. Your draft is still here.');
  const result=await api.club(payload);
  if(payload.key){
    if(!result.rev)throw Error('Save unconfirmed. Sync to check.');
    records()[payload.key]={rev:result.rev,value:payload.value};
    try{localStorage.setItem('mbl.data',JSON.stringify(data()));}catch{toast('Saved online. Device cache unavailable.');}
  }
  return result;
}
async function save(k,value){
  await write({key:k,rev:records()[k]?.rev||0,value});
  draft={};toast('Saved to your workbook');render();
}
function parseMenu(text){
  const rows=[];let cell='',row=[],quoted=false;
  for(let i=0;i<=text.length;i++){
    const ch=text[i]??'\n';
    if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(!quoted&&[',','\n','\r'].includes(ch)){row.push(cell.trim());cell='';if(ch!==','){if(row.some(Boolean))rows.push(row);row=[];}}
    else cell+=ch;
  }
  if(quoted||rows.length<2)throw Error('Check CSV quoting and rows.');
  const heads=rows.shift().map(s=>s.toLowerCase());
  const cols={'beer name':'name',brewery:'brewery',section:'section','style code':'style','category / origin':'category','menu listing':'listing','abv (%)':'abv','volume (oz)':'volumeOz','origin code':'origin','price ($)':'price','new addition':'isNew',notes:'notes'};
  for(const h of ['beer name','brewery','section','style code'])if(!heads.includes(h))throw Error('Missing column '+h);
  const seen=new Set();
  return rows.map((r,i)=>{
    const m={};heads.forEach((h,j)=>{if(Object.hasOwn(cols,h))m[cols[h]]=r[j]||'';});
    if(r.length!==heads.length||!m.name||!m.section|| (m.price&&price(m.price)==null)||
       (m.abv&&!/^\d+(\.\d+)?%?$/.test(m.abv))||parseFloat(m.abv)>100||
       (m.volumeOz&&!(Number(m.volumeOz)>0)))throw Error('Review row '+(i+2)+' for missing fields or invalid numbers.');
    m.isNew=/^(true|yes)$/i.test(m.isNew);m.key=key(m);
    const sig=[m.key,m.section,m.volumeOz].join(':');
    if(seen.has(sig))throw Error('Duplicate listing on row '+(i+2)+' · '+title(m));seen.add(sig);
    return m;
  }).filter(m=>!isNonAlcoholic(m)&&!/^beer mixes$/i.test(m.section));
}
function changes(items,previous,older){
  const before=new Map(previous.map(m=>[key(m),m])),past=new Set(older.map(key)),next=new Set(items.map(key));
  const out={New:[],Returning:[],Removed:[],Price:[],Review:[]};
  for(const m of items){
    const prev=before.get(key(m));
    if(!prev){
      out[past.has(key(m))?'Returning':'New'].push(title(m));
      const similar=previous.find(x=>normalize(x.name)===normalize(m.name)|| (normalize(x.brewery)===normalize(m.brewery)&&normalize(x.name).split(' ').some(w=>w.length>4&&normalize(m.name).includes(w))));
      if(similar)out.Review.push(title(m)+' ↔ '+title(similar));
    }else if(price(prev.price)!==price(m.price))out.Price.push(title(m)+' · '+money(price(prev.price))+' → '+money(price(m.price)));
    if(!m.style||!m.brewery||!m.abv||!m.price)out.Review.push(title(m)+' · incomplete metadata');
  }
  out.Removed=previous.filter(m=>!next.has(key(m))).map(title);return out;
}
const report=groups=>Object.entries(groups).map(([label,list])=>`<details><summary>${esc(label)} · ${list.length}</summary>${list.map(note).join('')}</details>`).join('');
links.push(['Data health','health'],['Monthly menus','manage'],['Backups & exports','backups']);
pages.health=()=>{
  const rows=allRows(),dv=derived(),items=new Set(data().menu.map(id)),seen=new Set();
  const issues={'Missing dates':[],'Outside current menu':[],'Missing pour':[],'Missing ABV':[],'Possible same-day repeats':[]};
  for(const h of rows){
    const line=[h.dr,h.date,title(h)].join(' · '),sig=h.dr+h.date+id(h);
    if(!h.date)issues['Missing dates'].push(line);
    if(!items.has(id(h)))issues['Outside current menu'].push(line);
    if(!h.pour)issues['Missing pour'].push(line);
    if(!h.abv)issues['Missing ABV'].push(line);
    if(seen.has(sig))issues['Possible same-day repeats'].push(line);
    seen.add(sig);
  }
  return section('Data health',note(rows.length+' entries · '+catalog().size+' catalog identities · '+state.outbox.length+' queued')+
    note('Only confirmed name decisions join catalog identities. Older beers can be absent from this menu.')+report(issues))+
    `<button class="secondary" data-action="go" data-val="review">Review names (${dv.review.length})</button><button class="secondary" data-action="go" data-val="repeats">Check or split repeats</button>`;
};
pages.manage=()=>{
  const keys=months(),last=keys.at(-1),prev=keys.at(-2);
  return section('Menu archive',keys.reverse().map(t=>btn(t+' · '+menus()[t].length+' listings ↓','month',t)).join('')+
    (prev?report(changes(menus()[last],menus()[prev],Object.values(menus()).slice(0,-2).flat())):note('The first menu is the baseline for future comparisons.')))+
    (user()==='James'?section('Review next month',note('Export the Beer Menu sheet as CSV with the same headers. Review differences before publishing. Earlier menus stay available.')+
    field('month','New menu month','','month')+'<input aria-label="Monthly CSV" type="file" id="month-file" accept=".csv,text/csv">'+
    (preview?note(preview.items.length+' eligible listings · '+preview.name)+report(preview.groups)+btn('Approve and activate','activate','','primary')+btn('Cancel import','cancelImport'):'') ):'');
};
pages.backups=()=>section('Recovery points',note('A full copy is made on the first sync after changes each day and before menu activation. Only the workbook owner can open private Drive copies.')+
  (db().warning?note(db().warning):'')+btn('Create workbook backup','backup')+
  (db().backups||[]).map(([date,why,file])=>`<a target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(file)}/edit">${esc(String(date).slice(0,19))} · ${esc(why)}</a>`).join(''))+
  section('Export your data',btn('Complete app data · JSON','json')+btn('History · CSV','csv')+btn('Print history','print')+note('Recover from a copy in Sheets after backing up the current workbook. Keep device queues until sync completes.'));
actions.page=open;
actions.cancelImport=()=>{preview=null;render();};
actions.backup=async()=>{const res=await write({kind:'backup'});if(res.id){toast('Backup created');scheduleSync();}};
actions.activate=async()=>{
  if(!preview||!draft.month||draft.month<=months().at(-1)||!preview.items.length)throw Error('Choose a later month and a nonempty menu.');
  if(!confirm('Activate '+draft.month+' with '+preview.items.length+' listings for both members?'))return;
  await write({kind:'menu',month:draft.month,items:preview.items});preview=null;draft={};scheduleSync();toast('Menu published');
};
actions.month=t=>download('menu-'+t+'.json',JSON.stringify(menus()[t]));
actions.json=()=>download('centennial-'+barNight()+'.json',JSON.stringify({data:data(),outbox:state.outbox,failed:state.failed,extras:state.extras}));
actions.csv=()=>download('history.csv',['Member,Date,Brewery,Beer,Rating,Oz,ABV',...allRows().map(h=>[h.dr,h.date,h.brewery,h.name,h.rating,h.pour,h.abv].map(v=>'"'+String(v??'').replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(','))].join('\r\n'),'text/csv');
actions.print=()=>{open('print');window.print();};
pages.print=()=>allRows().sort((a,b)=>a.date.localeCompare(b.date)).map(h=>note([h.date,h.dr,title(h),ratingLabel(h.rating)].join(' · '))).join('');
export const club={
  close(){page='';draft={};preview=null;},
  connect(ctx){
    ({state,derived,render,api,toast,scheduleSync,barNight,esc,fmtDate}=ctx);
    document.addEventListener('input',e=>{const el=e.target;if(el.dataset.draft)draft[el.dataset.draft]=el.value;});
    document.addEventListener('change',async e=>{
      const el=e.target;
      if(el.id==='month-file'){
        preview=null;
        try{const f=el.files[0];if(!f||f.size>1500000)throw Error('Choose a CSV under 1.5 MB.');
          const items=parseMenu(await f.text());preview={items,name:f.name,groups:changes(items,data().menu,Object.values(menus()).flat())};
        }catch(err){toast(err.message);}render();
      }
      if(el.tagName==='SELECT'&&el.dataset.draft){draft[el.dataset.draft]=el.value;render();}
    });
    document.addEventListener('click',async e=>{
      const b=e.target.closest('[data-club]');if(!b||busy)return;
      busy=true;b.disabled=true;
      try{await actions[b.dataset.club](b.dataset.v);}
      catch(err){toast(err.message||'Save failed. Try again.');}
      finally{busy=false;b.disabled=false;}
    });
  },
  decorate(main,view,dv){
    if(page){
      main.innerHTML=`<div class="pad stack club">${btn('‹ Back','back','','linkish')}${pages[page]()}</div>`;return;
    }
    if(view==='more')main.querySelector('.pad').insertAdjacentHTML('afterbegin',`<div class="club shortcuts">${links.map(([l,p])=>nav(l,p)).join('')}</div>`);
    if(view==='home')main.querySelector('.members').insertAdjacentHTML('afterend',homeLinks.map(f=>f()).join(''));
    for(const hook of hooks)hook(main,view,dv);
  }
};
actions.back=()=>open('');
export {parseMenu,changes,price};
