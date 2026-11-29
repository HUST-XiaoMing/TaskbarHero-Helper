'use strict';

const fs = require('node:fs');
const finite = Number.isFinite;
const isPlague = key => /^201[234](0[1-9]|1[0-9]|20)$/.test(String(key));
const pool = now => Array.isArray(now.loadout?.unlockedPetKeys) ? now.loadout.unlockedPetKeys.slice().sort((a,b)=>a-b).join(',') : null;
const contextMatches = (r,now) => r.account === now.accountId && r.build === now.buildId && r.version === now.version && r.petPool === pool(now);

function readLiveRuns(file) {
  try {
    const descriptor = fs.openSync(file,'r');
    try {
      const size = fs.fstatSync(descriptor).size, offset = Math.max(0,size - 4 * 1024 * 1024);
      const bytes = Buffer.alloc(size - offset);
      fs.readSync(descriptor,bytes,0,bytes.length,offset);
      const lines = bytes.toString('utf8').split('\n');
      if (offset) lines.shift();
      lines.pop(); // A concurrently appended, incomplete line is never a record.
      const ids = new Set();
      return lines.flatMap(line => {
        try {
          const r = JSON.parse(line);
          if (r.schema !== 1 || !isPlague(r.key) || !r.id || ids.has(r.id) || r.source !== 'live-boundary' ||
              !finite(r.seconds) || r.seconds <= 0 || !finite(r.uncertaintySeconds) || r.uncertaintySeconds < 0 ||
              r.uncertaintySeconds > 1 || !['success','failure'].includes(r.result) ||
              !finite(Date.parse(r.startedAt)) || !finite(Date.parse(r.endedAt))) return [];
          ids.add(r.id); return [r];
        } catch { return []; }
      }).slice(-8000);
    } finally { fs.closeSync(descriptor); }
  } catch { return []; }
}

// Raw table proportions are a comparative index, not verified server-side drop probabilities.
function boxShare(box,target) {
  if (!box || box.unknownRewardGroups?.length) return null;
  const groups = (box.weightGroups || []).filter(g => g.heroKeyCondition === 0 && g.eventKey == null);
  const total = groups.reduce((sum,g)=>sum+g.totalWeight,0);
  return total > 0 ? groups.reduce((sum,g)=>sum+(g.targetWeights[target] || 0),0) / total : null;
}

function boxObservations(state) {
  const now = state.current, groups = new Map();
  const recovered = (state.plagueSamples || []).filter(r=>contextMatches(r,now)&&isPlague(r.key));
  const samples = [...recovered,...state.samples.filter(s=>!recovered.some(r=>String(r.key)===String(s.key)&&
    contextMatches(s,now)&&s.at-s.dt*1000<r.at-1&&s.at>r.at-r.dt*1000+1))];
  const ids = new Set();
  for (const s of samples) {
    if (!isPlague(s.key) || !contextMatches(s,now) || !(s.dt>0) || !s.plagueBoxes ||
        ![0,1,2].every(k=>finite(s.plagueBoxes[k]) && s.plagueBoxes[k]>=0) ||
        s.plagueBoxes[0] !== s.plagueBoxes[1]+s.plagueBoxes[2]) continue;
    const id = [s.at,s.dt,s.key,s.build].join('/'); if(ids.has(id)) continue; ids.add(id);
    const key=String(s.key), g=groups.get(key)||{seconds:0,runs:0,fails:0,allFailsKnown:true,normal:0,boss:0,opened:0};
    g.seconds+=s.dt;g.runs+=s.runs;g.fails+=s.fails||0;
    if(!finite(s.fails))g.allFailsKnown=false;
    g.normal+=s.plagueBoxes[1];g.boss+=s.plagueBoxes[2];g.opened+=s.plagueOpened?.[0]||0;
    groups.set(key,g);
  }
  return groups;
}

function plaguePlan(state,data,observed,liveRuns,requested) {
  const now=state.current;
  const empty={rows:[],plagueTargets:[],selectedPlagueTarget:null,plagueRuns:[],farmStageKey:null,
    plagueRateLabel:'目标收益指数/时',xpPick:'等待瘟疫数据',goldPick:'等待当前配置采样'};
  if(!data || data.gameVersion!==now.version) return {...empty,note:'等待与当前游戏版本匹配的瘟疫之地数据。'};
  const targets=[{key:'box:all',label:'全部瘟疫宝箱',family:'box'},...data.targets];
  const target=targets.find(t=>t.key===requested)||targets[0];
  const boxes=boxObservations(state), measured=new Map(observed.map(r=>[r.key,r]));
  const currentRuns=liveRuns.filter(r=>contextMatches(r,now));
  const stages=new Map(data.stages.map(s=>[String(s.key),s]));
  const route=key=>{const s=stages.get(String(key));return s?s.difficultyLabel+'瘟疫之地 · 强度 '+s.intensity:'关卡 '+key;};
  const rows=data.stages.map(stage=>{
    const key=String(stage.key), b=boxes.get(key), old=measured.get(key);
    const exact=currentRuns.filter(r=>r.key===key), secondsTotal=exact.reduce((n,r)=>n+r.seconds,0);
    const seconds=exact.length ? secondsTotal/exact.length : old?.seconds ?? null;
    const uncertainty=exact.length?Math.max(...exact.map(r=>r.uncertaintySeconds)):null;
    const multiplier=stage.boosts[target.key]?.kind==='increase'?1+stage.boosts[target.key].percent/100:null;
    const normalShare=target.family==='box'?1:boxShare(stage.normalBox,target.key);
    const bossShare=target.family==='box'?1:boxShare(stage.bossBox,target.key);
    const scale=target.family==='box'?1:100;
    const total=b && normalShare!=null && bossShare!=null ? scale*(b.normal*normalShare+b.boss*bossShare):null;
    const rate=total!=null && b.seconds>0 ? total*3600/b.seconds:null;
    const perCycle=total!=null && b.allFailsKnown && b.runs+b.fails>0 ? total/(b.runs+b.fails):null;
    const qualified=!!(b && b.runs+b.fails>=3 && b.seconds>=600 && rate>0);
    const basis=[];
    if(b) basis.push('掉箱实测 '+(b.seconds/60).toFixed(1)+' 分 · 普通 '+b.normal+' / 关底 '+b.boss);
    else basis.push('待采集本配置掉箱数据');
    if(target.family!=='box') basis.push('基础箱池权重指数，非实际件数');
    if(stage.boosts[target.key]?.kind==='new') basis.push(stage.boosts[target.key].label+'新增');
    if(target.family!=='box' && normalShare===0 && bossShare===0) basis.push('基础箱池未收录此类掉落');
    if(!qualified && b) basis.push('至少3轮、10分钟后比较');
    if(b&&!b.allFailsKnown)basis.push('部分失败计数未知');
    const timing=seconds==null?'待计时':exact.length?
      seconds.toFixed(2)+' 秒 ±'+uncertainty.toFixed(2)+'（完整记录均值）':seconds.toFixed(2)+' 秒（存档边界）';
    return {key,route:route(key),seconds,plagueTiming:timing,plaguePerHour:rate,plaguePerCycle:perCycle,
      plagueMultiplier:multiplier,sampleCount:exact.length||old?.runs||0,
      runs:b?.runs??null,fails:b?.allFailsKnown?b.fails:null,
      basis:basis.join(' · '),qualified,difficulty:stage.difficulty,normalShare,bossShare};
  });
  // Only measured rates can nominate a best route. Untimed/unsampled strengths remain visible.
  rows.sort((a,b)=>Number(b.qualified)-Number(a.qualified)||(b.plaguePerHour??-1)-(a.plaguePerHour??-1)||Number(a.key)-Number(b.key));
  const current=stages.get(String(now.stageKey));
  // Pollution-item quality and base loot differ by difficulty; show the best within the current difficulty.
  const lastPlague=[...(state.samples||[]),...(state.plagueSamples||[])].filter(s=>contextMatches(s,now)&&stages.has(String(s.key)))
    .sort((a,b)=>b.at-a.at)[0];
  const reference=current||stages.get(String(lastPlague?.key));
  const sameDifficulty=target.family==='plague';
  if(sameDifficulty) {
    for(const r of rows)if(r.difficulty!==reference?.difficulty)r.basis+=' · 最低品质不同，仅作来源参考';
    rows.sort((a,b)=>Number(b.difficulty===reference?.difficulty)-Number(a.difficulty===reference?.difficulty)||
      Number(b.qualified)-Number(a.qualified)||(b.plaguePerHour??-1)-(a.plaguePerHour??-1));
  }
  const relevant=rows.filter(r=>!sameDifficulty||r.difficulty===reference?.difficulty);
  const eligible=relevant.filter(r=>r.qualified),best=eligible[0];
  const records=currentRuns.map(r=>({...r,route:route(r.key),result:r.result==='success'?'通关':'失败',
    source:'实时结算边界',basis:'含重整及等待；±值为边界采样误差'}));
  for(const r of state.laps.filter(r=>isPlague(r.key)&&contextMatches(r,now)&&r.runs===1&&r.fails===0)) {
    if(currentRuns.some(l=>l.key===String(r.key)&&Date.parse(l.startedAt)<=r.at&&Date.parse(l.endedAt)>=r.at-r.dt*1000)) continue;
    records.push({route:route(r.key),startedAt:new Date(r.at-r.dt*1000).toISOString(),endedAt:new Date(r.at).toISOString(),
      result:'通关',seconds:r.dt,uncertaintySeconds:null,source:'存档边界',basis:'历史记录；保存延迟未知，不作秒级精确计时'});
  }
  records.sort((a,b)=>Date.parse(b.endedAt)-Date.parse(a.endedAt));
  const notes=[
    '按“'+target.label+'”比较入场期间效率。真实掉箱增量÷同图游戏时间，包含失败和等待；冷却影响已经反映在实测掉箱速度中。',
    target.family==='box'?'采样折算/轮=存档区间宝箱增量÷结算次数，边界未逐轮对齐，不是每轮实际掉落记录。':
      '收益指数=每小时实测普通/关底宝箱数×对应基础箱池的目标权重占比×100；不把面板增幅当绝对掉率，也不重复乘强度加成。DLC、活动分支及服务器实际开箱规则尚未核实，指数用于参考，不是实际道具数。每轮为采样折算，非逐轮掉落。',
    '实时每250毫秒检查结算计数，记录结算到下一次结算的完整轮次及误差；中途启动、漏读、换图或配置变化的残缺轮次不计入。完整记录均值仅代表已记录轮次，跨图失败可能未留完整计时；表内通关/失败取掉箱采样区间，收益排名不由完整轮时反推。存档边界记录单独标注。',
    '至少同配置3轮且10分钟掉箱实测后列入推荐。'+(eligible.length===1?'仅一关达标，尚不能断言全强度最优。':best?'当前最佳仅限'+(sameDifficulty?'本难度':'可比较的')+'已测强度。':'仍需积累可比较样本。'),
    '普通箱/关底箱表内掉落冷却为240/360秒，均非开箱间隔。污染度额度、恢复速度和入口等待无法从常规存档还原，持续刷取效率暂不计算。'
  ];
  if(target.scope) notes.push(target.scope);
  if(sameDifficulty)notes.push(reference?'污染物目标当前按最近采集的'+reference.difficultyLabel+'难度比较。':'请先进入要比较的瘟疫难度采样。');
  if(current && best){
    const neighbors=[current.intensity-1,current.intensity+1].filter(n=>n>=1&&n<=20)
      .map(n=>data.stages.find(s=>s.difficulty===current.difficulty&&s.intensity===n)).filter(Boolean)
      .filter(s=>!rows.find(r=>r.key===String(s.key))?.qualified);
    if(neighbors.length) notes.push('建议补测相邻强度 '+neighbors.map(s=>s.intensity).join('、')+'，保持队伍与配置不变，再比较目标收益。');
  }
  return {...empty,rows,plagueTargets:targets.map(t=>({key:t.key,label:t.label})),selectedPlagueTarget:target.key,
    plagueRateLabel:target.family==='box'?'实测宝箱/时':'目标收益指数/时',plagueRuns:records.slice(0,100),farmStageKey:best?.key??null,
    xpPick:best?best.route+(eligible.length===1?'（仅一关达标）':''):current?'正在采集 '+route(now.stageKey):'进入瘟疫之地采样',
    goldPick:'持续效率待污染度数据',note:notes.join('\n')};
}

module.exports={isPlague,readLiveRuns,boxShare,boxObservations,plaguePlan};
