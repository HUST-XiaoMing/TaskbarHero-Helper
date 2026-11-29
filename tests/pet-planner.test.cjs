'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { petPlan } = require('../pet-planner.cjs');

function fixture() {
  const pet = {name:'测试宠物', unlock:{type:'KillMonster', monsterKey:9, monsterName:'目标怪', requiredKills:500}};
  const stage = {key:'1101', type:'NORMAL', difficultyLabel:'普通', label:'1-1', name:'测试关',
    mobWeights:{9:1, 8:1}, bossKey:8, enemyCountEstimate:100};
  return {
    data:{petUnlockSchema:1, pets:{1:pet}, petEvents:{}},
    stages:new Map([['1101',stage]]),
    adjusted:new Map([['1101',{...stage, enemyCountEstimate:80, encountersKnown:true}]]),
    now:{stageKey:1101, allStageCounters:{1101:5}, loadout:{unlockedPetKeys:[]}, monsterKills:{9:100}},
    observed:[], projected:[{key:'1101', seconds:100, basis:'计时模型'}]
  };
}

function plan(f, adjusted = f.adjusted) {
  return petPlan(f.now,f.data,f.stages,f.observed,f.projected,'1',() => '普通 1-1',3,120,0,adjusted);
}

function sample(overrides = {}) {
  return {key:'1101', killRuns:0, killFails:3, killSeconds:120, kills:{9:30},
    knownFails:3, runs:0, seconds:150, ...overrides};
}

test('effective wave counts change modeled target counts and hourly rate', () => {
  const result = plan(fixture());
  assert.equal(result.rows[0].targetPerClear,40);
  assert.equal(result.rows[0].targetPerHour,1440);
  assert.equal(result.petPickKey,'1101');
  assert.match(result.note,/有效波数/);
});

test('completed failure cycles can establish actual pet farming efficiency', () => {
  const f = fixture();
  f.observed = [sample()];
  const result = plan(f);
  assert.equal(result.rows[0].targetPerHour,900);
  assert.equal(result.petPickKey,'1101');
  assert.match(result.rows[0].basis,/含 3 次失败/);
});

test('insufficient observations and repeated failures cannot establish a modeled recommendation', () => {
  const f = fixture();
  f.observed = [sample({killSeconds:119.99})];
  const result = plan(f);
  assert.equal(result.petPickKey,null);
  assert.equal(result.rows[0].availabilityRank,1);
});

test('older success-only observations remain eligible', () => {
  const f = fixture();
  f.observed = [sample({killRuns:3, killFails:undefined, knownFails:0, runs:3})];
  assert.equal(plan(f).rows[0].targetPerHour,900);
  assert.equal(plan(f).petPickKey,'1101');
});

test('completed kill objective prompts unlock and stops further farming recommendation', () => {
  const f = fixture();
  f.now.monsterKills[9] = 500;
  const result = plan(f);
  assert.equal(result.petPickKey,null);
  assert.equal(result.xpPick,'击杀目标已完成');
  assert.match(result.note,/游戏宠物界面解锁/);
});

test('unknown ownership does not assert that the pet needs unlocking', () => {
  const f = fixture();
  f.now.monsterKills[9] = 500;
  f.now.loadout.unlockedPetKeys = null;
  assert.equal(plan(f).petPickKey,'1101');
});

test('caller without adjusted stages retains original count semantics', () => {
  const f = fixture();
  const result = petPlan(f.now,f.data,f.stages,[],f.projected,'1',() => '普通 1-1',3,120);
  assert.equal(result.rows[0].targetPerClear,50);
});

test('unknown count with matching boss keeps source row without inventing one kill', () => {
  const f = fixture();
  f.stages.get('1101').bossKey = 9;
  f.adjusted.set('1101',{...f.stages.get('1101'), encountersKnown:false, enemyCountEstimate:null});
  const result = plan(f);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].targetPerClear,null);
  assert.equal(result.rows[0].targetPerHour,null);
  assert.equal(result.petPickKey,null);
  assert.equal(result.rows[0].availabilityRank,1);
  assert.match(result.rows[0].basis,/当前波数效果待核实/);
});

test('unknown counts preserve qualified empirical efficiency and recommendation', () => {
  const f = fixture();
  f.adjusted.set('1101',{...f.stages.get('1101'), encountersKnown:false, enemyCountEstimate:null});
  f.observed = [sample()];
  const result = plan(f);
  assert.equal(result.rows[0].targetPerClear,null);
  assert.equal(result.rows[0].targetPerHour,900);
  assert.equal(result.petPickKey,'1101');
  assert.match(result.rows[0].basis,/击杀实测/);
  assert.match(result.rows[0].basis,/当前波数效果待核实/);
});

test('missing numeric count is also unknown and sorts behind usable models', () => {
  const f = fixture();
  const stage = {...f.stages.get('1101'), key:'1102'};
  f.stages.set('1102',stage);
  f.now.allStageCounters[1102] = 5;
  f.adjusted.set('1101',{...f.stages.get('1101'), enemyCountEstimate:null});
  f.adjusted.set('1102',stage);
  f.projected.push({key:'1102', seconds:100, basis:'计时模型'});
  const result = plan(f);
  assert.equal(result.rows.length,2);
  assert.equal(result.rows[0].key,'1102');
  assert.equal(result.rows[1].targetPerClear,null);
  assert.equal(result.petPickKey,'1102');
});

test('event sources survive unknown counts for both boss and non-boss pets', () => {
  for (const bossKey of [8,9]) {
    const f = fixture();
    const stage = {...f.stages.get('1101'), key:'2901', type:'EVENT', bossKey};
    f.stages = new Map([['2901',stage]]);
    f.adjusted = new Map([['2901',{...stage, encountersKnown:false, enemyCountEstimate:null}]]);
    f.data.pets[1].unlock.eventKey = 500;
    f.data.petEvents[500] = {enabled:true, startUtc:'1969-12-31T23:00:00Z', endUtc:'1970-01-01T01:00:00Z',
      stages:{2901:{name:'活动地图', unlockStageKey:2310, ticketKey:170101, ticketName:'活动门票', ticketAmount:1}}};
    f.now.allStageCounters[2310] = 1;
    f.now.storedItemQuantities = {170101:3};
    const result = plan(f);
    assert.equal(result.rows.length,1);
    assert.equal(result.rows[0].targetPerClear,null);
    assert.equal(result.rows[0].targetPerHour,null);
    assert.equal(result.petPickKey,null);
    assert.match(result.rows[0].route,/活动地图/);
    assert.match(result.rows[0].basis,/当前波数效果待核实/);
  }
});
