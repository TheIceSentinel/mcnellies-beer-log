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
await p.addInitScript(()=>{if(!localStorage.getItem('seed')){localStorage.setItem('seed','1');localStorage.setItem('mbl.extras',JSON.stringify([{id:'held',who:'Both',brewery:'Test',name:'Sample',date:'2026-12-10',pour:12,abv:5}]))}});
const q=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('mbl.queueV18'))),nav=v=>p.click('#nav [data-val="'+v+'"]'),act=v=>p.click('[data-action="'+v+'"]');
const feature=val=>p.click('[data-club=page][data-v="'+val+'"]'),option=val=>p.click('[data-club="'+val+'"]');
data.version=5;data.club={records:{},menus:{'2026-12':data.menu},backups:[]};
await p.goto('http://localhost/index.html');await p.waitForSelector('.members');
const menuChecks=await p.evaluate(async()=>{
 const {parseMenu,changes,price}=await import('./js/club.js');
 const sample='Beer Name,Brewery,Style Code,Section,Price ($)\n"A, B",Hop,LR,Draught,6\nZero,Test,NA,Non-Alcoholics,4';
 const items=parseMenu(sample);let rejected=0;
 for(const input of [sample+'\n"A, B",Hop,LR,Draught,6','Bad\nTest',sample.replace(',6',',oops')])try{parseMenu(input)}catch{rejected++}
 return [items.length,items[0].name,changes(items,[],items).Returning.length,rejected,price(''),price('$5.50')];
});
assert.deepEqual(menuChecks,[1,'A, B',1,3,null,5.5]);
for(const width of [320,390,1240]){
 await p.setViewportSize({width,height:810});
 for(const tab of ['health','manage','backups']){
  await nav('more');await feature(tab);await p.waitForSelector('.club h3');
  assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),tab+width);
 }
}
console.log('4A PASS archive, health, exports, menu validation and mobile layouts');

const fld=f=>p.locator('[data-draft="'+f+'"]');
await nav('more');await feature('browse');await fld('query').fill('Ale 3 under $7');
assert.equal(await p.locator('#catalog-rows button').count(),1);
await option('beer');const external=p.locator('a[href*="untappd"]');
assert.match(await external.getAttribute('href'),/search\?q=Test%20Ale%203/);
await option('list');await p.waitForSelector('[data-club=list][aria-pressed=true]');
await p.getByText('Shared beer details').click();await fld('url').fill('https://untappd.com/b/test-ale/1234');await option('meta');
await p.waitForSelector('a[href$="/1234"]');
await option('back');assert.equal(await fld('query').inputValue(),'Ale 3 under $7');
await fld('list').selectOption('Want to try');assert.equal(await p.locator('#catalog-rows button').count(),1);
await nav('history');await p.locator('.details-link').first().click();await p.waitForSelector('.club h2');
const checks=await p.evaluate(async()=>{const {untappd,near}=await import('./js/club.js');return [near('sample','samble'),untappd({name:'A & B',brewery:'X'},'https://untappd.com.evil/b/x/1')]});
assert.deepEqual(checks,[true,'https://untappd.com/search?q=X%20A%20%26%20B']);
console.log('4B PASS search, member lists, navigation, direct and fallback Untappd links, unsafe link rejection');

await p.setViewportSize({width:320,height:810});
await nav('log');await p.fill('#q','Ale 2');await act('pick');await p.locator('[data-action=rate][data-val=neutral]').first().click();
assert.equal(await p.locator('[data-val=neutral][aria-pressed=true]').count(),1);
await option('beer');await option('tag');await fld('notes').fill('Fruity <script>');await option('tasteSave');
await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.data')).club.records['taste:James:test|ale 2']);
await nav('more');await feature('taste');await fld('max').fill('4');await option('prefSave');
await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.data')).club.records['pref:James']?.value.max==='4');
await nav('more');await feature('picks');assert.equal(await p.locator('[data-club=beer]').count(),0);
await fld('member').selectOption('Both');assert.equal(await p.locator('[data-club=beer]').count(),0);
await fld('member').selectOption('Rachel');assert.ok(await p.locator('[data-club=beer]').count()>0);
await fld('mode').selectOption('Lower ABV');assert.equal(await p.locator('[data-club=beer]').count(),0);
await fld('mode').selectOption('Best value');await option('beer');await p.locator('[data-club=list][data-v=Avoid]').click();await p.waitForSelector('[data-v=Avoid][aria-pressed=true]');
await option('back');assert.equal(await fld('member').inputValue(),'Rachel');
console.log('4C PASS neutral rating, tasting notes, preferences, shared exclusions, low ABV and member switching');

const billing=await p.evaluate(async()=>{
 const {bill,compare}=await import('./js/club.js');const h={name:'Beer',brewery:'A',date:'2026-01-01'};
 const comp=compare([{...h,dr:'James',rating:'love'},{...h,dr:'Rachel',rating:'hate'}]);
 return [bill([5,null,10],10,20,2,1),comp.score,comp.rated.length,compare([]).score];
});
assert.deepEqual(billing,[{subtotal:14,taxes:1.4,gratuity:2.8,total:18.2,missing:1},0,1,null]);
for(const width of [320,390,1240]){
 await p.setViewportSize({width,height:820});
 for(const tab of ['stats','goals','compare','visits','picks','taste','browse']){
   await nav('more');await feature(tab);await p.waitForSelector('.club h2');
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),tab+width);
 }
}
await nav('more');await feature('visits');await option('receipt');
assert.equal(await fld('amount0').inputValue(),'');
await fld('amount0').fill('5.50');await fld('tax').fill('10');await fld('tip').fill('20');await option('recalc');
assert.match(await p.innerText('#receipt'),/7.15/);
p.once('dialog',d=>d.accept());await option('visitEdit');await p.waitForSelector('#e-name');await act('edit-cancel');
await nav('more');await feature('visits');await option('receipt');
await fld('visitNote').fill('Sample');await p.locator('[data-v=finish]').click();
await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.data')).club.records['visit:day:2026-12-10']?.value.finished);
await nav('more');await feature('goals');await fld('countJames').fill('99');await option('goals');
await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.data')).club.records['goal:James']?.value.count==='99');
await nav('more');await feature('stats');assert.ok(await p.locator('svg[role=img] path').count()>150);await fld('range').selectOption('Custom');await fld('from').fill('2026-12-11');await option('recalc');
assert.match(await p.innerText('.club'),/0 entries/);
await nav('log');await p.fill('#q','Ale 4');await act('pick');await act('log');
await p.waitForFunction(()=>JSON.parse(localStorage.getItem('mbl.queueV18')).outbox.length===0);
assert.ok(calls.some(b=>b.action==='club'&&b.key.startsWith('visit:cost:')&&b.value.amount===5));
console.log('4D PASS billing, missing historical costs, automatic log price, visit review, official count, comparisons and responsive analytics');

assert.equal(errors.length,0);}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
