'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makeReport}=require('../codex-cli.cjs');
const sword={key:'1',name:'低级剑',family:'equipment',grade:'RARE',gradeLabel:'稀有',part:'MAIN_WEAPON',partLabel:'主武器',
 gearType:'SWORD',gearTypeLabel:'剑',level:10,stats:[{stat:'AttackDamage',mod:'FLAT',value:10}],sourceIds:[]};
const material={key:'9',name:'红宝石',family:'material',grade:'RARE',gradeLabel:'稀有',materialType:'DECORATION',
 materialTypeLabel:'装饰材料',level:null,materialStats:[{stat:'FireDamagePercent',mod:'FLAT',min:10,max:20}],sourceIds:[]};
const data={gameVersion:'1.3.2',items:[sword,{...sword,key:'2',name:'中级剑',level:90},
 {...sword,key:'3',name:'金剑',level:90,grade:'LEGENDARY',gradeLabel:'传奇'},
 {...sword,key:'4',name:'弓',level:90,gearType:'BOW',gearTypeLabel:'弓'},
 {...sword,key:'5',name:'旧剑',level:90,retired:true},material,
 {...material,key:'10',name:'雕刻',materialType:'ENGRAVING',materialTypeLabel:'雕刻材料'}],sources:{},stages:{}};

test('quality, level bounds and equipment type intersect across the full catalog',()=>{
 const r=makeReport(data,{quality:'RARE',part:'MAIN_WEAPON',gearType:'SWORD',minLevel:'80',maxLevel:'100'});
 assert.deepEqual(r.items.map(i=>i.key),['2']);assert.equal(r.items[0].level,90);assert.equal(r.items[0].type,'剑');
 assert.equal(r.selectedItem.level,90);assert.equal(r.filters.family,'equipment');
});
test('level sorting runs before the 250-result cap and missing levels sort last in both directions',()=>{
 const d={...data,items:[...Array.from({length:400},(_,n)=>({...sword,key:String(n+20),level:n+1})),material]};
 const r=makeReport(d,{sort:'level-desc'});
 assert.equal(r.total,401);assert.equal(r.items.length,250);assert.equal(r.items[0].level,400);assert.equal(r.items[249].level,151);
 assert.equal(makeReport(data,{sort:'level-desc'}).items.at(-1).level,null);
 assert.equal(makeReport(data,{sort:'level-asc'}).items.at(-1).level,null);
});
test('metadata stays available after a search returns no rows and is not based on the visible page',()=>{
 const r=makeReport(data,{family:'equipment',search:'不存在',quality:'COSMIC'});
 assert.equal(r.total,0);assert.equal(r.selectedItem,null);
 assert.deepEqual(r.filterOptions.qualities.map(i=>i.key),['RARE','LEGENDARY']);
 assert.deepEqual(new Set(r.filterOptions.gearTypes.map(i=>i.key)),new Set(['SWORD','BOW']));
 assert.equal(r.filterOptions.maxLevel,90);
});
test('material category selects materials and clears irrelevant equipment level bounds',()=>{
 const r=makeReport(data,{family:'all',materialType:'DECORATION',minLevel:80,maxLevel:100});
 assert.deepEqual(r.items.map(i=>i.key),['9']);assert.equal(r.filters.family,'material');
 assert.equal(r.filters.minLevel,null);assert.equal(r.filters.maxLevel,null);
 assert.equal(r.filterOptions.parts.length,0);assert.equal(r.filterOptions.materialTypes.length,2);
 assert.equal(makeReport(data,{family:'material',minLevel:'bad',maxLevel:-2}).ok,true);
 assert.equal(makeReport(data,{family:'material',minLevel:100,maxLevel:80}).total,2);
});
test('template and material attribute filters use actual stat membership rather than free text',()=>{
 assert.deepEqual(new Set(makeReport(data,{stat:'FireDamagePercent'}).items.map(i=>i.key)),new Set(['9','10']));
 assert.equal(makeReport(data,{family:'material',stat:'AttackDamage'}).total,0);
 assert.equal(makeReport(data,{stat:'UnknownStat'}).total,0);
});
test('invalid or inverted level bounds fail clearly instead of silently removing a filter',()=>{
 for(const options of [{minLevel:100,maxLevel:80},{minLevel:'3.5'},{maxLevel:'-2'},{minLevel:'abc'},{maxLevel:'10001'}]){
  const r=makeReport(data,options);assert.equal(r.ok,false);assert.match(r.message,/等级/);
 }
 assert.equal(makeReport(data,{part:'MAIN_WEAPON',materialType:'DECORATION'}).ok,false);
});
test('retired visibility is explicit and missing unique flags never infer unique gear',()=>{
 assert.equal(makeReport(data,{family:'equipment'}).total,4);
 assert.equal(makeReport(data,{family:'equipment',includeRetired:true}).total,5);
 const r=makeReport({...data,items:[{...sword,uniqueMods:[10009]}]});
 assert.equal(r.filterOptions.uniqueSupported,false);
 assert.equal(makeReport(data,{uniqueOnly:true}).total,0);
});
test('changing criteria cannot keep details for a now-excluded selection',()=>{
 const r=makeReport(data,{item:'1',minLevel:80,gearType:'BOW'});
 assert.equal(r.selectedItem.key,'4');assert.equal(r.total,1);
});
test('an item outside the visible sorted page cannot remain the detail or market target',()=>{
 const d={...data,items:Array.from({length:300},(_,n)=>({...sword,key:String(n+20),level:n+1}))};
 const r=makeReport(d,{item:'319'});
 assert.equal(r.items.some(i=>i.key===r.selectedItem.key),true);
 assert.notEqual(r.selectedItem.key,'319');
});
