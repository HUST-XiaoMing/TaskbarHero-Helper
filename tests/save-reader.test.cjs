'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {readSave} = require('../save-reader.cjs');
const {interval} = require('../planner.cjs');

function fixtureReader(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tbh-save-reader-test-'));
  const files = [];
  t.after(() => {
    for (const file of files) fs.unlinkSync(file);
    fs.rmdirSync(directory);
  });
  return (runes, overrides = {}) => {
    const player = {
      commonSaveData:{arrangedHeroKey:[101], ArrangedPetKey:0, version:'1.3.2',
        currentStageKey:1101, currentStageWave:0, playTime:100},
      heroSaveDatas:[{heroKey:101, HeroLevel:5, HeroExp:1000, equippedItemIds:[], equippedSKillKey:[]}],
      attributeSaveDatas:[], PetSaveData:[], itemSaveDatas:[],
      aggregateSaveDatas:[{Type:13,SubKey:1101,Value:5},{Type:14,SubKey:0,Value:0}],
      ...overrides
    };
    if (runes !== undefined) player.RuneSaveData = runes;
    const envelope = JSON.stringify({PlayerSaveData:{value:JSON.stringify(player)},
      AccountSaveData:{value:JSON.stringify({playerId:'synthetic-test-player'})}});
    const iv = Buffer.alloc(16, 37);
    const key = crypto.pbkdf2Sync('emuMqG3bLYJ938ZDCfieWJ', iv, 100, 16, 'sha1');
    const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
    const file = path.join(directory, `fixture-${files.length}.es3`);
    fs.writeFileSync(file, Buffer.concat([iv, cipher.update(envelope, 'utf8'), cipher.final()]));
    files.push(file);
    return readSave(file);
  };
}

test('missing rune records remain unknown and differ from an explicit unlearned list', t => {
  const read = fixtureReader(t);
  const missing = read(undefined);
  const absent = read(null);
  const empty = read([]);
  assert.equal(missing.loadout.runes, null);
  assert.equal(absent.loadout.runes, null);
  assert.deepEqual(empty.loadout.runes, []);
  assert.equal(missing.buildId, absent.buildId);
  assert.notEqual(missing.buildId, empty.buildId);
});

test('level zero runes are excluded without changing the configuration', t => {
  const read = fixtureReader(t);
  const empty = read([]);
  const zero = read([{RuneKey:1171,Level:0}]);
  assert.deepEqual(zero.loadout.runes, []);
  assert.equal(zero.buildId, empty.buildId);
});

test('learning another node or upgrading a rune changes the configuration', t => {
  const read = fixtureReader(t);
  const first = read([{RuneKey:1171,Level:1}]);
  const second = read([{RuneKey:1171,Level:1},{RuneKey:1242,Level:1}]);
  assert.deepEqual(second.loadout.runes, [{key:1171,level:1},{key:1242,level:1}]);
  assert.notEqual(first.buildId, second.buildId);
  // A synthetic multi-level node checks upgrades independently of the local rune catalog.
  const before = read([{RuneKey:1001,Level:1}]);
  const after = read([{RuneKey:1001,Level:2}]);
  assert.deepEqual(after.loadout.runes, [{key:1001,level:2}]);
  assert.notEqual(before.buildId, after.buildId);
});

test('rune order does not change the build and valid historical fingerprints stay compatible', t => {
  const read = fixtureReader(t);
  const rows = [{RuneKey:1171,Level:1},{RuneKey:1242,Level:1}];
  assert.equal(read(rows).buildId, read([...rows].reverse()).buildId);
  const legacyValues = ['build-v1', [[101,5,[],[]]], 0, [[1171,1]], [], []];
  const legacyId = crypto.createHash('sha256').update(JSON.stringify(legacyValues)).digest('hex').slice(0,32);
  assert.equal(read([rows[0]]).buildId, legacyId);
});

test('interval rejects learning a rune or transitioning between unknown and known rune records', t => {
  const read = fixtureReader(t);
  const empty = read([]);
  const learned = read([{RuneKey:1171,Level:1}]);
  const unknown = read(undefined);
  const start = {...empty, savedAt:'2026-11-14T00:00:00Z', playSeconds:100};
  const end = snapshot => ({...snapshot, savedAt:'2026-11-14T00:01:00Z', playSeconds:160});
  assert.notEqual(interval(start,end(empty)), null);
  assert.equal(interval(start,end(learned)), null);
  assert.equal(interval(start,end(unknown)), null);
  assert.equal(interval({...start,buildId:unknown.buildId},end(empty)), null);
});
