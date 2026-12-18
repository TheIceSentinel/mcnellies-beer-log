const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),{chromium}=require('playwright-core');
const server=vm.createContext({console,SpreadsheetApp:{flush(){}},Utilities:{formatDate:v=>v.toISOString().slice(0,10)}});
vm.runInContext(fs.readFileSync('backend/Code.gs','utf8'),server);
for(const iso of ['2026-12-14','2026-12-17','2024-02-29','2026-03-08','2026-11-01']){
 let value='';
 const cell={getValue:()=>value,setValue(x){if(typeof x==='number')value=x;return this},setNumberFormat(){return this}};
 const sh={getRange:()=>cell};
 assert.ok(server.confirmDate_(sh,192,iso,'America/Chicago'));
 assert.equal(server.isoDate_(value,'America/Chicago'),iso);
 cell.setValue=()=>cell;value='';
 assert.equal(server.confirmDate_(sh,192,iso,'America/Chicago'),false);
}
assert.throws(()=>server.daySerial_('2026-02-29'));
assert.equal(server.daySerial_('2026-12-14'),46370);
console.log('PASS serial dates, DST, leap years and refused date readback');
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
 const p=await browser.newPage({viewport:{width:360,height:800},serviceWorkers:'block'});
 p.setDefaultTimeout(12000);
 const errors=[],requests=[];
 p.on('pageerror',e=>errors.push(e.stack));
 const m={key:'test|amber',name:'Amber',brewery:'Test',style:'MT',section:'Draught',price:'',abv:'5'};
 const row={...m,row:2,date:'2026-12-14',pour:'',abv:'',rating:''};
 const data={ok:true,version:6,drinkers:['James','Rachel'],history:{James:[],Rachel:[row]},menu:[m],aliases:[],user:{drinker:'Rachel'},club:{records:{},menus:{},backups:[]}};
 let refuse=true;
 await p.route('**/*',async route=>{
 const u=new URL(route.request().url());
 if(u.hostname==='script.google.com'){
 const b=route.request().postDataJSON();requests.push(b);
 if(b.action==='bootstrap')return route.fulfill({json:data});
 if(b.action==='edit'&&!refuse)Object.assign(row,b.changes[0].set);
 return route.fulfill({json:{ok:true,results:b.entries?.map(x=>({id:x.id,status:'saved',rows:[{warning:'date_not_saved'}]}))}});
 }
 if(u.hostname!=='localhost')return route.abort();
 if(u.pathname==='/js/auth.js')return route.fulfill({contentType:'text/javascript',body:'export const tokenFresh=()=>true,getIdToken=()=>"fake",currentUser=()=>null,onAuthChange=()=>{},renderSignInButton=async()=>{},promptSilently=()=>{},signOut=()=>{};'});
 return route.fulfill({path:'.'+u.pathname});
 });
 await p.addInitScript(()=>{localStorage.setItem('mbl.view','"more"');localStorage.setItem('mbl.extras',JSON.stringify([{who:'Rachel',date:'2026-12-14',brewery:'Test',name:'Amber',abv:5,pour:12,id:'held'}]))});
 await p.goto('http://localhost/index.html');
 const settled=()=>p.waitForFunction(()=>document.querySelector('.sync-card button[data-action=sync]:enabled'));
 await settled();
 assert.match(await p.innerText('#main'),/1 pending details/);
 assert.doesNotMatch(await p.innerText('#main'),/v4/);
 assert.match(await p.innerText('#main'),/Rachel · Backend v6/);
 refuse=false;
 const before=requests.length;
 await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await p.waitForFunction(()=>document.body.innerText.includes('No entries waiting'));
 assert.ok(requests.slice(before).filter(b=>b.action==='bootstrap').length>=2);
 assert.equal(row.pour,12);
 await p.click('#nav [data-val=log]');await p.fill('#q','Amber');await p.click('[data-action=pick]');await p.fill('#date','2026-12-17');await p.click('[data-action=log]');
 await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.queueV18')).failed.length===1);
 const posted=requests.filter(x=>x.action==='log');
 assert.equal(posted.length,1);assert.equal(posted[0].entries[0].who,'Rachel');assert.equal(posted[0].entries[0].date,'2026-12-17');
 await p.click('#nav [data-val=history]');assert.equal(await p.locator('[data-action=retry-failed]').count(),0);
 assert.match(await p.innerText('#main'),/without a confirmed date/);
 assert.deepEqual(errors,[]);
 console.log('PASS Rachel date input, fresh resume, extras retained until readback, version display and no blind duplicate retry');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
