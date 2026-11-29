'use strict';

const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {findGameInstall}=require('./game-install.cjs');
const {equippedRows,formatStat}=require('./equipment-details.cjs');
const {normalizeFilters,filterOptions,matchesFilters,sortItems}=require('./codex-filters.cjs');
const clean=value=>String(value??'').replace(/<[^>]*>/g,'');
const folded=value=>clean(value).normalize('NFKC').toLowerCase();
const kinds={'monster-box':'小怪掉箱后开启','boss-box':'关底掉箱后开启','first-clear':'首次通关奖励',
 'independent-box':'独立宝箱开启','crafting':'制造','synthesis':'合成','cube-recipe':'方块配方'};

function loadCodex() {
 const install=findGameInstall();if(!install)throw new Error('未找到游戏目录，请先在助手选择安装目录。');
 const file=path.join(__dirname,'data','game-codex.json');
 const current=()=>{
  try {
   const d=JSON.parse(fs.readFileSync(file,'utf8'));
   if(d.codexCatalogSchema!==2||!Array.isArray(d.items)||!d.sources||!d.sourceFiles||
      !d.sourceFiles['TaskBarHero_Data/sharedassets0.assets']||
      path.relative(install,d.sourceInstallDir)!==''||
      d.gameVersion!==fs.readFileSync(path.join(install,'Version.txt'),'utf8').replace(/^\uFEFF/,'').trim())return null;
   for(const [relative,stamp] of Object.entries(d.sourceFiles)){
    const stat=fs.statSync(path.join(install,relative),{bigint:true,throwIfNoEntry:false});
    if(!stat&&stamp===null)continue;
    if(!stat||!stamp||Number(stat.size)!==stamp.size||String(stat.mtimeNs)!==stamp.mtimeNs)return null;
   }
   return d;
  }catch{return null;}
 };
 const cached=current();if(cached)return cached;
 const runtimes=[['py.exe',['-3']],['python.exe',[]]],bundled=path.join(__dirname,'runtime','python','python.exe');
 if(fs.existsSync(bundled))runtimes.unshift([bundled,[]]);
 for(const [command,prefix] of runtimes){
  const r=spawnSync(command,[...prefix,'-B','-X','utf8',path.join(__dirname,'tools','extract_codex.py'),'--game-dir',install,'--out',file],
   {encoding:'utf8',windowsHide:true,timeout:60000});
  if(r.error?.code==='ENOENT'||[103,9009].includes(r.status))continue;
  if(r.status===0){const d=current();if(d)return d;}
  throw new Error('本地图鉴提取失败，请核对游戏目录、游戏版本及助手目录写入权限。');
 }
 throw new Error('生成图鉴需要 Python 3.9 或更高版本，请使用带运行环境的完整发布包。');
}

function stageUrl(key) {
 const n=Number(key);let difficulty,act,no;
 if(/^201[234](0[1-9]|1[0-9]|20)$/.test(String(key))){difficulty=Math.floor((n-201200)/100)+1;act=4;no=n%100;}
 else if(/^\d{4}$/.test(String(key))){difficulty=Math.floor(n/1000)-1;act=Math.floor(n/100)%10;no=n%100;
  if(no===19&&difficulty>0)no=11;else if(no<1||no>10)return null;
  if(difficulty<0||difficulty>3||act<1||act>3)return null;
 }else return null;
 return 'https://tbhindex.com/zh/wiki/stages?'+new URLSearchParams({difficulty:['normal','nightmare','hell','torment'][difficulty],act:String(act),stage:String(no)});
}

function sourceRows(item,data) {
 const rows=[],seen=new Set(),itemNames=new Map(data.items.map(i=>[String(i.key),i.name]));
 const gradeNames=new Map(data.items.filter(i=>i.grade&&i.gradeLabel).map(i=>[i.grade,i.gradeLabel]));
 const recipeTypes={MainWeapon:'主武器',SubWeapon:'副武器',Helmet:'头盔',Armor:'护甲',Gloves:'手套',
  Boots:'靴子',Accessory:'饰品',Gear:'装备',Material:'材料',RELIQUARY:'遗物盒',RELIC:'遗物',OFFERING:'献祭'};
 for(const id of item.sourceIds||[]){
  const s=data.sources[id];if(!s)continue;
  const stage=data.stages[s.stageKey],box=data.boxes?.[s.boxKey];
  const title=stage?.label || (s.boxKey ? box?.name || '宝箱 '+s.boxKey : s.name || kinds[s.kind] || '其他来源');
  const details=[kinds[s.kind]||s.kind];
  if(s.boxKey&&stage)details.push(box?.name || '宝箱 '+s.boxKey);
  // The extractor's random flag also covers deterministic, class-selected drops.
  // A path alone does not establish the probability or alternatives of its drop table.
  if(s.random)details.push((s.chain||[]).some(c=>c.kind==='item-group')?
   '随机物品组，具体结果以游戏为准':'按游戏掉落规则获得');
  if(s.recipeType)details.push('配方类型：'+(recipeTypes[s.recipeType]||s.recipeType));
  if(s.recipeTier!=null)details.push('配方阶级：'+s.recipeTier);
  if(s.resultLevel!=null)details.push('结果等级：Lv.'+s.resultLevel);
  if(s.resultGrade)details.push('结果品质：'+(gradeNames.get(s.resultGrade)||s.resultGrade));
  for(const condition of s.conditions||[]){
   if(condition.kind==='hero-condition'){
    const hero=data.heroNames?.[condition.heroKey]||'英雄 '+condition.heroKey;
    if(condition.rule==='SelectOneByClass')details.push('按职业选择（'+hero+'）');
    else if(condition.rule==='EachDropOneWeight_DLCVariant')details.push('DLC 条件分支（'+hero+'；不表示必须出战该英雄）');
    else details.push('英雄条件（'+hero+'；适用规则待核实）');
   }
   else if(condition.kind==='event'){
    const event=data.events?.[condition.eventKey];
    const end=Date.parse(event?.endUtc);
    details.push('活动限定'+(Number.isFinite(end)&&end<Date.now()?' · 活动已结束':''));
   }else if(condition.kind==='event-stage'){
    const event=data.events?.[condition.eventKey];
    details.push('活动入口'+(Date.parse(event?.endUtc)<Date.now()?' · 活动已结束':''));
    if(condition.unlockStageKey)details.push('需先通关'+(data.stages[condition.unlockStageKey]?.label||condition.unlockStageKey));
    if(condition.ticketKey)details.push('入场消耗'+(itemNames.get(String(condition.ticketKey))||'门票')+' ×'+condition.ticketAmount);
   }else if(['first-clear','first-clear-only'].includes(condition.kind))details.push('仅首次通关');
   else if(condition.kind==='synthesis-result-pool')details.push('合成结果池，仍需满足投入条件');
   else if(condition.kind==='box-entry-unverified')details.push('宝箱入口来源待核实');
   else if(condition.kind==='recipe')details.push('需要对应配方和材料');
   else details.push('附带条件：'+(condition.kind||'待核实'));
  }
  if(s.materials)details.push('配方材料：'+String(s.materials).split(',').map(token=>{
    const [key,amount]=token.split('_');return (itemNames.get(key)||'材料 '+key)+(amount?' ×'+amount:'');
  }).join('、'));
  const opens=(s.chain||[]).filter(c=>c.kind==='open-box').map(c=>data.boxes?.[c.itemKey]?.name||'宝箱 '+c.itemKey);
  if(opens.length)details.push('开箱路径：'+opens.join(' → '));
  const detail=[...new Set(details)].join(' · '),signature=title+'\n'+detail;
  if(seen.has(signature))continue;seen.add(signature);
  rows.push({name:clean(title),details:clean(detail),url:s.stageKey?stageUrl(s.stageKey):null});
 }
 return rows.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true})||a.details.localeCompare(b.details,'zh-CN',{numeric:true}));
}

function makeReport(data,options={},gearData=null){
 const query=folded(options.search||'').slice(0,200),filters=normalizeFilters(options);
 if(filters.error)return {ok:false,message:filters.error};
 const available=data.items.filter(i=>!i.retired || filters.includeRetired || String(i.key)===query);
 const matching=sortItems(available.filter(i=>matchesFilters(i,filters)&&
  (!query||folded([i.key,i.name,i.englishName,i.gradeLabel,i.type,i.level,i.partLabel,i.gearTypeLabel,i.materialTypeLabel].join(' ')).includes(query))),filters.sort);
 const typeLabel=i=>i.family==='equipment'?(i.gearTypeLabel||i.partLabel||'装备'):(i.materialTypeLabel||'材料');
 const page=matching.slice(0,250);
 const items=page.map(i=>({key:String(i.key),name:clean(i.name),quality:i.gradeLabel||i.grade,
  type:typeLabel(i),level:i.level||null,family:i.family}));
 const item=page.find(i=>String(i.key)===String(options.item))||page[0];
 let detail=null;
 if(item){
  const statIds=new Map(Object.entries(gearData?.statIds||{}).map(([id,stat])=>[stat,Number(id)]));
  const stats=[];
  if(item.family==='equipment'&&gearData?.gameVersion===data.gameVersion){
   const row=equippedRows({equipment:[{slot:0,itemKey:Number(item.key),affixes:[]}]},gearData)[0];
   if(row?.stats&&row.stats!=='—')stats.push(row.stats);
  }else for(const term of item.stats||[])stats.push(formatStat(term.stat,term.mod,term.value,gearData,statIds));
  for(const term of item.materialStats||[])stats.push(({WEAPON:'武器',ARMOR:'护甲',ACCESSORY:'饰品'}[term.gearGroup]||term.gearGroup||'适用部位')+'：'+
   formatStat(term.stat,term.mod,term.min,gearData,statIds)+' ～ '+formatStat(term.stat,term.mod,term.max,gearData,statIds));
  const description=[clean(item.description),item.retired?'旧物品定义：已被本版服务端标记停用，来源仅供历史参考。':null,
   '编号 '+item.key+'；市场价格按具体品质和变体核对，模板属性不等于某件实物的随机词条。'].filter(Boolean).join('\n');
  detail={key:String(item.key),name:clean(item.name),quality:item.gradeLabel||item.grade,
   type:typeLabel(item),level:item.level||null,description,stats,sources:sourceRows(item,data)};
 }
 return {ok:true,message:'本机物品目录；默认隐藏停用的旧定义。',version:data.gameVersion,total:matching.length,
  sourceCount:detail?.sources.length||0,items,selectedItem:detail,market:null,filters,
  filterOptions:filterOptions(available.filter(i=>filters.family==='all'||i.family===filters.family),gearData)};
}

async function marketFor(item,data,service){
 const {searchUrl}=require('./steam-market.cjs');
 const plainName=item.englishName||item.name;
 const direct=item.marketName || (item.family==='material'&&item.englishName&&
  data.items.filter(i=>!i.retired&&i.englishName===item.englishName).length===1 ? item.englishName:null);
 if(direct){
  const result=await service.quote(direct,{currency:23});
  if(result.status==='ok')return result;
  return {...result,marketUrl:searchUrl(plainName)};
 }
 // Localized template names alone cannot identify an equipment's A/B/C market variant.
 const query=plainName+(item.englishGradeLabel?' ('+item.englishGradeLabel+')':'');
 const result=await service.search(query,{currency:23});
 if(result.exactMatch){
  const quote=await service.quote(result.exactMatch.marketHashName,{currency:23});
  return {...quote,listingCount:result.exactMatch.listingCount==null?null:String(result.exactMatch.listingCount),candidates:result.candidates};
 }
 return {...result,message:[result.message,'尚未确认具体市场变体，可打开官方搜索页核对。'].filter(Boolean).join(' ')};
}

module.exports={loadCodex,makeReport,sourceRows,stageUrl,marketFor};
if(require.main===module){
 const arg=name=>{const i=process.argv.indexOf(name);return i<0?null:process.argv[i+1];};
 (async()=>{
  const data=loadCodex();let gear=null;try{gear=JSON.parse(fs.readFileSync(path.join(__dirname,'data','game-gear.json'),'utf8'));}catch{}
  try {const stages=JSON.parse(fs.readFileSync(path.join(__dirname,'data','game-stages.json'),'utf8'));
   if(stages.gameVersion===data.gameVersion)data.heroNames=stages.heroNames;
  }catch{}
  const report=makeReport(data,{search:arg('--search'),family:arg('--family'),item:arg('--item'),
   quality:arg('--quality'),part:arg('--part'),gearType:arg('--gear-type'),materialType:arg('--material-type'),stat:arg('--stat'),
   minLevel:arg('--min-level'),maxLevel:arg('--max-level'),sort:arg('--sort'),uniqueOnly:process.argv.includes('--unique-only'),
   includeRetired:process.argv.includes('--include-retired')},gear);
  if(process.argv.includes('--market')&&report.selectedItem){
   const {createMarketService}=require('./steam-market.cjs');
   report.market=await marketFor(data.items.find(i=>String(i.key)===report.selectedItem.key),data,createMarketService());
  }
  console.log(JSON.stringify(report));
 })().catch(()=>console.log(JSON.stringify({ok:false,message:'无法读取图鉴或查询市场，请检查游戏目录和网络后重试。'})));
}
