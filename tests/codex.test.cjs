'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makeReport,stageUrl,marketFor,sourceRows}=require('../codex-cli.cjs');
const material={key:'1',name:'灵魂石',englishName:'Soulstone',family:'material',gradeLabel:'不朽',englishGradeLabel:'Immortal',sourceIds:['s'],stats:[]};
const data={gameVersion:'1.3.2',items:[material,{...material,key:'2',name:'旧灵魂石',retired:true},
 {...material,key:'3',family:'equipment',name:'长剑',englishName:'Longsword',level:10}],
 sources:{s:{stageKey:'201409',kind:'boss-box',boxKey:'10',random:true,conditions:[{kind:'first-clear-only'}],chain:[{kind:'open-box',itemKey:'10'}]}},
 stages:{201409:{label:'折磨瘟疫之地 · 强度 9'}},boxes:{10:{name:'关底宝箱'}},events:{}};
test('catalog filters active definitions while preserving explicit retired ID lookup',()=>{
 assert.equal(makeReport(data).total,2);
 assert.equal(makeReport(data,{search:'灵魂石'}).total,1);
 assert.match(makeReport(data,{search:'2'}).selectedItem.description,/停用/);
 assert.equal(makeReport(data,{family:'equipment'}).selectedItem.name,'长剑');
});
test('drop sources retain box opening and first-clear conditions',()=>{
 const row=sourceRows(material,data)[0];
 assert.match(row.details,/关底掉箱后开启/);assert.match(row.details,/仅首次通关/);assert.match(row.details,/按游戏掉落规则|随机物品组/);
 assert.equal(row.url,'https://tbhindex.com/zh/wiki/stages?difficulty=torment&act=4&stage=9');
});
test('catalog limits returned rows without pretending the rest of the catalog is absent',()=>{
 const d={...data,items:Array.from({length:400},(_,i)=>({...material,key:String(i+10)}))};
 const r=makeReport(d);assert.equal(r.total,400);assert.equal(r.items.length,250);
});
test('unmapped event and malformed route IDs do not create incorrect wiki links',()=>{
 assert.equal(stageUrl('2901'),null);assert.equal(stageUrl('../123'),null);
 assert.match(stageUrl('2319'),/difficulty=nightmare&act=3&stage=11/);
});
test('unique material English name can request exact-name public pricing',async()=>{
 const calls=[];const service={quote:async n=>(calls.push(n),{status:'ok',confidence:'exact'}),search:async()=>assert.fail('unneeded search')};
 await marketFor(material,data,service);assert.deepEqual(calls,['Soulstone']);
});
test('equipment and same-name material grades must not borrow the first approximate price',async()=>{
 const calls=[];const service={search:async q=>(calls.push(q),{status:'candidates',exactMatch:null}),quote:async()=>assert.fail('ambiguous quote')};
 await marketFor(data.items[2],data,service);
 const d={...data,items:[material,{...material,key:'5',gradeLabel:'至宝',englishGradeLabel:'Arcana'}]};
 await marketFor(material,d,service);assert.deepEqual(calls,['Longsword (Immortal)','Soulstone (Immortal)']);
});
test('verified market match propagates price and listing count separately from trade volume',async()=>{
 const service={search:async()=>({exactMatch:{marketHashName:'Longsword (Immortal) A',listingCount:7},candidates:[]}),
 quote:async name=>({status:'ok',confidence:'exact',lowestPrice:'¥ 1.00',volume:'32',name})};
 const r=await marketFor(data.items[2],data,service);assert.equal(r.listingCount,'7');assert.equal(r.volume,'32');
 assert.equal(r.name,'Longsword (Immortal) A');
});
