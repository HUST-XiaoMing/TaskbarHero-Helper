'use strict';

// Python's standard-library proxy discovery includes Windows Internet Settings.
// Keep this bridge limited to the two public, read-only TBH Market endpoints.
const fs=require('node:fs'),path=require('node:path');
const {execFile}=require('node:child_process');
const MAX_BODY=1024*1024;
const SCRIPT=path.join(__dirname,'tools','steam_market_transport.py');

function validateRequest(value,init={}) {
 const url=new URL(value);
 if(url.protocol!=='https:'||url.hostname!=='steamcommunity.com'||url.username||url.password||
    (url.port&&url.port!=='443')||url.hash||String(value).length>4096||
    !['/market/priceoverview/','/market/search/render/'].includes(url.pathname)||
    (init.method&&init.method!=='GET')||init.body!=null||
    (init.credentials&&init.credentials!=='omit'))throw new Error('Unsupported public market request.');
 const query=url.searchParams;
 const expected=url.pathname==='/market/priceoverview/'?
  {appid:'3678970',currency:'23'}:
  {appid:'3678970',start:'0',count:'10',norender:'1',search_descriptions:'0',sort_column:'default',sort_dir:'desc',l:'schinese'};
 const nameKey=url.pathname==='/market/priceoverview/'?'market_hash_name':'query';
 const name=query.get(nameKey);
 if(!name||name.length>200||/[\u0000-\u001f\u007f]/.test(name)||query.getAll(nameKey).length!==1||
    Object.entries(expected).some(([key,v])=>query.getAll(key).length!==1||query.get(key)!==v)||
    [...query.keys()].some(key=>key!==nameKey&&!Object.hasOwn(expected,key)))throw new Error('Unsupported public market query.');
 return url.href;
}

function createMarketFetch(options={}) {
 if((options.platform||process.platform)!=='win32')return options.nativeFetch||globalThis.fetch;
 const run=options.execFile||execFile;
 const timeoutMs=Math.min(30000,Math.max(1,options.timeoutMs??10000));
 const bundled=path.join(__dirname,'runtime','python','python.exe');
 const runtimes=options.runtimes||(fs.existsSync(bundled)?[[bundled,[]],['py.exe',['-3']],['python.exe',[]]]:
  [['py.exe',['-3']],['python.exe',[]]]);
 return async function marketFetch(value,init={}) {
  const url=validateRequest(value,init);
  const started=Date.now();
  for(const [command,prefix] of runtimes){
   if(init.signal?.aborted)throw new Error('Market request aborted.');
   const remaining=timeoutMs-(Date.now()-started);
   if(remaining<=0)throw new Error('Market request timed out.');
   let result;
   try {
    result=await new Promise((resolve,reject)=>{
     let child;
     const abort=()=>{child?.kill();reject(new Error('Market request aborted.'));};
     child=run(command,[...prefix,'-I','-B','-X','utf8',SCRIPT],
      {windowsHide:true,encoding:'utf8',timeout:remaining,maxBuffer:Math.ceil(MAX_BODY*4/3)+8192},
      (error,stdout)=>{
       init.signal?.removeEventListener('abort',abort);
       if(error){
        // Missing launchers may fall back; a failed network request never retries here.
        if(error.code==='ENOENT'||[103,9009].includes(error.code))resolve(null);
        else reject(new Error('Public market transport failed.'));
       }else resolve(stdout);
      });
     init.signal?.addEventListener('abort',abort,{once:true});
     if(init.signal?.aborted){abort();return;}
     child.stdin?.on('error',()=>{});
     child.stdin?.end(JSON.stringify({url,timeoutMs:remaining}));
    });
   } catch {throw new Error('Public market transport unavailable.');}
   if(result===null)continue;
   let response;
   try {response=JSON.parse(result);}catch{throw new Error('Invalid public market transport response.');}
   if(response.error||!Number.isInteger(response.status)||response.status<100||response.status>599||
      typeof response.bodyBase64!=='string'||response.bodyBase64.length>Math.ceil(MAX_BODY*4/3)+4||
      response.bodyBase64.length%4!==0||/[^A-Za-z0-9+/=]/.test(response.bodyBase64))
    throw new Error('Invalid public market transport response.');
   const bytes=Buffer.from(response.bodyBase64,'base64');
   if(bytes.length>MAX_BODY||bytes.toString('base64')!==response.bodyBase64)throw new Error('Invalid public market response body.');
   const headers=response.headers||{};
   return {status:response.status,ok:response.status>=200&&response.status<300,
    headers:{get:key=>['content-length','content-type','retry-after'].includes(String(key).toLowerCase())?
     headers[String(key).toLowerCase()]??null:null},text:async()=>bytes.toString('utf8')};
  }
  throw new Error('Python runtime unavailable for system proxy transport.');
 };
}

module.exports={createMarketFetch,validateRequest};
