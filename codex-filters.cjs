'use strict';

const GRADES=['COMMON','UNCOMMON','RARE','LEGENDARY','IMMORTAL','ARCANA','BEYOND','CELESTIAL','DIVINE','COSMIC'];
const PARTS=['MAIN_WEAPON','SUB_WEAPON','HELMET','ARMOR','GLOVES','BOOTS','AMULET','EARING','RING','BRACER','RELIQUARY','RELIC'];
const MATERIALS=['DECORATION','ENGRAVING','INSCRIPTION','CRAFTING','SOULSTONE','OFFERING','EVENTTICKET','ETC'];
const compare=(a,b)=>String(a).localeCompare(String(b),'zh-CN',{numeric:true});
const present=value=>value!==null&&value!==undefined&&value!==''&&value!=='all';
const hasLevel=item=>Number.isSafeInteger(item.level)&&item.level>0;

function normalizeFilters(options) {
 const filters={};
 for(const key of ['quality','part','gearType','materialType','stat'])filters[key]=present(options[key])?String(options[key]):null;
 filters.sort=['level-asc','level-desc','name'].includes(options.sort)?options.sort:'level-asc';
 filters.uniqueOnly=options.uniqueOnly===true;
 filters.includeRetired=options.includeRetired===true;
 filters.family=['equipment','material'].includes(options.family)?options.family:'all';
 const equipment=!!(filters.part||filters.gearType||filters.uniqueOnly),material=!!filters.materialType;
 if(equipment&&material)return {error:'装备条件和材料类别不能同时使用，请先选择一种范围。'};
 if(equipment)filters.family='equipment';
 if(material)filters.family='material';
 for(const key of ['minLevel','maxLevel']){
  const raw=filters.family==='material'?null:options[key];
  if(!present(raw)){filters[key]=null;continue;}
  if(!/^\d+$/.test(String(raw))||!Number.isSafeInteger(Number(raw))||Number(raw)<1||Number(raw)>10000)
   return {error:'等级须为 1–10000 的整数，留空表示不限。'};
  filters[key]=Number(raw);
 }
 if(filters.minLevel!==null&&filters.maxLevel!==null&&filters.minLevel>filters.maxLevel)
  return {error:'最低等级不能高于最高等级。'};
 return filters;
}

function itemStatKeys(item){
 return [...new Set([...(item.stats||[]),...(item.materialStats||[])].map(s=>s.stat).filter(Boolean))];
}

function choices(items,key,label,order=[]){
 const values=new Map();
 for(const i of items)if(present(i[key]))values.set(String(i[key]),{key:String(i[key]),label:i[label]||String(i[key])});
 const rank=k=>order.includes(k)?order.indexOf(k):order.length;
 return [...values.values()].sort((a,b)=>rank(a.key)-rank(b.key)||compare(a.label,b.label));
}

function filterOptions(items,gearData){
 const gear=items.filter(i=>i.family==='equipment'),materials=items.filter(i=>i.family==='material');
 const types=choices(gear,'gearType','gearTypeLabel');
 for(const type of types){
  const parts=[...new Set(gear.filter(i=>i.gearType===type.key).map(i=>i.part).filter(Boolean))];
  type.part=parts.length===1?parts[0]:null;
 }
 const statKeys=[...new Set(items.flatMap(itemStatKeys))];
 const statLabel=key=>gearData?.statLabels?.[key]||key;
 const stats=statKeys.map(key=>({key,label:statLabel(key)+(key.endsWith('Percent')&&
  statKeys.some(other=>other!==key&&statLabel(other)===statLabel(key))?'（百分比）':'')}));
 stats.sort((a,b)=>compare(a.label,b.label)||compare(a.key,b.key));
 const levels=gear.filter(hasLevel).map(i=>i.level);
 return {qualities:choices(items,'grade','gradeLabel',GRADES),parts:choices(gear,'part','partLabel',PARTS),
  gearTypes:types,materialTypes:choices(materials,'materialType','materialTypeLabel',MATERIALS),stats,
  minLevel:levels.length?Math.min(...levels):null,maxLevel:levels.length?Math.max(...levels):null,
  uniqueSupported:gear.some(i=>typeof i.isUnique==='boolean')};
}

function matchesFilters(item,filters){
 if(filters.family!=='all'&&item.family!==filters.family)return false;
 for(const [key,field] of [['quality','grade'],['part','part'],['gearType','gearType'],['materialType','materialType']])
  if(filters[key]&&item[field]!==filters[key])return false;
 if(filters.stat&&!itemStatKeys(item).includes(filters.stat))return false;
 if(filters.uniqueOnly&&item.isUnique!==true)return false;
 if(filters.minLevel!==null&&(!hasLevel(item)||item.level<filters.minLevel))return false;
 if(filters.maxLevel!==null&&(!hasLevel(item)||item.level>filters.maxLevel))return false;
 return true;
}

function sortItems(items,sort){
 return items.sort((a,b)=>{
  if(sort!=='name'){
   if(hasLevel(a)!==hasLevel(b))return hasLevel(a)?-1:1;
   if(hasLevel(a)&&a.level!==b.level)return (a.level-b.level)*(sort==='level-desc'?-1:1);
  }
  return compare(a.name,b.name)||compare(a.key,b.key);
 });
}

module.exports={normalizeFilters,filterOptions,matchesFilters,sortItems};
