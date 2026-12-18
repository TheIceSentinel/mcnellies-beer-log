import {world} from './lib/world.js';
import {menuKey,normalize,distinctBeerCount} from './lib/challenge.js';
import {flavorFamily,isNonAlcoholic} from './lib/extras.js';
import {origin} from './lib/filters.js';
import {ratingLabel} from './lib/ratings.js';
let openEdit,state,derived,render,api,toast,scheduleSync,barNight,esc,fmtDate;
let page='',busy=false,preview=null,who='',draft={},selected='',returnPage='';
const pages={},actions={},hooks=[],links=[],homeLinks=[];
const data=()=>state.data, members=()=>data().drinkers, user=()=>data().user?.drinker||members()[0];
const db=()=>data().club||{}, menus=()=>db().menus||{}, months=()=>Object.keys(menus()).sort();
const key=m=>menuKey(m.brewery,m.name);
let aliasSource,aliasMap;
function id(m){
  if(aliasSource!==data().aliases){
    aliasSource=data().aliases;
    aliasMap=new Map(aliasSource.filter(a=>a.verdict==='same').map(a=>[menuKey(a.historyBrewery,a.historyName),a]));
  }
  let k=key(m);
  for(let i=0;i<5;i++){
    const a=aliasMap.get(k);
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
    if(r.length!==heads.length||!m.name||!m.brewery||!m.section|| (m.price&&price(m.price)==null)||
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
  const rows=allRows(),dv=derived(),items=new Set(data().menu.map(id)),seen=new Set(),duplicates=new Map();
  const missing=rows.filter(h=>!h.date);
  for(const h of rows){
    if(!h.date)continue;
    const sig=h.dr+h.date+id(h);
    if(seen.has(sig))duplicates.set(sig,{h,count:(duplicates.get(sig)?.count||1)+1});
    seen.add(sig);
  }
  const details=[...duplicates.values()].map(({h,count})=>btn(h.dr+' · '+h.name+' × '+count+' · '+fmtDate(h.date),'receipt',h.date)).join('');
  const line=h=>[h.dr,h.date,title(h)].filter(Boolean).join(' · ');
  return section('Data health',note(rows.length+' entries · '+state.outbox.length+' waiting on this device')+
    (missing.length?missing.map(h=>btn('Fix date · '+line(h),'fixDate',h.dr+'|'+h.row)).join(''):note('All entries have dates.'))+
    (duplicates.size?`<h3>Same-day repeats</h3>${note('Open a visit to check servings. Only remove an entry if you know it was logged twice.')}${details}`:note('No same-day repeats.')))+
    `<button class="secondary" data-action="go" data-val="review">Review names (${dv.review.length})</button><button class="secondary" data-action="go" data-val="repeats">Check name matches</button>`+
    `<details><summary>Optional history details</summary>${note('These gaps do not block syncing. Older beers can be absent from the menu.')}${report({
      'Off menu':rows.filter(h=>!items.has(id(h))).map(line),
      'Missing pour':rows.filter(h=>!h.pour).map(line),
      'Missing ABV':rows.filter(h=>!h.abv).map(line)
    })}</details>`;
};
actions.fixDate=v=>{
  const [dr,row]=v.split('|'),h=allRows().find(x=>x.dr===dr&&x.row===Number(row)&&!x.date);
  if(!h)return toast('Refresh History to check this entry.');
  state.histRefs=[[{...h,drinker:dr}]];club.close();openEdit(0);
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
  (db().backups||[]).map(([date,why,file])=>`<a target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(file)}/edit">${esc(String(date).includes('T')?new Date(date).toLocaleString('en-US',{timeZone:'America/Chicago'}):date)} · ${esc(why)}</a>`).join(''))+
  section('Export your data',(db().backups?.length?`<a target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(db().backups[0][2])}/export?format=xlsx">Latest backup · Excel</a>`:'')+btn('Complete app data · JSON','json')+btn('History · CSV','csv')+btn('Print history','print')+note('Recover from a copy in Sheets after backing up the current workbook. Keep device queues until sync completes.'));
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
  identity:id,
  format:m=>JSON.stringify([m.section,m.volumeOz,m.price]),
  prepareLog(){
    if(page==='detail'&&returnPage==='picks')state.who=browseDraft.member||user();
  },
  recommend(){open('picks');draft.member=state.who||user();render();},
  close(){page='';draft={};preview=null;},
  connect(ctx){
    ({openEdit,state,derived,render,api,toast,scheduleSync,barNight,esc,fmtDate}=ctx);
    document.addEventListener('input',e=>{const el=e.target;if(el.dataset.draft)draft[el.dataset.draft]=el.value;});
    document.addEventListener('change',async e=>{
      const el=e.target;
      if(el.id==='month-file'){
        preview=null;
        try{const f=el.files[0];if(!f||f.size>1500000)throw Error('Choose a CSV under 1.5 MB.');
          const items=parseMenu(await f.text());preview={items,name:f.name,groups:changes(items,data().menu,Object.values(menus()).flat())};
        }catch(err){toast(err.message);}render();
      }
      if(el.tagName==='SELECT'&&el.dataset.draft){if(el.dataset.draft==='member'&&page==='taste')draft={};draft[el.dataset.draft]=el.value;render();}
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
    if(view==='more'){
      const group=(label,keys)=>`<section><h3 class="label">${label}</h3><div class="shortcuts">${keys.map(k=>nav(links.find(x=>x[1]===k)[0],k)).join('')}</div></section>`;
      main.querySelector('#more-links').innerHTML=group('Discover',['browse','picks','taste'])+group('Your progress',['visits','stats','compare','goals'])+group('Manage data',['health','manage','backups']);
    }
    if(view==='home')main.querySelector('.members').insertAdjacentHTML('afterend',homeLinks.map(f=>f()).join(''));
    for(const hook of hooks)hook(main,view,dv);
  }
};
actions.back=()=>open('');
export {parseMenu,changes,price};


/* 4B — Discovery. Catalog IDs follow confirmed aliases across menu editions. */
const listKinds=['Want to try','Favorites','Try again','Avoid'];
const onMenu=m=>data().menu.find(x=>id(x)===id(m));
const listKey=(p,m)=>'list:'+p+':'+id(m);
const hasList=(p,m,l)=>read(listKey(p,m))[l]===true;
const meta=m=>read('meta:'+id(m));
const urls=/^https:\/\/untappd\.com\/b\/(?:[a-z0-9_-]+\/)?[0-9]+\/?$/i;
const untappd=(m,url)=>urls.test(url)?url:'https://untappd.com/search?q='+encodeURIComponent([m.brewery,m.name].join(' '));
const historyFor=(m,dr)=>allRows().filter(h=>id(m)===id(h)&&(!dr||dr===h.dr)).sort((a,b)=>b.date.localeCompare(a.date));
const detailButton=(m,subtitle='')=>`<button type="button" class="entry" data-club="beer" data-v="${esc(id(m))}"><strong>${esc(m.name)} ↗</strong><small>${esc([m.brewery,flavorFamily(m),subtitle].filter(Boolean).join(' · '))}</small></button>`;
const toggle=(label,action,v,active)=>`<button class="chip ${active?'active':''}" aria-pressed="${!!active}" data-club="${action}" data-v="${esc(v)}">${esc(label)}</button>`;
const activeMonth=()=>months().at(-1);
function badge(m){
  const ts=months(),t=ts.at(-2);
  if(!t)return m.isNew?'New this month':'';
  const old=menus()[t].find(x=>id(x)===id(m));
  if(!old)return ts.slice(0,-2).some(x=>menus()[x].some(y=>id(y)===id(m)))?'Returning':'New';
  return price(m.price)!=null&&price(old.price)>price(m.price)?'Price drop':'';
}
function near(w,s){
  if(s.includes(w))return true;
  if(w.length<5||Math.abs(w.length-s.length)>1)return false;
  let a=0,b=0,miss=0;
  while(a<w.length&&b<s.length){
    if(w[a]===s[b]){a++;b++;continue;}
    if(++miss>1)return false;
    if(w.length>=s.length)a++;
    if(w.length<=s.length)b++;
  }
  return miss+w.length-a+s.length-b<=1;
}
function matches(m,q,person=user()){
  let query=String(q||'').toLowerCase();
  const limit=query.match(/\bunder\s*(\$?)\s*(\d+(?:\.\d+)?)\s*(%?)/);
  if(limit){
    const num=limit[3]?parseFloat(m.abv):price(m.price);
    if(num==null||!(num<Number(limit[2])))return false;
    query=query.replace(limit[0],' ');
  }
  const place=origin(m.origin);
  const text=normalize([m.name,m.brewery,m.listing,m.style,flavorFamily(m),m.section,place.country,place.state,m.notes,meta(m).tags,meta(m).style].join(' '));
  const tokens=text.split(' ');
  const tried=dr=>derived().tried[dr]?.has(m.key);
  if(query.includes('new this month')){if(!m.isNew&&badge(m)!=='New')return false;query=query.replace('new this month','');}
  if(query.includes('new to both')){if(members().some(tried))return false;query=query.replace('new to both','');}
  for(const dr of members()){
    for(const term of ['loved','liked',"hasn't tried",'not tried']){
      const phrase=dr.toLowerCase()+' '+term;
      if(query.includes(phrase)){
        if(term.endsWith('tried')?tried(dr):!historyFor(m,dr).some(h=>h.rating===(term==='liked'?'like':'love')))return false;
        query=query.replace(phrase,'');
      }
    }
  }
  if(query.includes('not tried')){if(tried(person))return false;query=query.replace('not tried','');}
  if(query.includes('favorites')){if(!hasList(person,m,'Favorites'))return false;query=query.replace('favorites','');}
  return normalize(query.replace('on tap','draught')).split(' ').filter(Boolean).every(w=>tokens.some(s=>near(w,s)));
}
let browseDraft={},browseScroll=0;
function browseRows(){
  const person=draft.reader||user(),all=catalog(),available=new Map(data().menu.map(m=>[id(m),m]));
  const list=draft.list||'Current menu',q=draft.query||'';
  const results=[...all].filter(([k,m])=>(list==='Entire catalog'||(list==='Current menu'?available.has(k):list==='Shared wishlist'?hasList('Both',m,'Want to try'):hasList(person,m,list)))&&matches(m,q,person));
  return note(results.length+' matching beers')+results.slice(0,draft.limit||50).map(([k,m])=>detailButton(m,available.has(k)?[m.price,badge(m)].filter(Boolean).join(' · '):'Off menu')).join('')+
    (results.length>(draft.limit||50)?btn('Show more','extend'):'');
}
links.unshift(['Beer catalog & lists','browse']);
pages.browse=()=>`<h2>Explore beers</h2>${field('query','Search the catalog','','search','placeholder="e.g. Belgian under $8"')}<div class="shortcuts">${select('reader','Member',members(),user())}${select('list','Collection',['Current menu','Entire catalog',...listKinds,'Shared wishlist'],'Current menu')}</div>
  <div class="chips">${btn('Save search','saveSearch','','chip')}${(read('filter:'+user()).queries||[]).map((x,i)=>btn(x.name,'loadSearch',i,'chip')).join('')}</div>
  <div id="catalog-rows">${browseRows()}</div>`;
document.addEventListener('input',e=>{
  if(e.target.dataset.draft==='query'){
    draft.query=e.target.value;draft.limit=50;document.querySelector('#catalog-rows').innerHTML=browseRows();
  }
});
actions.extend=()=>{draft.limit=(draft.limit||50)+50;render();};
actions.saveSearch=async()=>{
  const name=prompt('Name this search')?.trim().slice(0,45);if(!name)return;
  const k='filter:'+user(),queries=(read(k).queries||[]).filter(x=>x.name!==name);
  const values={...draft};queries.unshift({name,values});await save(k,{queries:queries.slice(0,8)});draft=values;render();
};
actions.loadSearch=i=>{draft={...read('filter:'+user()).queries[i].values};render();};
actions.beer=k=>{returnPage=page;browseDraft={...draft};browseScroll=scrollY;selected=k;who=user();open('detail');};
actions.back=()=>{
  if(page==='detail'){page=returnPage;draft=browseDraft;render();window.scrollTo(0,browseScroll);}
  else open('');
};
const extensions=[];
pages.detail=()=>{
  const m=catalog().get(selected);if(!m)return note('This identity changed. Reopen the beer catalog.');
  const current=onMenu(m),info=meta(m),place=origin(m.origin);
  const editions=months().flatMap(t=>menus()[t].filter(x=>id(x)===selected).map(x=>[t,x]));
  const format=x=>[x.section,x.volumeOz?x.volumeOz+' oz':'',x.abv?String(x.abv).replace('%','')+'% ABV':'',x.price].filter(Boolean).join(' · ');
  return `<span class="label">${esc(m.brewery)}</span><h2>${esc(m.name)}</h2>
  ${note([flavorFamily(m),place.state,place.country,info.style].filter(Boolean).join(' · '))}
  ${current?section(activeMonth()||'Current menu',data().menu.filter(x=>id(x)===selected).map(x=>note(format(x))+note(x.notes||x.listing||'')+
    (info.unavailable?note('Marked unavailable'):`<button class="primary" data-action="quicklog" data-format="${esc(club.format(x))}" data-key="${esc(x.key)}">Log · ${esc(x.section)} ${esc(x.price)}</button>`)).join('')):note('Not on the current menu.')}
  <a href="${esc(untappd(m,info.url))}" target="_blank" rel="noopener noreferrer">${urls.test(info.url)?'View beer on Untappd':'Search Untappd for this beer'} ↗</a>
  ${section('Collections',`<div class="chips">${members().map(p=>toggle(p,'reader',p,who===p)).join('')}</div>
    <div class="chips">${listKinds.map(l=>toggle(l,'list',l,hasList(who,m,l))).join('')}${toggle('Shared wishlist','list','Both',hasList('Both',m,'Want to try'))}</div>`)}
  ${section('Your history',members().map(p=>note(p+' · '+(historyFor(m,p).map(h=>h.date+' · '+ratingLabel(h.rating)).join(' / ')||'Not yet recorded'))).join(''))}
  ${extensions.map(f=>f(m)).join('')}
  <details><summary>Menu history · ${editions.length}</summary>${editions.map(([t,x])=>note(t+' · '+format(x))).join('')}</details>
  <details><summary>Shared beer details</summary><div class="stack-sm">${note('Member-supplied details. Confirm the beer on Untappd before saving a link.')}
  ${field('style','Specific style',info.style)}${field('tags','Flavor tags, comma separated',info.tags)}${field('url','Untappd beer URL',info.url,'url')}
  ${select('stock','Availability',['Available','Unavailable'],info.unavailable?'Unavailable':'Available')}${btn('Save details','meta')}</div></details>`;
};
actions.reader=p=>{who=p;draft={};render();};
actions.list=async l=>{
  const m=catalog().get(selected),p=l==='Both'?'Both':who,kind=l==='Both'?'Want to try':l,k=listKey(p,m);
  await save(k,{...read(k),[kind]:!hasList(p,m,kind)});
};
actions.meta=async()=>{
  const k='meta:'+selected,v=read(k),url=(draft.url??v.url??'').trim();
  if(url&&!urls.test(url))throw Error('Use a complete https://untappd.com/b/…/123 URL.');
  await save(k,{url,style:draft.style??v.style,tags:draft.tags??v.tags,unavailable:(draft.stock??(v.unavailable?'Unavailable':'Available'))==='Unavailable'});
};
hooks.push((main,view)=>{
  if(view==='nottried') main.querySelector('.title-row').insertAdjacentHTML('afterend',nav('Search, favorites & wishlists','browse'));
});
homeLinks.push(()=>`<div class="club shortcuts">${nav('Browse & save','browse')}${nav('Menu updates','manage')}</div>`);
export {near,untappd};


/* 4C — personal tasting notes and explanations. */
const flavors=['Crisp','Citrus','Fruity','Malty','Roasted','Chocolate','Coffee','Sour','Sweet','Hoppy','Spiced','Floral','Smoky','Bitter','Funky','Smooth','Watery'];
const values={love:2,like:1,neutral:0,dislike:-1,hate:-2};
const tags=s=>[...new Set(String(s||'').split(',').map(t=>normalize(t)).filter(Boolean))];
const tasteKey=(dr,m)=>'taste:'+dr+':'+id(m);
function flavorTags(m){
  const words=normalize([m.name,m.listing,m.notes,meta(m).tags].join(' ')).split(' ');
  return [...new Set([...tags(meta(m).tags),...flavors.map(normalize).filter(f=>words.includes(f))])];
}
function summarize(rows,dr,lookup){
  const stats={styles:new Map(),brewers:new Map(),flavors:new Map(),rated:0,seen:new Set()};
  function add(map,k,n){
    if(!k)return;
    const v=map.get(k)||{sum:0,count:0};v.sum+=n;v.count++;map.set(k,v);
  }
  for(const h of rows){
    const k=id(h);stats.seen.add(k);
    if(!Object.hasOwn(values,h.rating))continue;
    stats.rated++;
    const m=lookup.get(k)||h,score=values[h.rating];
    add(stats.styles,flavorFamily(m),score);add(stats.brewers,normalize(h.brewery),score);
    const personal=read(tasteKey(dr,h)).tags||[];
    for(const t of new Set([...flavorTags(m),...personal.map(normalize)]))add(stats.flavors,t,score);
  }
  return stats;
}
const modes=['Best match','Safe bet','Something different','Surprise me','Best value','Lower ABV'];
function picks(person,mode,lookup=catalog()){
  const people=person==='Both'?members():[person],dv=derived();
  const profiles=people.map(dr=>({dr,pref:read('pref:'+dr),stats:summarize(dv.history[dr],dr,lookup)}));
  const score=(map,k)=>{const a=map.get(k);return a?a.sum/(a.count+2):0;};
  const result=[];
  for(const m of data().menu){
    const cost=price(m.price),style=flavorFamily(m),brew=normalize(m.brewery),ft=flavorTags(m);
    if(meta(m).unavailable||isNonAlcoholic(m)||(mode==='Lower ABV'&&!(parseFloat(m.abv)<=4.5))||(mode==='Best value'&&cost==null))continue;
    const ranks=[],why=[];let skip=false;
    for(const {dr,pref,stats} of profiles){
      const text=normalize([m.name,m.brewery,m.listing,style,m.notes,ft.join(' ')].join(' '));
      if(hasList(dr,m,'Avoid')||tags(pref.exclude).some(x=>text.includes(x))||
        (pref.max&& (cost==null||cost>Number(pref.max)))||
        (pref.cider==='Hide'&&/cider|seltzer/i.test(style+' '+m.section))||
        (pref.repeat!=='Include'&&(stats.seen.has(id(m))||dv.tried[dr].has(m.key)))){skip=true;break;}
      const s=score(stats.styles,style),b=score(stats.brewers,brew);
      const f=ft.length?ft.reduce((sum,t)=>sum+score(stats.flavors,t),0)/ft.length:0;
      const wish=hasList(dr,m,'Want to try')||hasList('Both',m,'Want to try');
      const favorite=tags(pref.prefer).find(x=>text.includes(x));
      const count=stats.styles.get(style)?.count||0;
      if(mode==='Safe bet'&&s<=0&&b<=0&&!favorite&&!wish){skip=true;break;}
      if(mode==='Something different'&&count>2){skip=true;break;}
      const reasons=[];
      if(favorite)reasons.push('matches '+favorite);
      if(wish)reasons.push('on wishlist');
      if(s>0)reasons.push(style+' · '+count+' rated');
      if(b>0)reasons.push('liked this brewery');
      if(f>0)reasons.push('flavor overlap');
      if(s<0)reasons.push('mixed or negative style ratings');
      why.push(dr+' — '+(reasons.join(', ')||'limited evidence'));
      ranks.push(.30*s+.25*f+.15*b+.15*(favorite?1:0)+.10*(wish?1:0)+.05*(m.isNew?1:0));
    }
    if(skip)continue;
    const low=Math.min(...ranks),avg=ranks.reduce((a,b)=>a+b,0)/ranks.length;
    result.push({m,why,score:mode==='Surprise me'?Math.random():low*.65+avg*.35-(mode==='Best value'?cost*.08:0)});
  }
  const sorted=result.sort((a,b)=>b.score-a.score), seen=new Set();
  return sorted.filter(({m})=>{const k=id(m);if(seen.has(k))return false;seen.add(k);return true;});
}
const meter=(label,count,total)=>`<div><div class="title-row"><span>${esc(label)}</span><b>${esc(count)}</b></div><div class="meter"><i style="width:${Math.max(0,Math.min(100,100*count/Math.max(1,total)))}%"></i></div></div>`;
const textarea=(key,label,value)=>`<label class="field"><span>${esc(label)}</span><textarea rows="3" maxlength="1500" data-draft="${key}">${esc(draft[key]??value??'')}</textarea></label>`;
links.unshift(['Taste profiles','taste'],['Recommendations','picks']);
extensions.push(m=>{
  const v=read(tasteKey(who,m)),chosen=draft.descriptors||v.tags||[];
  return section(who+' · Tasting notes',note('Saved per member and beer. Change the rating for an individual visit in History.')+
    `<div class="chips">${flavors.map(t=>toggle(t,'tag',t,chosen.includes(t))).join('')}</div>`+
    select('again','Order again?',['Unsure','Yes','Maybe','No'],v.again||'Unsure')+
    textarea('notes','Notes',v.notes)+btn('Save tasting notes','tasteSave'));
});
actions.tag=t=>{
  const chosen=new Set(draft.descriptors||read('taste:'+who+':'+selected).tags||[]);
  chosen.has(t)?chosen.delete(t):chosen.add(t);
  draft.descriptors=[...chosen];render();
};
actions.tasteSave=async()=>{
  const k='taste:'+who+':'+selected,v=read(k);
  await save(k,{tags:draft.descriptors??v.tags??[],notes:draft.notes??v.notes??'',again:draft.again??v.again??'Unsure'});
};
pages.taste=()=>{
  const dr=draft.member||user(),v=read('pref:'+dr),lookup=catalog(),history=derived().history[dr],s=summarize(history,dr,lookup);
  const rank=(map)=>[...map].sort((a,b)=>b[1].sum/(b[1].count+2)-a[1].sum/(a[1].count+2)).slice(0,8)
    .map(([label,a])=>note(label+' · '+a.count+' rated · '+(a.sum>0?'Positive':a.sum<0?'Negative':'Mixed or neutral'))).join('')||note('Rate matching beers to see results.');
  return `<h2>Taste profiles</h2>${select('member','Member',members(),dr)}
    ${section('Rating coverage',meter('Rated out of '+history.length,s.rated,history.length)+note('Ranked by ratings with smaller samples weighted less.')+rank(s.styles))}
    ${section('Breweries',rank(s.brewers))}${section('Flavors',rank(s.flavors)+note('Based on tasting tags and words in beer listings. These are clues, not verified ingredients.'))}
    ${section('Recommendation settings',field('prefer','Prefer · comma separated',v.prefer)+field('exclude','Avoid styles, flavors or breweries',v.exclude)+field('max','Price ceiling ($)',v.max,'number','min="0" step=".01"')+select('cider','Ciders & seltzers',['Show','Hide'],v.cider||'Show')+select('repeat','Previously tried',['Hide','Include'],v.repeat||'Hide')+btn('Save preferences','prefSave')+note('Requires a connection. Check allergens with staff.'))}`;
};
actions.prefSave=async()=>{
  const dr=draft.member||user(),v=read('pref:'+dr);
  if(draft.max&&!(Number(draft.max)>=0))throw Error('Check your price limit.');
  const next={...v};for(const f of ['prefer','exclude','max','cider','repeat'])if(f in draft)next[f]=draft[f];
  await save('pref:'+dr,next);draft.member=dr;render();
};
pages.picks=()=>{
  const person=draft.member||user(),mode=draft.mode||modes[0];
  const results=picks(person,mode);
  return `<h2>Find a match</h2><div class="shortcuts">${select('member','For',[...members(),'Both'],person)}${select('mode','Approach',modes,mode)}</div>
  ${note('Shared picks favor the lower preference score. Avoid lists and price caps apply to every mode. Lower ABV includes known strengths up to 4.5%.')}
  ${nav('Adjust preferences','taste')}
  ${mode==='Surprise me'?btn('Shuffle','shuffle'):''}
  ${results.length?results.slice(0,6).map(({m,why})=>section(m.brewery,detailButton(m,[m.price,m.abv?parseFloat(m.abv)+'%':''].filter(Boolean).join(' · '))+why.map(note).join(''))).join(''):note('No eligible matches. Change the approach or review preferences.')}`;
};
actions.shuffle=()=>render();
homeLinks.push(()=>nav('Find a match for James, Rachel or both','picks'));
export {picks,summarize};


/* 4D — visit receipts, comparisons, milestones and filtered analytics. */
const visitKey=day=>'visit:day:'+day;
const dollars=(n)=>Math.round((n+Number.EPSILON)*100)/100;
function bill(prices,tax=0,tip=0,discount=0,shared=0){
  const known=prices.filter(Number.isFinite);
  const subtotal=dollars(Math.max(0,known.reduce((a,b)=>a+b,0)+shared-discount));
  const taxes=dollars(subtotal*tax/100),gratuity=dollars(subtotal*tip/100);
  return {subtotal,taxes,gratuity,total:dollars(subtotal+taxes+gratuity),missing:prices.length-known.length};
}
function pricedRows(){
  const costs=new Map(),seen=new Map();
  for(const [k,record] of Object.entries(records())){
    if(!k.startsWith('visit:cost:'))continue;
    const v=record.value;
    for(const dr of v.who==='Both'?members():[v.who]){
      const sig=JSON.stringify([dr,v.date,key(v)]);
      if(!costs.has(sig))costs.set(sig,[]);
      costs.get(sig).push(v);
    }
  }
  const rows=allRows(),counts=new Map();
  const signature=h=>JSON.stringify([h.dr,h.date,key(h)]);
  for(const h of rows)counts.set(signature(h),(counts.get(signature(h))||0)+1);
  return rows.map(h=>{
    const sig=signature(h),i=seen.get(sig)||0;seen.set(sig,i+1);
    const prices=costs.get(sig)||[],manual=read(visitKey(h.date)).prices?.[sig+'#'+i];
    const captured=prices.length===counts.get(sig)?prices[i]?.amount:null;
    return {...h,sig:sig+'#'+i,amount:manual!==undefined?price(manual):price(captured)};
  });
}
club.capture=async entry=>{
  if(!Number.isFinite(entry.amount))return;
  if(!db().records) {
    if(data().version<5)return;
    throw Object.assign(Error('Price pending. Sync again.'),{retryable:true});
  }
  const k='visit:cost:'+entry.id;
  if(records()[k])return;
  try{
    await write({key:k,rev:0,value:{amount:entry.amount,date:entry.date,who:entry.who,brewery:entry.brewery,name:entry.name}});
  }catch(e){
    if(e.code==='conflict')return;
    throw Object.assign(Error('Beer saved. Price pending. Retry sync.'),{retryable:true});
  }
};
club.price=price;
let visitDay='';
const numInput=(k,label,v)=>field(k,label,v??'','number','min="0" step="0.01"');
function visitView(){
  const rows=pricedRows().filter(h=>h.date===visitDay),v=read(visitKey(visitDay));
  const amounts=rows.map((h,i)=>price(draft['amount'+i]??h.amount));
  const get=f=>Number(draft[f]??v[f]??0);
  const b=bill(amounts,get('tax'),get('tip'),get('discount'),get('shared'));
  return `<h2>${esc(fmtDate(visitDay,true))}</h2>
  ${note(v.finished?'Visit reviewed · You can still make corrections.':'Enter what you actually paid, including specials. Leave unknown amounts blank.')}
  ${members().map(dr=>{
    const subset=rows.map((h,i)=>({...h,i})).filter(h=>h.dr===dr);
    const sums=bill(subset.map(h=>amounts[h.i]));
    return section(dr+' · '+(subset.length===sums.missing?'No prices':money(sums.subtotal)),subset.map(h=>
      numInput('amount'+h.i,h.name+' · '+ratingLabel(h.rating)+(h.pending?' · queued':''),h.amount)+
      (h.pending?'':btn('Edit rating or entry','visitEdit',h.i,'linkish'))).join('')+
      note(subset.length+' entries · '+subset.filter(h=>!h.rating).length+' unrated · '+sums.missing+' missing prices'));
  }).join('')}
  ${section('Shared bill',`<div class="shortcuts">${numInput('tax','Tax %',v.tax)}${numInput('tip','Tip %',v.tip)}${numInput('discount','Discount ($)',v.discount)}${numInput('shared','Shared extras ($)',v.shared)}</div>
  ${note('Tax and tip use the discounted subtotal. Enter percentages explicitly.')}
  ${btn('Recalculate','recalc')}
  <div id="receipt">${note('Subtotal '+money(b.subtotal)+' · Tax '+money(b.taxes)+' · Tip '+money(b.gratuity))}
  <h3>${b.missing?'Partial estimate':'Estimate'} · ${money(b.total)}</h3>${b.missing?note(b.missing+' unpriced selections excluded.'):''}</div>`)}
  ${textarea('visitNote','Visit notes',v.notes)}
  ${btn('Save changes','saveVisit','save')}${btn('Finish visit','saveVisit','finish','primary')}
  <button class="secondary" data-action="go" data-val="history">Edit beers & ratings in History</button>`;
}
pages.receipt=visitView;
actions.receipt=day=>{visitDay=day;open('receipt');};
actions.visitEdit=i=>{
  const h=pricedRows().filter(r=>r.date===visitDay)[i];
  if(!h||h.pending)return;
  if(Object.keys(draft).length&&!confirm('Leave unsaved bill changes to edit this beer?'))return;
  state.histRefs=[[{...h,drinker:h.dr}]];
  club.close();openEdit(0);
};
actions.recalc=()=>render();
actions.saveVisit=async mode=>{
  const rows=pricedRows().filter(h=>h.date===visitDay),k=visitKey(visitDay),v=read(k),prices={};
  if(rows.some(h=>h.pending))throw Error('Sync pending beers before saving this visit.');
  const next={notes:draft.visitNote??v.notes??'',finished:mode==='finish'||!!v.finished,prices};
  for(const f of ['tax','tip','discount','shared']){
    next[f]=Number(draft[f]??v[f]??0);
    if(!(next[f]>=0&&next[f]<=100000))throw Error('Check amounts and rates.');
  }
  rows.forEach((h,i)=>{
    const raw=draft['amount'+i]??h.amount??'';
    if(raw!==''&&price(raw)==null)throw Error('Use positive prices with at most two decimals.');
    prices[h.sig]=raw;
  });
  await save(k,next);
};
hooks.push((main,view)=>{
  if(view==='tonight'){
    const day=state.day||barNight();
    const rows=pricedRows().filter(h=>h.date===day);
    if(rows.length){
      const b=bill(rows.map(h=>h.amount));
      main.querySelector('.night-details').insertAdjacentHTML('beforebegin',btn('Review visit & bill · '+(b.missing===rows.length?'Add prices':money(b.subtotal)+(b.missing?' known':'')),'receipt',day));
    }
  }
  if(view==='history')main.querySelector('.pad')?.insertAdjacentHTML('afterbegin',`<button class="secondary" data-action="open-day">Tonight · Current visit ›</button><div class="shortcuts">${nav('Visits & spending','visits')}${nav('Statistics','stats')}</div>`);
});
links.unshift(['Visits & spending','visits'],['Statistics','stats'],['James vs. Rachel','compare'],['Milestones','goals']);
pages.visits=()=>{
  const rows=pricedRows(),dates=[...new Set(rows.map(h=>h.date).filter(Boolean))].sort().reverse();
  return '<h2>Visits & spending</h2>'+note('One visit per bar date. Prices are captured on new logs or entered by hand.')+
    dates.map(day=>{
      const items=rows.filter(h=>h.date===day),v=read(visitKey(day)),b=bill(items.map(h=>h.amount),v.tax,v.tip,v.discount,v.shared);
      return `<button class="entry" data-club="receipt" data-v="${esc(day)}"><strong>${esc(fmtDate(day))} ${v.finished?'✓':''}</strong><small>${items.length} entries · ${b.missing===items.length?'Prices unknown':(b.missing?'Partial ':'')+money(b.total)} ${esc(v.notes?.slice(0,90))}</small></button>`;
    }).join('');
};
const group=(rows,fn)=>{
  const groups=new Map();
  for(const h of rows){const k=fn(h)||'Unknown';if(!groups.has(k))groups.set(k,[]);groups.get(k).push(h);}
  return [...groups];
};
function bars(label,rows,fn){
  const counts=group(rows,fn).sort((a,b)=>b[1].length-a[1].length);
  return section(label,counts.slice(0,10).map(([name,list])=>meter(name,list.length,counts[0][1].length)).join('')||
    note('No records for this range.'));
}
function uniqueRows(rows){
  const seen=new Set();
  return [...rows].sort((a,b)=>a.date.localeCompare(b.date)||(a.row||0)-(b.row||0)).filter(h=>{
    const k=id(h);if(seen.has(k))return false;seen.add(k);return true;
  });
}
pages.stats=()=>{
  const lookup=catalog(),rows=pricedRows(),dr=draft.member||user(),range=draft.range||'All time';
  const now=new Date(),year=String(now.getFullYear()),last=new Date(now);last.setFullYear(now.getFullYear()-1);
  const from=range==='Custom'?draft.from:range==='This year'?year+'-01-01':range==='Last 12 months'?barNight(last):'';
  const to=range==='Custom'?draft.to:'';
  const style=h=>flavorFamily(lookup.get(id(h))||h)||'Unknown';
  const country=h=>origin(lookup.get(id(h))?.origin).country;
  const match=rows.filter(h=>(!draft.country||draft.country==='All origins'||country(h)===draft.country)&&(dr==='Both'||h.dr===dr)&&(!from||h.date>=from)&&(!to||h.date<=to)&&
    (!draft.style||draft.style==='All styles'||style(h)===draft.style)&&normalize(h.brewery).includes(normalize(draft.brewery||'')));
  const sets=uniqueRows(match),dated=uniqueRows(match.filter(h=>h.date)),byMonth=group(match.filter(h=>h.date),h=>h.date.slice(0,7)).sort((a,b)=>b[0].localeCompare(a[0]));
  const expenses=bill(match.map(h=>h.amount));
  return `<h2>Statistics</h2><div class="shortcuts">${select('member','Member',[...members(),'Both'],dr)}${select('range','Period',['All time','This year','Last 12 months','Custom'],range)}
  ${range==='Custom'?field('from','From','','date')+field('to','Through','','date'):''}
  ${select('style','Style',['All styles',...new Set(rows.map(style))],'All styles')}${select('country','Origin',['All origins',...new Set(rows.map(country).filter(Boolean).sort())],'All origins')}${field('brewery','Brewery contains')}</div>${btn('Apply filters','recalc')}
  ${section('In this selection',note(match.length+' entries · '+sets.length+' distinct beers · '+new Set(match.map(h=>h.date).filter(Boolean)).size+' visits · '+match.filter(h=>!h.date).length+' undated')+
    note(new Set(match.map(h=>normalize(h.brewery))).size+' breweries · '+new Set(match.map(country).filter(Boolean)).size+' known countries')+
    meter('Rated',match.filter(h=>h.rating).length,match.length)+note((expenses.missing===match.length?'No known prices':money(expenses.subtotal)+' in known beer prices')+' · '+expenses.missing+' unpriced. Excludes tax, tips and shared extras.'))}
  ${bars('Styles',match,style)}${bars('Ratings',match,h=>ratingLabel(h.rating))}${bars('Most visited breweries',match,h=>h.brewery)}
  ${originMap(match,country)}${bars('Countries',match,country)}${bars('US states',match.filter(h=>origin(lookup.get(id(h))?.origin).state),h=>origin(lookup.get(id(h))?.origin).state)}
  ${bars('Repeat selections',match.filter(h=>!sets.includes(h)),title)}
  ${section('Progress & monthly spending',byMonth.map(([t,list])=>{
    const b=bill(list.map(h=>h.amount)),fav=group(list.filter(h=>['love','like'].includes(h.rating)),style).sort((a,b)=>b[1].length-a[1].length)[0];
    return meter(t+' · '+(b.missing===list.length?'No prices':money(b.subtotal)+(b.missing?' partial':''))+(fav?' · '+fav[0]:''),dated.filter(h=>h.date.slice(0,7)<=t).length,dated.length);
  }).join('')+note('Bars count cumulative distinct beers within the filters. Monthly styles use positive ratings and available catalog matches.'))}`;
};
function compare(rows){
  const [a,b]=members(),map=dr=>new Map(rows.filter(h=>h.dr===dr).sort((x,y)=>x.date.localeCompare(y.date)).map(h=>[id(h),h]));
  const x=map(a),y=map(b),common=[...x.keys()].filter(k=>y.has(k)),rated=common.filter(k=>x.get(k).rating&&y.get(k).rating);
  const delta=k=>Math.abs(values[x.get(k).rating]-values[y.get(k).rating]);
  return {common,rated,score:rated.length?Math.round(100*(1-rated.reduce((sum,k)=>sum+delta(k),0)/(4*rated.length))):null,
    groups:{'Both loved':rated.filter(k=>x.get(k).rating==='love'&&y.get(k).rating==='love'),
      'Strong disagreements':rated.filter(k=>delta(k)>=2),
      'James loved · new to Rachel':[...x.keys()].filter(k=>!y.has(k)&&x.get(k).rating==='love'),
      'Rachel loved · new to James':[...y.keys()].filter(k=>!x.has(k)&&y.get(k).rating==='love'),
      'Both tried':common}};
}
pages.compare=()=>{
  const rows=allRows(),map=catalog(),v=compare(rows);
  return `<h2>James & Rachel</h2><div class="members">${members().map(dr=>{
    const h=rows.filter(x=>x.dr===dr);
    return section(dr,note(uniqueRows(h).length+' unique · '+h.length+' entries')+note(new Set(h.map(x=>normalize(x.brewery))).size+' breweries')+
      note(h.filter(x=>x.rating).length+' ratings'));
  }).join('')}</div>
  ${section('Taste agreement',note((v.score==null?'No paired ratings yet':v.score+'% across '+v.rated.length+' paired ratings')+' · '+v.common.length+' shared beers')+note('Uses the latest entry per person and beer. Each step between ratings subtracts 25 percentage points from that pair.'))}
  ${Object.entries(v.groups).map(([label,keys])=>`<details><summary>${esc(label)} · ${keys.length}</summary>${keys.map(k=>detailButton(map.get(k),onMenu(map.get(k))?'Available':'Off menu')).join('')}</details>`).join('')}`;
};
pages.goals=()=>'<h2>Milestones</h2>'+note('Calculated from distinct beers and confirmed aliases. Record the pub’s official count separately.')+
  members().map(dr=>{
    const unique=uniqueRows(derived().history[dr].filter(h=>!h.pending)),g=read('goal:'+dr),n=unique.length;
    const dated=uniqueRows(derived().history[dr].filter(h=>!h.pending&&h.date));
    return section(dr+' · '+n,note((n-dated.length)+' undated beer'+(n-dated.length===1?'':'s')+' excluded from milestone dates.')+field('count'+dr,'Official count',g.count,'number','min="0" step="1"')+
      note(g.count!==''&&g.count!=null?'Official minus calculated · '+(g.count-n):'No official count recorded')+
      [1,100,200,300].map((t,i)=>{
        const h=dated[t-1],name=['First recorded beer','Club T-shirt','$100 gift card & plaque','Club mug'][i];
        return `<article class="plaque">${meter(t+' · '+name,Math.min(t,n),t)}${h?detailButton(h,h.date):note(t<=n?'Reached · date uncertain':(t-n)+' remaining')}
        ${t>1?select('reward'+dr+t,'Reward',['Unclaimed','Claimed'],g[t]||'Unclaimed'):''}</article>`;
      }).join('')+
      note(new Set(unique.map(h=>normalize(h.brewery))).size+' breweries explored · '+unique.filter(h=>read(tasteKey(dr,h)).notes).length+' beers with notes')+
      btn('Save '+dr+'’s official record','goals',dr));
  }).join('');
actions.goals=async dr=>{
  const k='goal:'+dr,v=read(k),count=draft['count'+dr]??v.count??'';
  if(count!==''&&(!Number.isInteger(+count)||+count<0))throw Error('Enter a whole count.');
  const next={count};for(const t of [100,200,300])next[t]=draft['reward'+dr+t]??v[t]??'Unclaimed';
  await save(k,next);
};
export {bill,compare,uniqueRows};

function originMap(rows,country){
  const totals=new Map(group(rows,h=>{
    const c=country(h);return c==='England'||c==='Scotland'?'United Kingdom':c;
  }).map(([name,list])=>[name,list.length]));
  const paths=Object.entries(world).map(([name,path])=>{
    const n=totals.get(name)||0;
    return `<path d="${path}" stroke="#12281a" stroke-width=".9" fill="${n>10?'#f4cd83':n?'#b99054':'#405a49'}"><title>${esc(name)} · ${n}</title></path>`;
  }).join('');
  return section('Origins',`<svg viewBox="0 0 1080 500" role="img" aria-label="Origins of catalog matches highlighted in gold" style="width:100%;height:auto">${paths}</svg>`+
    note('Gold marks origins represented in this selection. England and Scotland share the UK outline. Use Origin to filter. Map data from Natural Earth, public domain.'));
}

// The home panel is a shortcut. No list or rating changes are made here.
homeLinks.push(()=>{
  const match=picks(user(),'Best match')[0];
  if(!match)return '';
  return `<section class="club member"><span class="label">Suggested for ${esc(user())}</span>${detailButton(match.m,match.m.price)}${note(match.why[0])}</section>`;
});
