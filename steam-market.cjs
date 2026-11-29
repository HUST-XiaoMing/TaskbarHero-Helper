'use strict';

// Public, read-only Community Market endpoints. Never uses account cookies,
// API keys, buy orders or sell orders. Searches are limited to the first page.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {createMarketFetch} = require('./steam-market-transport.cjs');
const APP_ID = 3678970;
const HOST = 'https://steamcommunity.com';
const normalize = value => value.trim();
const validName = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 200 && !/[\u0000-\u001f\u007f]/.test(value);
const listingUrl = name => HOST + '/market/listings/' + APP_ID + '/' + encodeURIComponent(name);
const searchUrl = query => HOST + '/market/search?' + new URLSearchParams({appid:String(APP_ID),q:query,l:'schinese'});

function cnyValue(value) {
  if (typeof value !== 'string') return null;
  const match = /^\s*[¥￥]\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*$/.exec(value);
  const number = match ? Number(match[1].replace(/,/g,'')) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function parseCandidates(payload) {
  if (!payload || !(payload.success === true || payload.success === 1) || !Array.isArray(payload.results))
    throw new Error('搜索响应格式不受支持。');
  const found = new Map();
  for (const row of payload.results.slice(0,10)) {
    const asset = row?.asset_description;
    if (!asset || Number(asset.appid) !== APP_ID || Number(asset.marketable) !== 1) continue;
    const name = asset.market_name || row.name || asset.name;
    const hash = asset.market_hash_name || row.hash_name;
    if (!validName(name) || !validName(hash)) continue;
    if (asset.market_hash_name && row.hash_name && asset.market_hash_name !== row.hash_name) continue;
    found.set(hash,{name,marketHashName:hash,marketUrl:listingUrl(hash),
      listingCount:Number.isSafeInteger(row.sell_listings) && row.sell_listings >= 0 ? row.sell_listings : null});
  }
  return [...found.values()];
}

function createMarketService(options = {}) {
  const fetchImpl = options.fetchImpl || createMarketFetch({timeoutMs:options.timeoutMs??10000});
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve,ms)));
  const cacheDir = Object.hasOwn(options,'cacheDir') ? options.cacheDir : path.join(__dirname,'state','market-cache');
  const minIntervalMs = options.minIntervalMs ?? 10000;
  const timeoutMs = options.timeoutMs ?? 10000;
  const quoteTtlMs = options.quoteTtlMs ?? 15 * 60000;
  const searchTtlMs = options.searchTtlMs ?? 60 * 60000;
  const retryBackoffMs = options.retryBackoffMs ?? 15 * 60000;
  for (const n of [minIntervalMs,timeoutMs,quoteTtlMs,searchTtlMs,retryBackoffMs])
    if (!Number.isFinite(n) || n < 0) throw new TypeError('无效的市场服务时间参数。');
  let state = {schema:1,lastRequestAt:0,blockedUntil:0,rateLimitHits:0,cache:{}};
  let queue = Promise.resolve();
  const stateFile = cacheDir ? path.join(cacheDir,'public-market.json') : null;
  const lockFile = cacheDir ? path.join(cacheDir,'public-market.lock') : null;

  function load() {
    if (!stateFile || !fs.existsSync(stateFile)) return;
    try {
      const file = fs.statSync(stateFile);
      if (file.size > 2 * 1024 * 1024) return;
      const saved = JSON.parse(fs.readFileSync(stateFile,'utf8'));
      if (saved.schema === 1 && saved.cache && typeof saved.cache === 'object' &&
          [saved.lastRequestAt,saved.blockedUntil,saved.rateLimitHits].every(Number.isFinite)) state = saved;
    } catch { /* An incomplete cache is not evidence of a current market price. */ }
  }
  function save() {
    if (!stateFile) return;
    const entries = Object.entries(state.cache).sort((a,b) => b[1].expiresAt-a[1].expiresAt).slice(0,200);
    state.cache = Object.fromEntries(entries);
    const temporary = stateFile + '.' + process.pid + '.tmp';
    fs.writeFileSync(temporary,JSON.stringify(state));
    fs.renameSync(temporary,stateFile);
  }
  function acquire() {
    if (!lockFile) return null;
    fs.mkdirSync(cacheDir,{recursive:true});
    if (fs.existsSync(lockFile) && now() - fs.statSync(lockFile).mtimeMs > Math.max(60000,timeoutMs+minIntervalMs+10000))
      fs.unlinkSync(lockFile);
    return fs.openSync(lockFile,'wx');
  }
  function resultBase(kind,name) {
    return {ok:false,status:'unavailable',appId:APP_ID,currency:'CNY',currencyId:23,
      marketHashName:kind === 'quote' ? name : undefined,query:kind === 'search' ? name : undefined,
      marketUrl:kind === 'quote' ? listingUrl(name) : searchUrl(name),
      source:kind === 'quote' ? 'Steam Community Market priceoverview' : 'Steam Community Market search',
      confidence:'none',observedAt:null,cached:false,stale:false,candidates:[],
      lowestPrice:null,lowestPriceValue:null,medianPrice:null,medianPriceValue:null,volume:null,listingCount:null};
  }
  function errorResult(base,status,message,extra = {}) { return {...base,status,message,...extra}; }

  async function request(kind,name,settings = {}) {
    if (!validName(name)) return {ok:false,status:'invalid-input',confidence:'none',message:'物品名须为 1–200 个字符，且不能含控制字符。'};
    name = name.trim();
    const base = resultBase(kind,name);
    if ((settings.currency ?? 23) !== 23)
      return errorResult(base,'invalid-input','当前价格查询仅支持人民币 CNY（currency=23）。');
    let lock;
    try { lock = acquire(); }
    catch (error) {
      return errorResult(base,error.code === 'EEXIST' ? 'busy' : 'cache-error',
        error.code === 'EEXIST' ? '另一个市场查询尚未完成，请稍后重试。' : '市场缓存不可写，已停止网络查询以保留限速保护。');
    }
    try {
      load();
      const key = crypto.createHash('sha256').update(kind+'\0exact-hash-v2\0'+name+'\0CNY\0schinese').digest('hex');
      const cached = state.cache[key];
      if (cached && cached.expiresAt > now() && cached.result?.appId === APP_ID)
        return {...cached.result,cached:true,cacheAgeSeconds:Math.max(0,(now()-Date.parse(cached.result.observedAt))/1000)};
      if (state.blockedUntil > now()) return errorResult(base,'rate-limited','Steam 正在限流，暂不发送新请求。',
        {retryAt:new Date(state.blockedUntil).toISOString(),retryAfterSeconds:Math.ceil((state.blockedUntil-now())/1000)});
      const wait = state.lastRequestAt ? minIntervalMs-(now()-state.lastRequestAt) : 0;
      if (wait > 0) await sleep(wait);
      state.lastRequestAt = now();
      save(); // Persist the rate limit before issuing network traffic, including CLI restarts.
      const url = new URL(kind === 'quote' ? '/market/priceoverview/' : '/market/search/render/',HOST);
      url.searchParams.set('appid',String(APP_ID));
      if (kind === 'quote') {
        url.searchParams.set('currency','23'); url.searchParams.set('market_hash_name',name);
      } else {
        for (const [k,v] of Object.entries({query:name,start:'0',count:'10',norender:'1',
          search_descriptions:'0',sort_column:'default',sort_dir:'desc',l:'schinese'})) url.searchParams.set(k,v);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(),timeoutMs);
      try {
        const response = await fetchImpl(url.href,{method:'GET',credentials:'omit',redirect:'error',signal:controller.signal,
          headers:{Accept:'application/json','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.7'}});
        if (response.status === 429) {
          state.rateLimitHits = Math.min(6,(state.rateLimitHits || 0)+1);
          const retry = response.headers?.get?.('retry-after');
          let duration = retry && /^\d+$/.test(retry) ? Number(retry)*1000 : retry ? Date.parse(retry)-now() : NaN;
          if (!Number.isFinite(duration) || duration <= 0) duration = retryBackoffMs * 2 ** (state.rateLimitHits-1);
          state.blockedUntil = now()+Math.min(3600000,Math.max(30000,duration));
          save();
          return errorResult(base,'rate-limited','Steam 返回 429，已暂停后续查询。',
            {retryAt:new Date(state.blockedUntil).toISOString(),retryAfterSeconds:Math.ceil((state.blockedUntil-now())/1000)});
        }
        if (!response.ok) return errorResult(base,'unavailable',
          'Steam 公开接口暂不可用（HTTP '+response.status+'），可打开市场页面核对。',{httpStatus:response.status});
        if (Number(response.headers?.get?.('content-length')) > 1024*1024)
          return errorResult(base,'invalid-response','市场响应过大，未采用其中的价格。');
        const body = await response.text();
        if (body.length > 1024*1024) return errorResult(base,'invalid-response','市场响应过大，未采用其中的价格。');
        let payload;
        try { payload = JSON.parse(body); }
        catch { return errorResult(base,'invalid-response','市场未返回可核实的数据，可能需要稍后在浏览器中查看。'); }
        const observedAt = new Date(now()).toISOString();
        let result;
        if (kind === 'search') {
          let candidates;
          try { candidates = parseCandidates(payload); }
          catch { return errorResult(base,'invalid-response','市场搜索响应格式不受支持。'); }
          const hasMore = !Number.isSafeInteger(payload.total_count) || payload.total_count > 10;
          const hashes = candidates.filter(c => normalize(c.marketHashName) === normalize(name));
          // A market_hash_name is the listing identity. A localized display name
          // alone is not globally unique when only the first page was examined.
          const exactMatch = hashes.length === 1 ? hashes[0] : null;
          result = {...base,ok:true,status:exactMatch ? 'ok' : candidates.length ? 'candidates' : 'not-found',
            confidence:exactMatch ? 'exact' : candidates.length ? 'candidates' : 'none',observedAt,
            candidates,exactMatch,hasMore,
            message:exactMatch ? '第一屏找到唯一精确名称匹配。' : candidates.length ?
              '未找到唯一精确名称匹配，请从候选中确认具体物品。' : '本次搜索第一页未返回可核实的物品，可打开市场页面继续查找。'};
        } else {
          if (!(payload?.success === true || payload?.success === 1))
            return errorResult(base,'no-price','此精确市场名称暂无可用报价；未使用近似物品替代。',{observedAt});
          const lowest = typeof payload.lowest_price === 'string' ? payload.lowest_price : null;
          const median = typeof payload.median_price === 'string' ? payload.median_price : null;
          if ((lowest && cnyValue(lowest) === null) || (median && cnyValue(median) === null))
            return errorResult(base,'currency-mismatch','返回价格的币种或格式无法确认为人民币，未用于估值。',{observedAt});
          const volume = typeof payload.volume === 'string' && /^[\d,\s]+$/.test(payload.volume) ? payload.volume : null;
          result = {...base,ok:!!(lowest || median),status:lowest || median ? 'ok' : 'no-price',confidence:lowest || median ? 'exact' : 'none',observedAt,
            lowestPrice:lowest,lowestPriceValue:cnyValue(lowest),medianPrice:median,medianPriceValue:cnyValue(median),volume,
            priceKind:'lowest-listing',message:'最低挂单价并非保证成交价；中位价和成交量仅在 Steam 返回时显示。'};
        }
        state.rateLimitHits = 0;
        state.cache[key] = {expiresAt:now()+(kind === 'quote' ? quoteTtlMs : searchTtlMs),result};
        save();
        return result;
      } catch (error) {
        return errorResult(base,controller.signal.aborted ? 'timeout' : 'network-error',
          controller.signal.aborted ? '市场查询超时，未产生新报价。' : '无法连接 Steam 公开市场，未产生新报价。');
      } finally { clearTimeout(timer); }
    } catch {
      return errorResult(base,'cache-error','市场缓存更新失败，未继续查询。');
    } finally {
      if (lock != null) { fs.closeSync(lock); try { fs.unlinkSync(lockFile); } catch { } }
    }
  }
  const serial = (kind,name,settings) => {
    const pending = queue.then(() => request(kind,name,settings));
    queue = pending.catch(() => {});
    return pending;
  };
  return {search:(query,settings) => serial('search',query,settings),quote:(name,settings) => serial('quote',name,settings)};
}

module.exports = {APP_ID,createMarketService,listingUrl,searchUrl};
