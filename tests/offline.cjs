const {chromium,devices}=require('playwright-core'),fs=require('fs'),http=require('http'),assert=require('node:assert/strict');
const server=http.createServer((req,res)=>{
 const file=req.url.split('?')[0].replace(/^\/app\//,'')||'index.html';
 if (!/^[a-zA-Z0-9./_-]+$/.test(file)||file.includes('..')||file.startsWith('/')||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end()}
 res.setHeader('Content-Type',({html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml',png:'image/png',webmanifest:'application/manifest+json'})[file.split('.').pop()]||'text/plain');
 res.end(fs.readFileSync(file));
});
server.listen(0,'127.0.0.1',async()=>{
let browser;
try{
browser=await chromium.launch({channel:'chrome'});
const p=await browser.newPage({...devices['Pixel 7']});
await p.route('**/*',r=>r.request().url().startsWith('http://127.0.0.1:')?r.continue():r.abort());
const url='http://127.0.0.1:'+server.address().port+'/app/';
await p.goto(url+'manifest.webmanifest');
await p.evaluate(async()=>{await caches.open('another-app');await caches.open('mbl-v17');localStorage.setItem('mbl.data',JSON.stringify({version:3,drinkers:['James','Rachel'],history:{James:[],Rachel:[]},menu:[],aliases:[],user:{drinker:'James'}}))});
await p.goto(url);await p.waitForSelector('.members');await p.waitForFunction(()=>navigator.serviceWorker.controller);
const keys=await p.evaluate(()=>caches.keys());assert.ok(keys.includes('another-app')&&keys.includes('mbl-v20')&&!keys.includes('mbl-v17'));
await p.context().setOffline(true);await p.reload({waitUntil:'domcontentloaded'});await p.waitForSelector('.members');await p.click('#nav [data-val=log]');await p.fill('#q','Offline');await p.click('[data-action=manual]');await p.fill('#m-brewery','Test');await p.fill('#m-name','Offline');await p.click('[data-action=log]');await p.reload({waitUntil:'domcontentloaded'});await p.waitForSelector('#nav');assert.equal(await p.evaluate(()=>JSON.parse(localStorage.getItem('mbl.queueV18')).outbox.length),1);
console.log('PASS Pixel 7 emulation, real service worker upgrade, unrelated cache preserved, offline cold restart and queue');
} catch(e){console.error(e);process.exitCode=1} finally{if(browser)await browser.close();server.close()}
});
