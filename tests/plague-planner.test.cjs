'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {plaguePlan,boxObservations,readLiveRuns,boxShare}=require('../plague-planner.cjs');
const now={accountId:'a',buildId:'b',version:'1.3.2',stageKey:201409,loadout:{unlockedPetKeys:[]}};
const sample=(overrides={})=>({account:'a',build:'b',version:'1.3.2',petPool:'',key:201409,at:1000000,
 dt:600,runs:3,fails:0,plagueBoxes:{0:6,1:4,2:2},...overrides});
const state=(samples=[sample()])=>({current:now,samples,laps:[]});
const box=(n=10)=>({unknownRewardGroups:[],weightGroups:[{heroKeyCondition:0,eventKey:null,totalWeight:100,targetWeights:{'gear:IMMORTAL':n}},
 {heroKeyCondition:501,eventKey:null,totalWeight:1000,targetWeights:{'gear:IMMORTAL':1000}}]});
const stage=(key='201409',difficulty='TORMENT')=>({key,difficulty,difficultyLabel:'折磨',intensity:9,
 normalBox:box(10),bossBox:box(20),boosts:{'gear:IMMORTAL':{kind:'increase',percent:219}}});
const data={gameVersion:'1.3.2',targets:[{key:'gear:IMMORTAL',label:'不朽装备',family:'gear'}],stages:[stage()]};

test('loot score uses observed chest throughput and does not multiply the tooltip bonus twice',()=>{
 const r=plaguePlan(state(),data,[],[],'gear:IMMORTAL');
 assert.equal(r.rows[0].plaguePerHour,480);assert.equal(r.rows[0].plagueMultiplier,3.19);
 assert.equal(r.rows[0].plaguePerCycle,80/3);assert.match(r.note,/非实际|不是实际/);
 assert.equal(boxShare(box(),'gear:IMMORTAL'),0.1);
});
test('actual chest rate includes failure time and zero-chest observations',()=>{
 const s=state([sample({runs:1,fails:2}),sample({at:1600000,plagueBoxes:{0:0,1:0,2:0}})]);
 const r=plaguePlan(s,data,[],[],'box:all');
 assert.equal(r.rows[0].plaguePerHour,18);assert.equal(r.rows[0].plaguePerCycle,1);
});
test('unknown old totals and another build cannot qualify for loot ranking',()=>{
 const r=plaguePlan(state([sample({plagueBoxes:null}),sample({build:'old'})]),data,[],[],'box:all');
 assert.equal(r.farmStageKey,null);assert.equal(r.rows[0].plaguePerHour,null);
});
test('missing failure counts never become zero failures or a per-cycle yield',()=>{
 const r=plaguePlan(state([sample({fails:null})]),data,[],[],'box:all');
 assert.equal(r.rows[0].fails,null);assert.equal(r.rows[0].plaguePerCycle,null);
 assert.equal(r.rows[0].plaguePerHour,36);
});
test('recovered backup observations do not double count later history copies',()=>{
 const old=sample(), fresh=sample({at:1600000});
 const s={...state([old,fresh]),plagueSamples:[old]};
 assert.equal(boxObservations(s).get('201409').seconds,1200);
});
test('counter rollback or unattributed box categories invalidate the interval',()=>{
 assert.equal(boxObservations(state([sample({plagueBoxes:{0:6,1:null,2:2}})])).size,0);
 assert.equal(boxObservations(state([sample({plagueBoxes:{0:7,1:4,2:2}})])).size,0);
});
test('another account backup cannot hide valid observations, including earlier non-overlapping samples',()=>{
 const s={...state([sample()]),plagueSamples:[sample({account:'other',at:2000000})]};
 assert.equal(boxObservations(s).get('201409').seconds,600);
 s.plagueSamples=[sample({at:2000000})];
 assert.equal(boxObservations(s).get('201409').seconds,1200);
});
test('pollution quality remains separated by the last sampled difficulty after leaving the area',()=>{
 const d=structuredClone(data);d.targets=[{key:'plague:relic',family:'plague',label:'遗物'}];
 d.stages=[stage(),stage('201209','NIGHTMARE')];
 for(const st of d.stages)for(const box of [st.normalBox,st.bossBox])box.weightGroups[0].targetWeights['plague:relic']=50;
 const s=state([sample(),sample({key:201209,at:400000,plagueBoxes:{0:60,1:40,2:20}})]);
 s.current={...now,stageKey:4101};
 const r=plaguePlan(s,d,[],[],'plague:relic');
 assert.equal(r.farmStageKey,'201409');assert.equal(r.rows[0].key,'201409');
});
test('same-grade equipment and box goals can compare difficulty while unmeasured routes never win',()=>{
 const d={...data,stages:[stage(),stage('201309','HELL'),stage('201410')]};
 const s=state([sample(),sample({key:201309,plagueBoxes:{0:60,1:40,2:20}})]);
 const r=plaguePlan(s,d,[],[],'box:all');assert.equal(r.farmStageKey,'201309');
 assert.equal(r.rows.find(x=>x.key==='201410').plaguePerHour,null);
});
test('live rounds retain individual duration and uncertainty separate from save timing',()=>{
 const run={...sample(),key:'201409',seconds:120.2,uncertaintySeconds:0.3,result:'success',startedAt:'2026-11-29T01:00:00Z',endedAt:'2026-11-29T01:02:00.2Z'};
 const r=plaguePlan(state(),data,[{key:'201409',seconds:250,runs:3}], [run],'box:all');
 assert.equal(r.rows[0].seconds,120.2);assert.match(r.rows[0].plagueTiming,/±0.30/);
 assert.equal(r.plagueRuns[0].source,'实时结算边界');assert.equal(r.plagueRuns[0].uncertaintySeconds,0.3);
});
test('journal reader rejects partial tails, invalid measurements and duplicate records',t=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tbh-journal-test-')),file=path.join(directory,'runs.jsonl');
 t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(directory);});
 const run={...sample(),schema:1,id:'id',key:'201409',source:'live-boundary',seconds:120,uncertaintySeconds:0.3,
 result:'success',startedAt:'2026-11-29T01:00:00Z',endedAt:'2026-11-29T01:02:00Z'};
 fs.writeFileSync(file,[run,run,{...run,id:'bad',seconds:-1}].map(JSON.stringify).join('\n')+'\n{"partial":');
 assert.equal(readLiveRuns(file).length,1);
});
