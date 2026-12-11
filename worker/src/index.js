import puppeteer from "@cloudflare/puppeteer";
import JSZip from "jszip";

const cors=(origin,env)=>({"Access-Control-Allow-Origin":origin===env.ALLOWED_ORIGIN?origin:"null","Access-Control-Allow-Methods":"POST, OPTIONS, GET","Access-Control-Allow-Headers":"Content-Type","Vary":"Origin"});
const json=(data,status,origin,env)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8",...cors(origin,env)}});
function safeUrl(raw,base){
 let u;try{u=new URL(raw,base)}catch{return null}
 if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return null;
 const h=u.hostname.toLowerCase().replace(/^\[|\]$/g,"");
 if(h==="localhost"||h.endsWith(".localhost")||h.endsWith(".local")||h.endsWith(".internal")||h==="metadata.google.internal"||h==="::1"||h==="::"||h.startsWith("fc")||h.startsWith("fd")||h.startsWith("fe80:"))return null;
 const m=h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(m){const a=+m[1],b=+m[2],c=+m[3],d=+m[4];if([a,b,c,d].some(n=>n>255)||a===0||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||(a===192&&b===0))return null;}
 u.hash="";return u;
}
function hash(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return(h>>>0).toString(16)}
function ext(url,type){return new URL(url).pathname.match(/\.[a-zA-Z0-9]{2,7}$/)?.[0]||({"image/svg+xml":".svg","image/png":".png","image/jpeg":".jpg","image/webp":".webp","image/gif":".gif","image/avif":".avif","image/x-icon":".ico","image/vnd.microsoft.icon":".ico","font/woff":".woff","font/woff2":".woff2","font/ttf":".ttf","font/otf":".otf","application/font-woff":".woff","application/vnd.ms-fontobject":".eot","application/x-font-ttf":".ttf","application/x-font-opentype":".otf","text/css":".css","application/javascript":".js","text/javascript":".js"}[type]||".bin")}
function isAsset(type,resourceType){return /^(image\/|font\/|text\/css|application\/(javascript|x-javascript|font-woff|vnd\.ms-fontobject)|text\/javascript|video\/|audio\/)/i.test(type)||["image","font","stylesheet","script","media"].includes(resourceType)}

function rewriteCss(css,base,assetMap){
 return css.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi,(whole,q,raw)=>{
  const value=raw.trim();
  if(!value||/^(data:|blob:|#|javascript:)/i.test(value))return whole;
  let resolved;try{resolved=new URL(value,base);resolved.hash=""}catch{return whole}
  const local=assetMap.get(resolved.href);
  return local?'url("./'+local.split("/").pop()+'")':whole;
 }).replace(/@import\s+(?:url\()?(['"])(.*?)\1\)?/gi,(whole,q,value)=>{
  let resolved;try{resolved=new URL(value,base);resolved.hash=""}catch{return whole}
  const local=assetMap.get(resolved.href);
  return local?'@import "./'+local.split("/").pop()+'"':whole;
 });
}
async function verifyTurnstile(token,request,env){
 if(!env.TURNSTILE_SECRET)return {ok:false,status:503,error:"Turnstile is not configured on the Worker. Add the TURNSTILE_SECRET secret."};
 if(typeof token!=="string"||!token||token.length>4096)return {ok:false,status:403,error:"Complete the Cloudflare human verification first."};
 const form=new URLSearchParams({secret:env.TURNSTILE_SECRET,response:token});
 const ip=request.headers.get("CF-Connecting-IP");if(ip)form.set("remoteip",ip);
 let response,data;
 try{response=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:form});data=await response.json();}
 catch{return {ok:false,status:502,error:"Could not contact Cloudflare verification. Please try again."};}
 const expectedHostname=env.TURNSTILE_HOSTNAME||"hirotakaio.github.io";
 if(!response.ok||!data?.success||data.hostname!==expectedHostname)return {ok:false,status:403,error:"Cloudflare human verification failed or expired. Please verify again."};
 return {ok:true};
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function browserRetryDelay(error,attempt,acquisition=false){
 const raw=error?.headers?.get?.("Retry-After")??error?.response?.headers?.get?.("Retry-After");
 if(raw!==null&&raw!==undefined){
  const seconds=Number(raw);
  if(Number.isFinite(seconds)&&seconds>=0)return Math.min(120000,seconds*1000);
  const date=Date.parse(raw);
  if(Number.isFinite(date))return Math.min(120000,Math.max(0,date-Date.now()));
 }
 // Workers Free permits one new Browser Run session every 20 seconds.
 // The Puppeteer SDK does not expose the 429 response headers.
 return acquisition?20500:Math.min(5000,750*(2**attempt));
}
function transientBrowserError(error){
 const status=Number(error?.status??error?.statusCode??0);
 return status===429||status>=500||/429|rate.?limit|too many requests|temporarily unavailable|server error/i.test(String(error?.message||error));
}

async function buildArchive(input,env){
 const start=safeUrl(input.url);if(!start)throw new Error("Enter a valid public HTTP or HTTPS website URL.");
 const maxPages=Math.min(50,Math.max(1,Number(input.maxPages)||10),Number(env.MAX_PAGES)||50);
 const maxDepth=Math.min(4,Math.max(0,Number(input.maxDepth)||2));
 const sameOrigin=input.sameOrigin!==false,rootOrigin=start.origin;
 let browser,context,lastBrowserError=null,totalRetryWait=0;
 try{
  for(let pass=0;pass<4&&!browser;pass++){
   let sessions=[];
   try{
    sessions=await puppeteer.sessions(env.BROWSER);
   }catch(error){
    lastBrowserError=error;
    console.log("Could not list Browser Run sessions",String(error?.message||error));
    if(transientBrowserError(error)&&pass<3){
     const wait=browserRetryDelay(error,pass);
     if(totalRetryWait+wait<=22000){await sleep(wait);totalRetryWait+=wait;continue;}
    }
   }
   for(const session of sessions){
    for(let attempt=0;attempt<3;attempt++){
     let candidate;
     try{
      candidate=await puppeteer.connect(env.BROWSER,session.sessionId);
      browser=candidate;
      console.log("Reusing Browser Run session",session.sessionId);
      break;
     }catch(error){
      lastBrowserError=error;
      if(candidate)await candidate.disconnect().catch(()=>{});
      console.log("Could not reuse browser session",session.sessionId,String(error?.message||error));
      if(!transientBrowserError(error)||attempt===2)break;
      const wait=browserRetryDelay(error,attempt);
      if(totalRetryWait+wait>22000)break;
      await sleep(wait);totalRetryWait+=wait;
     }
    }
    if(browser)break;
   }
   if(browser)break;
   let limits=null;
   try{limits=await puppeteer.limits(env.BROWSER)}catch(error){console.log("Could not read browser limits",String(error?.message||error))}
   if(limits?.allowedBrowserAcquisitions===0){
    const reportedWait=Math.max(0,Number(limits.timeUntilNextAllowedBrowserAcquisition)||0);
    const wait=Math.max(20500,reportedWait);
    if(pass<3&&totalRetryWait+wait<=22000){
     console.log("Browser acquisition is unavailable; retrying after",wait,"ms");
     await sleep(wait);totalRetryWait+=wait;continue;
    }
    const active=Array.isArray(limits.activeSessions)?limits.activeSessions.length:"unknown";
    const max=Number.isFinite(limits.maxConcurrentSessions)?limits.maxConcurrentSessions:"unknown";
    throw new Error("Cloudflare is not allowing a new browser session yet. Active sessions: "+active+"/"+max+". Reported cooldown: "+Math.ceil(reportedWait/1000)+" seconds. The Worker already applied the Free-plan 20-second acquisition interval. No browser was started.");
   }
   try{
    browser=await puppeteer.launch(env.BROWSER,{keep_alive:120000});
    console.log("Started a new Browser Run session");
   }catch(error){
    lastBrowserError=error;
    const message=String(error?.message||error);
    if(/browser time limit exceeded for today/i.test(message))throw error;
    if(!transientBrowserError(error)||pass===3)throw error;
    const wait=browserRetryDelay(error,pass,true);
    if(totalRetryWait+wait>22000)throw error;
    console.log("Browser acquisition was rate-limited; retrying after",wait,"ms");
    await sleep(wait);totalRetryWait+=wait;
   }
  }
  if(!browser){
   const message=String(lastBrowserError?.message||lastBrowserError||"No reusable browser session was available.");
   throw new Error("Browser Run could not provide a session after bounded retries. "+message);
  }
  context=await browser.createBrowserContext();
 }catch(error){
  if(browser)await browser.disconnect().catch(()=>{});
  const message=String(error?.message||error);
  if(/browser time limit exceeded for today/i.test(message))throw new Error("Cloudflare's daily Browser Run allowance has been reached. This is separate from the 100,000-request counter; the Free plan's browser-time allowance resets at 00:00 UTC.");
  if(/429|rate.?limit|too many requests|browser instance limit/i.test(message)){
   let limits=null;try{limits=await puppeteer.limits(env.BROWSER)}catch{}
   const waitMs=Number(limits?.timeUntilNextAllowedBrowserAcquisition)||0;
   const active=Array.isArray(limits?.activeSessions)?limits.activeSessions.length:null;
   const max=Number.isFinite(limits?.maxConcurrentSessions)?limits.maxConcurrentSessions:null;
   throw new Error("Cloudflare still rate-limited Browser Run after the documented 20-second Free-plan acquisition interval (HTTP 429). Active sessions: "+(active===null?"unknown":active)+(max===null?"":"/"+max)+". Reported cooldown: "+Math.ceil(waitMs/1000)+" seconds. Original Browser Run error: "+message+". If this persists, check the 10-minute daily Browser Run allowance in Cloudflare; code cannot reset account quotas.");
  }
  throw new Error("Could not start the cloud browser: "+message)
 }
 const zip=new JSZip(),queue=[{url:start.href,depth:0}],visited=new Set(),pageMap=new Map(),assetMap=new Map(),assetTasks=[];
 let totalBytes=0,assetCount=0;
 try{
  while(queue.length&&visited.size<maxPages){
   const item=queue.shift(),target=safeUrl(item.url);if(!target||visited.has(target.href)||(sameOrigin&&target.origin!==rootOrigin))continue;
   visited.add(target.href);
   const page=await context.newPage();await page.setViewport({width:1440,height:1000,deviceScaleFactor:1});page.setDefaultNavigationTimeout(15000);page.setDefaultTimeout(7000);
   await page.setRequestInterception(true);
   page.on("request",req=>{const safe=safeUrl(req.url());if(!safe){req.abort().catch(()=>{});return;}req.continue().catch(()=>{});});
   page.on("response",res=>{
    const task=(async()=>{try{
     if(assetCount>=Math.min(300,Number(env.MAX_ASSETS)||300))return;
     if(res.request().isNavigationRequest())return;
     const remote=safeUrl(res.url()),type=(res.headers()["content-type"]||"").split(";")[0];
     if(!remote||!isAsset(type,res.request().resourceType())||assetMap.has(remote.href))return;
     const data=await res.buffer();if(!data?.length||totalBytes+data.length>Math.min(25000000,Number(env.MAX_TOTAL_BYTES)||25000000))return;
     const name="site/assets/"+hash(remote.href)+ext(remote.href,type);
     assetMap.set(remote.href,name);zip.file(name,data);totalBytes+=data.length;assetCount++;
    }catch{} })();assetTasks.push(task);
   });
   try{
    await page.goto(target.href,{waitUntil:"domcontentloaded",timeout:15000}).catch(()=>{});
    await page.waitForNetworkIdle({idleTime:500,timeout:5000}).catch(()=>{});
    await new Promise(resolve=>setTimeout(resolve,350));
    await page.evaluate(async()=>{
     if(document.fonts?.ready)await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,1800))]);
     const max=Math.min(document.body?.scrollHeight||0,8000);
     for(let y=0;y<max;y+=Math.max(600,Math.floor(innerHeight*.9))){scrollTo(0,y);await new Promise(r=>setTimeout(r,80));}
     scrollTo(0,0);
     await Promise.all(Array.from(document.images).map(img=>img.decode?.().catch(()=>{})));
    }).catch(()=>{});
    const final=safeUrl(page.url());if(!final||(sameOrigin&&final.origin!==rootOrigin))continue;
    const links=await page.$$eval("a[href]",els=>els.map(a=>a.href)).catch(()=>[]);
    if(item.depth<maxDepth)for(const href of links){const next=safeUrl(href,final.href);if(next&&(!sameOrigin||next.origin===rootOrigin)&&!visited.has(next.href)&&queue.length<maxPages*6)queue.push({url:next.href,depth:item.depth+1});}
    await page.evaluate(()=>{
     const absolute=value=>{try{return new URL(value,document.baseURI).href}catch{return value}};
     for(const el of document.querySelectorAll("a[href],area[href]"))el.setAttribute("href",absolute(el.getAttribute("href")));
     for(const el of document.querySelectorAll("img[src],source[src],video[src],audio[src],script[src],iframe[src],input[src],link[rel~='stylesheet'],link[rel~='icon'],link[rel~='preload'],link[rel~='modulepreload']")){
      const attr=el.tagName==="LINK"?"href":"src",value=el.getAttribute(attr);if(value)el.setAttribute(attr,absolute(value));
     }
     for(const el of document.querySelectorAll("[srcset]"))el.setAttribute("srcset",el.getAttribute("srcset").split(",").map(part=>{const bits=part.trim().split(/\s+/);bits[0]=absolute(bits[0]);return bits.join(" ")}).join(", "));
     for(const el of document.querySelectorAll("[style]"))el.setAttribute("style",el.getAttribute("style").replace(/url\((['"]?)(.*?)\1\)/gi,(m,q,v)=>{const x=v.trim();return /^(data:|blob:|#)/i.test(x)?m:"url("+q+absolute(x)+q+")"}));
     for(const el of document.querySelectorAll("style"))el.textContent=el.textContent.replace(/url\((['"]?)(.*?)\1\)/gi,(m,q,v)=>{const x=v.trim();return /^(data:|blob:|#)/i.test(x)?m:"url("+q+absolute(x)+q+")"});
    }).catch(()=>{});
    const html=await page.content();
    const output=pageMap.has(final.href)?pageMap.get(final.href):(pageMap.size===0?"site/index.html":"site/page-"+hash(final.href)+".html");
    pageMap.set(final.href,output);
    zip.file(output,html);
   }finally{await page.close().catch(()=>{});}
  }
  await Promise.allSettled(assetTasks);
  if(!pageMap.size)throw new Error("No pages could be captured. Check the URL or whether the site allows browser access.");
  for(const [remote,local] of assetMap){
   if(/\.css$/i.test(local)){const file=zip.file(local);if(file){const css=await file.async("string");zip.file(local,rewriteCss(css,remote,assetMap));}}
  }
  for(const [remote,local] of assetMap){const relative="./assets/"+local.split("/").pop();for(const path of Object.values(pageMap)){const file=zip.file(path);if(file){const html=await file.async("string");zip.file(path,html.split(remote).join(relative));}}}
  for(const [remote,local] of pageMap){const targetUrl=new URL(remote);for(const [other,otherPath] of pageMap){const rel=otherPath==="site/index.html"?"./index.html":"./"+otherPath.replace("site/","");const from=zip.file(local);if(from){const html=await from.async("string");zip.file(local,html.split(other).join(rel));}}}
  zip.file("README.txt","Hirotaka Clone export\n\nBest-effort browser-rendered frontend capture. Review links, forms, scripts, assets and responsive behavior before reuse. Server-side logic and protected resources are not included.\n");
  const blob=await zip.generateAsync({type:"uint8array",compression:"DEFLATE",compressionOptions:{level:5}});
  return {blob,pages:pageMap.size,assets:assetCount};
 }finally{await context.close().catch(()=>{});await browser.disconnect().catch(()=>{});}
}
export default {
 async fetch(request,env){
  const origin=request.headers.get("Origin")||"",url=new URL(request.url);
  if(request.method==="OPTIONS")return new Response(null,{headers:{...cors(origin,env),"Access-Control-Max-Age":"86400"}});
  if(url.pathname==="/api/health"&&request.method==="GET")return json({ok:true,service:"hirotaka-clone-api",browserRendering:!!env.BROWSER,turnstileConfigured:!!env.TURNSTILE_SECRET,turnstileHostname:env.TURNSTILE_HOSTNAME||"hirotakaio.github.io"},200,origin,env);
  if(url.pathname!=="/api/clone"||request.method!=="POST")return json({error:"Not found"},404,origin,env);
  if(origin!==env.ALLOWED_ORIGIN)return json({error:"Origin not allowed"},403,origin,env);
  let body;try{body=await request.json()}catch{return json({error:"Request body must be valid JSON."},400,origin,env)}
  if(typeof body.url!=="string"||body.url.length>2048)return json({error:"A website URL is required."},400,origin,env);
  const verification=await verifyTurnstile(body.turnstileToken,request,env);if(!verification.ok)return json({error:verification.error},verification.status,origin,env);
  try{const result=await buildArchive(body,env);return new Response(result.blob,{headers:{"Content-Type":"application/zip","Content-Disposition":"attachment; filename=hirotaka-clone.zip","X-Clone-Pages":String(result.pages),"X-Clone-Assets":String(result.assets),...cors(origin,env)}})}
  catch(error){const message=error instanceof Error?error.message:"The clone could not be completed.";const limited=/temporarily rate-limited|429|rate.?limit/i.test(message);return json({error:message},limited?429:400,origin,env)}
 }
};