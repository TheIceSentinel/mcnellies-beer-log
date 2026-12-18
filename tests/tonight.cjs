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
 if(b.action==='club')return route.fulfill({json:{ok:true,rev:b.rev+1}});if(reject && b.action==='log')return route.fulfill({json:{ok:false,error:'bad_request',message:'Check name'}});return route.fulfill({json:b.action==='bootstrap'?data:{ok:true,results:b.entries?.map(x=>({id:x.id,status:'saved'}))}})}
 if(u.hostname!=='localhost')return route.abort();
 const path='.'+u.pathname;
 if(path==='./js/auth.js')return route.fulfill({contentType:'text/javascript',body:'export const tokenFresh=()=>true,getIdToken=()=>"fake",currentUser=()=>null,onAuthChange=()=>{},renderSignInButton=async()=>{},promptSilently=()=>{},signOut=()=>{};'});
 return fs.existsSync(path)?route.fulfill({path}):route.abort();
});
const q=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('mbl.queueV18'))),nav=v=>p.click('#nav [data-val="'+v+'"]'),act=v=>p.click('[data-action="'+v+'"]');
const feature=val=>p.click('[data-club=page][data-v="'+val+'"]'),option=val=>p.click('[data-club="'+val+'"]');

const iso=await (async()=>{const x=new Date();if(x.getHours()<4)x.setDate(x.getDate()-1);return [x.getFullYear(),String(x.getMonth()+1).padStart(2,'0'),String(x.getDate()).padStart(2,'0')].join('-')})();
data.history.James=[{...h,date:iso,pour:12,abv:5}, {...h,date:'2021-12-01',row:3}];data.history.Rachel=[];
data.menu[0].key='test|sample';data.menu[0].abv='5';data.club={records:{},menus:{},backups:[]};data.version=6;
await p.goto('http://localhost/index.html');await p.waitForSelector('.night-card');
for(const width of [320,390,1280]){
 await p.setViewportSize({width,height:850});
 for(const view of ['home','log','history','nottried','more']){
 await nav(view);assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),view+width);
 if(width===390&&view==='home'&&process.env.PREVIEW)await p.screenshot({path:'../../outputs/Home.png'});
 if(['home','log','history'].includes(view)){
  assert((await p.locator('[data-action=open-day]').first().boundingBox()).y<380);
  await p.locator('[data-action=open-day]').first().click();assert.equal(await p.innerText('.night-page h2'),'Tonight');
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'tonight'+width);
  if(width===390&&view==='log'&&process.env.PREVIEW)await p.screenshot({path:'../../outputs/Tonight.png'});
 }
 }
}
await nav('home');await p.click('.night-card');await act('night-edit');await p.waitForSelector('#e-name');await act('edit-cancel');await p.waitForSelector('.night-page');
await p.click('[aria-label="Previous visit"]');assert.equal(await p.innerText('.night-page h2'),'Past visit');await p.getByText('Return to Tonight').click();
await act('night-log');await p.fill('#q','Sample');await act('pick');await act('log');
assert.match(await p.innerText('#toast'),/Already logged/);
await p.click('[data-key=who][data-val=Both]');await act('log');assert.equal(await p.locator('[data-key=who][aria-pressed=true]').innerText(),'Rachel');
await act('log');assert.equal((await q()).outbox.length,1);assert.equal((await q()).outbox[0].who,'Rachel');await act('undo');
assert.equal(errors.length,0);console.log('PASS Tonight, back navigation, direct edits, three breakpoints, same member repeat blocked and shared entry routed correctly');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
