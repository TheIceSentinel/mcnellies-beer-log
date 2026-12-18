const {chromium}=require('playwright-core'), fs=require('fs'), assert=require('node:assert/strict');
(async()=>{
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
let errors=[],calls=[],reject=false;
const h={name:'Sample',brewery:'Test',date:'2026-12-10',row:2,rating:'love',pour:'',abv:''};
const data={ok:true,version:4,drinkers:['James','Rachel'],history:{James:[h],Rachel:[]},aliases:[],user:{drinker:'James'},menu:['LR','BA','DR','MT','AB','TF','FB'].map((style,i)=>({style,key:'k'+i,brewery:'Test',name:i?'Ale '+i:'Sample',category:'Oklahoma',section:'Draught',abv:'5%',price:'$5',isNew:true}))};
const p=await browser.newPage({viewport:{width:375,height:812},serviceWorkers:'block'});
p.setDefaultTimeout(10000);
p.on('pageerror',e=>{console.log(e.stack);errors.push(e)});
await p.route('**/*',async route=>{
 const u=new URL(route.request().url());
 if(u.hostname==='script.google.com'){
 const b=route.request().postDataJSON(); calls.push(b);
 if(b.action==='edit')for(const c of b.changes)Object.assign(data.history[c.drinker].find(x=>x.row===c.row),c.set);
 if(reject && b.action==='log')return route.fulfill({json:{ok:false,error:'bad_request',message:'Check name'}});return route.fulfill({json:b.action==='bootstrap'?data:{ok:true,results:b.entries?.map(x=>({id:x.id,status:'saved'}))}})}
 if(u.hostname!=='localhost')return route.abort();
 const path='.'+u.pathname;
 if(path==='./js/auth.js')return route.fulfill({contentType:'text/javascript',body:'export const tokenFresh=()=>true,getIdToken=()=>"fake",currentUser=()=>null,onAuthChange=()=>{},renderSignInButton=async()=>{},promptSilently=()=>{},signOut=()=>{};'});
 return fs.existsSync(path)?route.fulfill({path}):route.abort();
});
await p.addInitScript(()=>{if(!localStorage.getItem('seed')){localStorage.setItem('seed','1');localStorage.setItem('mbl.extras',JSON.stringify([{id:'held',who:'Both',brewery:'Test',name:'Sample',date:'2026-12-10',pour:12,abv:5}]))}});
const q=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('mbl.queueV18'))),nav=v=>p.click('#nav [data-val="'+v+'"]'),act=v=>p.click('[data-action="'+v+'"]');
await p.goto('http://localhost/index.html');await p.waitForSelector('.members');await p.waitForFunction(()=>localStorage.getItem('mbl.queueV18'));
assert.equal((await q()).extras[0].who,'Rachel');assert.equal(calls.filter(b=>b.action==='edit').length,1);
assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('mbl.backupV17')).extras[0].who),'Both');
console.log('PASS partial backfill and backup');
for(const width of [320,390,1280]){
 await p.setViewportSize({width,height:820});
 for(const v of ['home','nottried','log','history','more']){
 await nav(v);assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,width+v);
 }}
console.log('PASS navigation at 3 sizes');
await nav('log');await p.click('[data-key="who"][data-val="Both"]');await p.fill('#q','unlisted');await act('manual');
await p.fill('#m-name','Test Ale');await p.fill('#m-brewery','Maker');await act('pour');await act('rate');await nav('more');await nav('log');assert.equal(await p.inputValue('#m-name'),'Test Ale');
await p.fill('#second','11');await act('log');assert.equal((await q()).outbox.length,2);assert.equal((await q()).outbox[1].pour,11);
await act('undo');assert.equal((await q()).outbox.length,0);console.log('PASS draft, separate pours, undo');
await p.fill('#q','Ale 2');await act('pick');await act('log');await nav('more');await act('sync');await p.waitForTimeout(6700);assert.equal((await q()).outbox.length,0);assert.equal(calls.filter(x=>x.action==='log').length,1);console.log('PASS early sync, expiry, exactly one save');
await nav('nottried');await p.click('[data-key="ntWho"][data-val="All"]');assert.equal(await p.locator('#nt-list .row').count(),7);
const n=await p.evaluate(async()=>{const f=await import('./js/lib/filters.js'), facets=f.menuFacets(),items=['LR','BA','DR','MT','AB','TF','FB'].map(style=>({style,category:'Oklahoma'}));return f.CORE_TYPES.map(([code,label])=>f.applyFilters(items,facets,f.cleanPicked(items,facets,{family:[label]})).map(x=>x.style).join('')===code)});
assert.equal(n.length,7);assert.ok(n.every(Boolean));console.log('PASS seven style filters and saved labels');
await p.context().setOffline(true);await nav('log');await p.fill('#q','Ale 4');await act('pick');await act('log');assert.equal((await q()).outbox.length,1);await p.reload();await p.waitForSelector('#nav');assert.equal((await q()).outbox.length,1);
reject=true;await p.context().setOffline(false);await nav('history');await p.waitForSelector('[data-action="retry-failed"]');assert.equal((await q()).failed.length,1);reject=false;await act('retry-failed');await p.waitForFunction(()=>{let a=JSON.parse(localStorage.getItem('mbl.queueV18'));return !a.failed.length&&!a.outbox.length});console.log('PASS offline queue, reload, refusal, retry');
data.history.James=[h,{...h,row:3}];data.history.Rachel=[{...h,pour:10}];await p.reload();await nav('history');await p.waitForFunction(()=>document.querySelectorAll('[data-action="edit-open"]').length===3);assert.equal((await q()).extras.length,1);console.log('PASS repeat servings, conflicting pour retained');
await p.evaluate(()=>{Storage.prototype.setItem=()=>{throw Error('quota')}});await nav('log');await p.fill('#q','Ale 3');await act('pick');await act('log');await p.waitForSelector('.notice.bad');assert.equal((await q()).outbox.length,0);assert.equal(errors.length,0);console.log('PASS quota failure');
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
