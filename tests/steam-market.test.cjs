'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createMarketService,APP_ID} = require('../steam-market.cjs');

function response(payload,status = 200,headers = {}) {
  return {ok:status >= 200 && status < 300,status,headers:{get:key => headers[key] ?? null},
    text:async () => typeof payload === 'string' ? payload : JSON.stringify(payload)};
}
function fixture(replies,overrides = {}) {
  let clock = Date.parse('2026-11-29T10:00:00Z');
  const calls = [],waits = [];
  const options = {cacheDir:null,now:() => clock,sleep:async ms => {waits.push(ms);clock+=ms;},
    fetchImpl:async (url,init) => {calls.push({url,init,time:clock});return replies.shift();},...overrides};
  return {service:createMarketService(options),calls,waits,options,advance:ms => {clock+=ms;}};
}
function candidate(name,hash = name,appid = APP_ID,more = {}) {
  return {name,hash_name:hash,sell_listings:12,
    asset_description:{appid,marketable:1,market_name:name,market_hash_name:hash},...more};
}
const quote = () => response({success:true,lowest_price:'¥ 0.28',median_price:'¥ 0.29',volume:'4,259'});

test('quotes preserve lowest listing and median as distinct CNY values',async () => {
  const f=fixture([quote()]); const r=await f.service.quote('Contaminated Soulstone - Torment');
  assert.equal(r.ok,true); assert.equal(r.lowestPriceValue,.28);assert.equal(r.medianPriceValue,.29);
  assert.equal(r.lowestPrice,'¥ 0.28'); assert.equal(r.volume,'4,259');assert.equal(r.listingCount,null);
  assert.equal(r.priceKind,'lowest-listing'); assert.equal(r.currency,'CNY');assert.equal(r.confidence,'exact');
  const url=new URL(f.calls[0].url); assert.equal(url.hostname,'steamcommunity.com');
  assert.equal(url.searchParams.get('appid'),String(APP_ID));assert.equal(url.searchParams.get('currency'),'23');
  assert.equal(f.calls[0].init.credentials,'omit');assert.equal(f.calls[0].init.redirect,'error');
});

test('fresh quotes are cached and expired quotes are requested again',async () => {
  const f=fixture([quote(),quote()],{quoteTtlMs:60000});
  const first=await f.service.quote('Exact'); f.advance(5000);const second=await f.service.quote('Exact');
  assert.equal(second.cached,true);assert.equal(second.observedAt,first.observedAt);assert.equal(f.calls.length,1);
  f.advance(60001); const third=await f.service.quote('Exact');assert.equal(third.cached,false);assert.equal(f.calls.length,2);
});

test('a new service process can reuse persisted public price cache',async t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'tbh-market-test-'));
  t.after(() => {for(const name of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory,name));fs.rmdirSync(directory);});
  const f=fixture([quote()],{cacheDir:directory});await f.service.quote('Exact');
  const second=createMarketService(f.options);const result=await second.quote('Exact');
  assert.equal(result.cached,true);assert.equal(f.calls.length,1);
});

test('distinct requests are serialized with a minimum request interval',async () => {
  const f=fixture([quote(),quote()]);
  await Promise.all([f.service.quote('First'),f.service.quote('Second')]);
  assert.deepEqual(f.waits,[10000]);assert.equal(f.calls[1].time-f.calls[0].time,10000);
});

test('429 creates a backoff and sends no request during the block',async () => {
  const f=fixture([response({},429,{'retry-after':'120'}),quote()]);
  const first=await f.service.quote('Exact');assert.equal(first.status,'rate-limited');assert.equal(first.retryAfterSeconds,120);
  const blocked=await f.service.search('Another');assert.equal(blocked.status,'rate-limited');assert.equal(f.calls.length,1);
  f.advance(120001);assert.equal((await f.service.quote('Exact')).ok,true);assert.equal(f.calls.length,2);
});

test('invalid names and unsupported currencies never reach the network',async () => {
  const f=fixture([]);
  for(const name of ['',null,3,'a\nb','x'.repeat(201)]) assert.equal((await f.service.quote(name)).status,'invalid-input');
  assert.equal((await f.service.quote('Exact',{currency:1})).status,'invalid-input');assert.equal(f.calls.length,0);
});

test('market names are encoded into fixed-host URLs and query values',async () => {
  const f=fixture([quote()]);const name='../name?appid=730&x=<x>';
  const r=await f.service.quote(name);const url=new URL(f.calls[0].url);
  assert.equal(url.searchParams.get('market_hash_name'),name);assert.equal(url.searchParams.get('appid'),String(APP_ID));
  assert.equal(new URL(r.marketUrl).hostname,'steamcommunity.com');assert.ok(r.marketUrl.includes('%2F'));
});

test('a unique localized display name stays a candidate without using search prices',async () => {
  const f=fixture([response({success:true,total_count:2,results:[candidate('污染灵魂石','Contaminated Soulstone'),candidate('其他','Other')]})]);
  const r=await f.service.search('污染灵魂石');
  assert.equal(r.exactMatch,null);assert.equal(r.confidence,'candidates');
  assert.equal(r.lowestPrice,null);assert.equal(r.candidates[0].listingCount,12);
  const u=new URL(f.calls[0].url);assert.equal(u.searchParams.get('start'),'0');assert.equal(u.searchParams.get('count'),'10');
});

test('missing total count never promotes a different market variant to an exact match',async()=>{
  const f=fixture([response({success:true,results:[candidate('Eternal Sword (Celestial)','Eternal Sword (Celestial) C')]})]);
  const r=await f.service.search('Eternal Sword (Celestial)');assert.equal(r.exactMatch,null);assert.equal(r.hasMore,true);
});

test('ambiguous localized names and approximate first results require selection',async () => {
  const f=fixture([
    response({success:true,total_count:2,results:[candidate('宝箱','Chest A'),candidate('宝箱','Chest B')]}),
    response({success:true,total_count:1,results:[candidate('宝箱（传奇）','Legendary Chest')]})
  ]);
  const ambiguous=await f.service.search('宝箱');assert.equal(ambiguous.exactMatch,null);assert.equal(ambiguous.status,'candidates');
  const approximate=await f.service.search('宝箱普通');assert.equal(approximate.exactMatch,null);assert.equal(approximate.confidence,'candidates');
});

test('a localized first-page match is not assumed globally unique',async () => {
  const f=fixture([response({success:true,total_count:200,results:[candidate('宝箱','Chest A')]}),
    response({success:true,total_count:200,results:[candidate('宝箱','Chest A')]})]);
  assert.equal((await f.service.search('宝箱')).exactMatch,null);
  assert.equal((await f.service.search('Chest A')).exactMatch.marketHashName,'Chest A');
  assert.equal(f.calls.length,2); // There is never an automatic second result page.
});

test('wrong app IDs, nonmarketable entries and conflicting hash identifiers are rejected',async () => {
  const bad=candidate('Wrong','Wrong');bad.asset_description.marketable=0;
  const mismatch=candidate('Mismatch','Canonical');mismatch.hash_name='Different';
  const f=fixture([response({success:true,total_count:4,results:[candidate('Other game','Other',730),bad,mismatch,candidate('Good')]})]);
  const r=await f.service.search('Good');assert.deepEqual(r.candidates.map(x=>x.name),['Good']);
});

test('missing or non-CNY prices cannot silently become zero or yuan estimates',async () => {
  const f=fixture([response({success:false}),response({success:true}),response({success:true,lowest_price:'$0.05'}),
    response({success:true,lowest_price:'¥ 0.00'})]);
  assert.equal((await f.service.quote('Missing')).status,'no-price');
  assert.equal((await f.service.quote('Empty')).confidence,'none');
  const mismatch=await f.service.quote('USD');assert.equal(mismatch.status,'currency-mismatch');assert.equal(mismatch.lowestPriceValue,null);
  assert.equal((await f.service.quote('Zero')).lowestPriceValue,0);
});

test('HTTP errors and HTML challenge responses remain unavailable rather than missing items',async () => {
  const f=fixture([response({},404),response('<html>challenge</html>')]);
  const unavailable=await f.service.search('Exact');assert.equal(unavailable.status,'unavailable');assert.equal(unavailable.httpStatus,404);
  assert.ok(unavailable.marketUrl.startsWith('https://steamcommunity.com/market/search?'));
  assert.equal((await f.service.quote('Exact')).status,'invalid-response');
});

test('an aborted public request is reported as timeout without a price',async () => {
  const f=fixture([],{timeoutMs:5,fetchImpl:async (url,init) => new Promise((resolve,reject) =>
    init.signal.addEventListener('abort',() => reject(new Error('aborted')),{once:true}))});
  const r=await f.service.quote('Exact');assert.equal(r.status,'timeout');assert.equal(r.lowestPrice,null);
});
