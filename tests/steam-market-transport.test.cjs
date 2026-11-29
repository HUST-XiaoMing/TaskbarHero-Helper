'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {createMarketFetch,validateRequest}=require('../steam-market-transport.cjs');
const {createMarketService}=require('../steam-market.cjs');
const url='https://steamcommunity.com/market/priceoverview/?appid=3678970&currency=23&market_hash_name=Contaminated+Soulstone+-+Torment';
function envelope(body='{"success":true}',status=200,headers={}){
 return JSON.stringify({status,headers,bodyBase64:Buffer.from(body).toString('base64')});
}
function fixture(replies){
 const calls=[];
 const fetch=createMarketFetch({platform:'win32',runtimes:[['python.exe',[]],['fallback.exe',[]]],
  execFile:(command,args,options,callback)=>{
   const call={command,args,options,input:null,killed:false};calls.push(call);
   const reply=replies.shift();
   const child={kill:()=>{call.killed=true;setImmediate(()=>callback(new Error('killed')));},
    stdin:{on:()=>{},end:input=>{call.input=JSON.parse(input);
     if(reply!==undefined)setImmediate(()=>reply instanceof Error?callback(reply):callback(null,reply));}}};
   return child;
  }});
 return {fetch,calls};
}

test('bridge uses hidden fixed script and passes no headers, cookies or shell commands',async()=>{
 const f=fixture([envelope()]);
 const r=await f.fetch(url,{method:'GET',credentials:'omit',headers:{Cookie:'never-forward',Authorization:'never-forward'}});
 assert.equal(r.status,200);assert.equal(await r.text(),'{"success":true}');
 const call=f.calls[0];assert.equal(call.options.windowsHide,true);assert.equal(call.options.shell,undefined);
 assert.ok(call.args.at(-1).endsWith('steam_market_transport.py'));
 assert.deepEqual(Object.keys(call.input).sort(),['timeoutMs','url']);
 assert.ok(call.input.timeoutMs>0&&call.input.timeoutMs<=10000);
 assert.equal(JSON.stringify(call).includes('never-forward'),false);
});

test('host, GET, endpoint, app and currency allowlists reject requests before launching Python',async()=>{
 const f=fixture([]);
 for(const value of [url.replace('steamcommunity.com','example.com'),url.replace('https:','http:'),
  url.replace('/market/priceoverview/','/market/buylisting/'),url+'&appid=3678970',url+'&extra=x',
  url.replace('3678970','730'),url.replace('currency=23','currency=1'),url.replace('https://','https://u:p@'),url+'#fragment'])
  await assert.rejects(f.fetch(value));
 await assert.rejects(f.fetch(url,{method:'POST'}));await assert.rejects(f.fetch(url,{body:'x'}));
 await assert.rejects(f.fetch(url,{credentials:'include'}));assert.equal(f.calls.length,0);
});

test('missing Python launcher can fall back but failed requests cannot issue another network attempt',async()=>{
 const absent=Object.assign(new Error('not installed'),{code:'ENOENT'});
 const f=fixture([absent,envelope()]);assert.equal((await f.fetch(url)).ok,true);assert.equal(f.calls.length,2);
 const failed=fixture([envelope('',503)]);assert.equal((await failed.fetch(url)).status,503);assert.equal(failed.calls.length,1);
 const broken=fixture([JSON.stringify({error:'unavailable'})]);await assert.rejects(broken.fetch(url));assert.equal(broken.calls.length,1);
});

test('429 and Retry-After reach the existing shared service backoff unchanged',async()=>{
 const f=fixture([envelope('',429,{'retry-after':'120','set-cookie':'never-expose'})]);
 const service=createMarketService({fetchImpl:f.fetch,cacheDir:null,minIntervalMs:0});
 const first=await service.quote('Contaminated Soulstone - Torment');assert.equal(first.status,'rate-limited');
 assert.equal(first.retryAfterSeconds,120);
 assert.equal((await service.search('another')).status,'rate-limited');assert.equal(f.calls.length,1);
});

test('aborting the service request kills its bridge process and does not retry',async()=>{
 const f=fixture([undefined]),controller=new AbortController();
 const pending=f.fetch(url,{signal:controller.signal});controller.abort();
 await assert.rejects(pending);assert.equal(f.calls[0].killed,true);assert.equal(f.calls.length,1);
});

test('malformed or oversized body envelopes cannot become price responses',async()=>{
 for(const value of ['not-json',JSON.stringify({status:200,bodyBase64:'!!!!'}),
  JSON.stringify({status:200,bodyBase64:'AA=A'}),envelope('x'.repeat(1024*1024+1))]){
  await assert.rejects(fixture([value]).fetch(url));
 }
});

test('strict search URL validation still accepts the service query contract',()=>{
 const search='https://steamcommunity.com/market/search/render/?'+new URLSearchParams({appid:'3678970',query:'Eternal Sword (Celestial)',
  start:'0',count:'10',norender:'1',search_descriptions:'0',sort_column:'default',sort_dir:'desc',l:'schinese'});
 assert.equal(validateRequest(search),search);
});
