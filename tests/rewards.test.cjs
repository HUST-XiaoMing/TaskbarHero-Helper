'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {applyGear, effectiveStage, summarizeGear} = require('../gear-model.cjs');

const stage = {
  key:'4101', type:'NORMAL', level:78, waves:3, monstersPerWave:2,
  enemyCountEstimate:6, mobWeights:{101:1}, bossKey:'201',
  bossMultipliers:{BossExpMultiplier:6000, BossGoldMultiplier:3000, BossHpMultiplier:6000},
  xpEstimate:210, goldEstimate:2111, hpEstimate:1269747
};
const data = {
  gameVersion:'1.3.2',
  monsters:{
    101:{RewardExp:10, RewardGold:1, MaxLife:10},
    201:{RewardExp:25, RewardGold:25, MaxLife:75}
  },
  levelMultipliers:{78:{MonsterExpMultiplier:1000, MonsterGoldMultiplier:26060, MonsterHpMultiplier:248970}}
};
const gear = {
  modeled:true, waveCountReduction:1, waveMonsterAmount:0,
  normalXpFlat:3, bossXpFlat:18081, xpMultiplier:2.8,
  normalGoldFlat:8, bossGoldFlat:18186, accountGoldPermille:1850
};

test('wave reduction changes the monster count and is idempotent', () => {
  const original = structuredClone(stage);
  const adjusted = effectiveStage(stage,gear,data);
  assert.equal(adjusted.waves,2);
  assert.equal(adjusted.enemyCountEstimate,4);
  assert.equal(adjusted.xpEstimate,190);
  assert.equal(adjusted.hpEstimate,(40 + 75 * 6) * 248970 / 100);
  assert.deepEqual(effectiveStage(adjusted,gear,data),adjusted);
  assert.deepEqual(stage,original);
  assert.deepEqual(applyGear(adjusted,0.5,gear,data),applyGear(stage,0.5,gear,data));
});

test('old gear without wave fields preserves the unmodified stage', () => {
  const adjusted = effectiveStage(stage,{},data);
  assert.equal(adjusted.waves,stage.waves);
  assert.equal(adjusted.enemyCountEstimate,stage.enemyCountEstimate);
  assert.equal(adjusted.hpEstimate,stage.hpEstimate);
  assert.equal(adjusted.xpEstimate,stage.xpEstimate);
  assert.equal(adjusted.goldEstimate,stage.goldEstimate);
});

test('zero modifiers preserve fallback estimates across versions and repeated calls', () => {
  const otherVersion = {...data,gameVersion:'1.4.0'};
  const unsupportedGear = {modeled:false};
  const first = effectiveStage(stage,unsupportedGear,otherVersion);
  assert.deepEqual(effectiveStage(first,unsupportedGear,otherVersion),first);
  assert.deepEqual(applyGear(first,0.5,unsupportedGear,otherVersion),{
    xpPerClear:stage.xpEstimate * 0.5, goldPerClear:stage.goldEstimate, modeled:false
  });
});

test('zero modifiers preserve special-stage estimates on repeated calls', () => {
  const special = {...stage,type:'EVENT'};
  const first = effectiveStage(special,{},data);
  assert.deepEqual(effectiveStage(first,{},data),first);
  assert.equal(first.encountersKnown,true);
  assert.deepEqual(applyGear(first,1,{modeled:false},data),{
    xpPerClear:special.xpEstimate, goldPerClear:special.goldEstimate, modeled:false
  });
});

test('unverified encounter modifiers return unknown estimates', () => {
  const cases = [
    [stage,{waveCountReduction:-1},data],
    [stage,{waveCountReduction:3},data],
    [stage,{waveCountReduction:0.5},data],
    [stage,{waveMonsterAmount:1},data],
    [{...stage,type:'EVENT'},gear,data],
    [stage,gear,{...data,gameVersion:'1.4.0'}]
  ];
  for (const args of cases) {
    const adjusted = effectiveStage(...args);
    assert.equal(adjusted.encountersKnown,false);
    assert.equal(adjusted.enemyCountEstimate,null);
    assert.equal(adjusted.hpEstimate,null);
    assert.equal(adjusted.xpEstimate,null);
    assert.equal(adjusted.goldEstimate,null);
  }
});

test('XP applies level penalty to base rewards then adds flats before the XP multiplier', () => {
  const reward = applyGear(stage,0.5,gear,data);
  const normalXp = (10 * 0.5 + 3) * 2.8;
  const bossXp = (25 * 6 * 0.5 + 18081) * 2.8;
  assert.ok(Math.abs(reward.xpPerClear - (4 * normalXp + bossXp)) < 1e-8);
});

test('boss gold truncates the level reward before its multiplier', () => {
  // The observed Lv78 boss award is floor(25 * 26.06) * 3 = 1953.
  const bossGold = 1953 + Math.floor(1953 * 1.85) + 18186;
  const normalGold = 26 + Math.floor(26 * 1.85) + 8;
  assert.equal(applyGear(stage,1,gear,data).goldPerClear,4 * normalGold + bossGold);
});

test('missing monster slots retain their original weight', () => {
  const missing = {...stage,mobWeights:{101:1,999:1}};
  const adjusted = effectiveStage(missing,gear,data);
  assert.equal(adjusted.xpEstimate,20 + 25 * 6);
  assert.equal(adjusted.enemyCountEstimate,4);
  const reward = applyGear(missing,1,gear,data);
  assert.equal(reward.goldPerClear,2 * (26 + 48 + 8) + 1953 + 3613 + 18186);
});

test('learned wave reduction rune levels are accumulated', () => {
  const snapshot = {version:'1.3.2',party:[{key:101,equipment:[]}],
    loadout:{runes:[{key:1171,level:2}],unlockedPetKeys:[]}};
  const catalog = {...data,runes:{1171:{levels:{
    1:{stat:'WaveCountReduction',value:1},2:{stat:'WaveCountReduction',value:1}
  }}}};
  const result = summarizeGear(snapshot,101,catalog);
  assert.equal(result.waveCountReduction,2);
  assert.equal(result.incomplete,false);
});

test('separate shortening rune nodes are read from the current learned list', () => {
  const definition = {name:'缩短符文',levels:{1:{stat:'WaveCountReduction',value:1}}};
  const catalog = {...data,runes:{1171:definition,1242:definition,1301:definition}};
  const snapshot = {version:'1.3.2',party:[{key:101,equipment:[]}],
    loadout:{runes:[],unlockedPetKeys:[]}};
  const regular = {...stage,waves:29,enemyCountEstimate:58};
  for (const key of [null,1171,1242,1301]) {
    if (key) snapshot.loadout.runes.push({key,level:1});
    const gear = summarizeGear(snapshot,101,catalog);
    assert.equal(gear.runesKnown,true);
    assert.equal(gear.waveCountReduction,snapshot.loadout.runes.length);
    assert.deepEqual(gear.runes.map(r => [r.key,r.level,r.name,r.known]),
      snapshot.loadout.runes.map(r => [r.key,1,'缩短符文',true]));
    assert.equal(effectiveStage(regular,gear,catalog).waves,29 - snapshot.loadout.runes.length);
  }
});

test('missing or unmatched rune records cannot be interpreted as zero reduction', () => {
  const snapshot = {version:'1.3.2',party:[{key:101,equipment:[]}],loadout:{unlockedPetKeys:[]}};
  for (const runes of [null,[{key:999,level:1}],[{key:1171,level:2}]]) {
    snapshot.loadout.runes = runes;
    const catalog = {...data,runes:{1171:{name:'缩短符文',levels:{1:{stat:'WaveCountReduction',value:1}}}}};
    const gear = summarizeGear(snapshot,101,catalog);
    assert.equal(gear.runesKnown,false);
    assert.equal(effectiveStage(stage,gear,catalog).encountersKnown,false);
    assert.equal(applyGear(stage,1,gear,catalog).xpPerClear,null);
  }
});
