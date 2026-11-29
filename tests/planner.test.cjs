'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {interval, byRoute} = require('../planner.cjs');

function snapshot(overrides = {}) {
  return {
    accountId:'account', buildId:'build', version:'1.3.2', stageKey:1101,
    savedAt:'2026-11-14T00:00:00Z', playSeconds:100, stageCounter:5, totalFails:0, stageFails:0,
    stageWave:0, allStageCounters:{1101:5}, party:[{key:101,level:5,exp:1000}],
    loadout:{unlockedPetKeys:[]}, goldEarned:1000, goldSource1:900, monsterKills:{10011:50},
    ...overrides
  };
}

function stateWith(samples, laps = []) {
  return {
    current:snapshot(),
    samples:samples.map(s => ({account:'account',build:'build',version:'1.3.2',petPool:'',
      key:1101,dt:60,runs:1,fails:0,xp:{101:50},...s})),
    laps:laps.map(l => ({account:'account',build:'build',version:'1.3.2',petPool:'',
      key:1101,dt:60,runs:1,fails:0,...l}))
  };
}

test('selling or claiming extra gold does not increase the kill-gold rate', () => {
  const a = snapshot();
  const b = snapshot({savedAt:'2026-11-14T00:01:00Z',playSeconds:160,goldEarned:501000,goldSource1:1000});
  const sample = interval(a,b);
  assert.equal(sample.gold,500000);
  assert.equal(sample.combatGold,100);
  const row = byRoute(stateWith([sample]),a.party[0])[0];
  assert.equal(row.gold,6000);
});

test('old total-gold rows cannot provide combat-gold observations or qualification runs', () => {
  const state = stateWith([{gold:50000,runs:10},{gold:40,combatGold:0,runs:1}]);
  const row = byRoute(state,state.current.party[0])[0];
  assert.equal(row.gold,0);
  assert.equal(row.goldSeconds,60);
  assert.equal(row.goldRuns,1);
  const old = stateWith([{gold:50000,runs:10}]);
  assert.equal(byRoute(old,old.current.party[0])[0].gold,null);
});

test('failed attempts remain in farming time even with three fast successful laps', () => {
  const state = stateWith([{dt:480,runs:3,fails:2}],[
    {dt:60},{dt:60},{dt:60},{dt:300,runs:1,fails:2}
  ]);
  const row = byRoute(state,state.current.party[0])[0];
  assert.equal(row.cleanSeconds,60);
  assert.ok(row.seconds >= 120);
  assert.equal(row.xp,375);
});

test('pet measurement includes the failed cycles with valid kill counters only', () => {
  const state = stateWith([
    {dt:180,runs:0,fails:3,kills:{10011:90}},
    {dt:60,runs:1,fails:7,kills:null}
  ]);
  const row = byRoute(state,state.current.party[0])[0];
  assert.equal(row.killSeconds,180);
  assert.equal(row.killRuns,0);
  assert.equal(row.killFails,3);
  assert.equal(row.kills[10011],90);
});

test('a counter rollback or unknown combat counter cannot become a zero-gold interval', () => {
  const b = snapshot({savedAt:'2026-11-14T00:01:00Z',playSeconds:160,goldSource1:800});
  assert.equal(interval(snapshot(),b).combatGold,null);
  assert.equal(interval(snapshot({goldSource1:null}),b).combatGold,null);
});
