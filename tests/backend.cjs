const vm=require('node:vm'),fs=require('fs'),assert=require('node:assert/strict');
const ctx=vm.createContext({console});
vm.runInContext(fs.readFileSync('backend/Code.gs','utf8'),ctx);
const entry={id:'12345678',who:'Both',date:'2025-12-10',brewery:'Sample',name:'Winter',ratings:{James:'love',Rachel:'like'},pour:12,abv:6};
assert.equal(ctx.validateEntry_(entry).pour,12);
for(const diff of [{pour:41},{abv:21},{date:'2025-02-29'},{who:'Other'},{id:'xx'},{name:''}]) assert.throws(()=>ctx.validateEntry_({...entry,...diff}));
let head=['Date','Brewery','Beer','Rating','',''];
const sh={getName:()=> 'Test',getRange:(_,i)=>({getValue:()=>head[i-1],setValue:v=>{head[i-1]=v;return {setFontWeight(){}}}})};
ctx.ensureExtraColumns_(sh);const v4=head.slice();ctx.ensureExtraColumns_(sh);assert.deepEqual(head,v4);assert.ok(head[4]&&head[5]);
head[4]='Do not touch';assert.throws(()=>ctx.ensureExtraColumns_(sh));assert.equal(head[4],'Do not touch');
let rows=[['Section','Style Code','Brewery','Beer Name'],['Draught','LR','Test','Amber'],['Non-alcoholics','LR','Test','None'],['Beer mixes','LR','Test','Mix']];
ctx.CacheService={getScriptCache:()=>({get(){},put(){}})};ctx.prop_=()=> 'Mock';
ctx.SpreadsheetApp={openById:()=>({getSheetByName:()=>({getDataRange:()=>({getDisplayValues:()=>structuredClone(rows)})})})};
assert.equal(ctx.readMenu_().length,1);rows[0][1]='Missing';assert.throws(()=>ctx.readMenu_());
console.log('PASS backend validation, safe v4 headers, menu exclusions and missing style column')
