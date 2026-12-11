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
function ext(url,type){return new URL(url).pathname.match(/\.[a-zA-Z0-9]{2,7}$/)?.[0]||({"image/svg+xml":".svg","image/png":".png","image/jpeg":".jpg","image/webp":".webp","font/woff2":".woff2","text/css":".css","application/javascript":".js","text/javascript":".js"}[type]||".bin")}
function isAsset(type){return /^(image\/|font\/|text\/css|application\/(javascript|x-javascript)|text\/javascript)/i.test(type)}
async function buildArchive(input,env){
 const start=safeUrl(input.url);if(!start)throw new Error("Enter a valid public HTTP or HTTPS website URL.");
 const maxPages=Math.min(50,Math.max(1,Number(input.maxPages)||10),Number(env.MAX_PAGES)||50);
 const maxDepth=Math.min(4,Math.max(0,Number(input.maxDepth)||2));
 const sameOrigin=input.sameOrigin!==false,rootOrigin=start.origin;
 const browser=await puppeteer.launch(env.BROWSER),zip=new JSZip(),queue=[{url:start.href,depth:0}],visited=new Set(),pageMap=new Map(),assetMap=new Map(),assetTasks=[];
 let totalBytes=0,assetCount=0;
 try{
  while(queue.length&&visited.size<maxPages){
   const item=queue.shift(),target=safeUrl(item.url);if(!target||visited.has(target.href)||(sameOrigin&&target.origin!==rootOrigin))continue;
   visited.add(target.href);
   const page=await browser.newPage();page.setDefaultNavigationTimeout(22000);page.setDefaultTimeout(7000);
   await page.setRequestInterception(true);
   page.on("request",req=>{const safe=safeUrl(req.url());if(!safe||(sameOrigin&&safe.origin!==rootOrigin)){req.abort().catch(()=>{});return;}req.continue().catch(()=>{});});
   page.on("response",res=>{
    const task=(async()=>{try{
     if(assetCount>=Math.min(300,Number(env.MAX_ASSETS)||300))return;
     if(res.request().isNavigationRequest())return;
     const remote=safeUrl(res.url()),type=(res.headers()["content-type"]||"").split(";")[0];
     if(!remote||!isAsset(type)||(sameOrigin&&remote.origin!==rootOrigin)||assetMap.has(remote.href))return;
     const data=await res.buffer();if(!data?.length||totalBytes+data.length>Math.min(25000000,Number(env.MAX_TOTAL_BYTES)||25000000))return;
     const name="site/assets/"+hash(remote.href)+ext(remote.href,type);
     assetMap.set(remote.href,name);zip.file(name,data);totalBytes+=data.length;assetCount++;
    }catch{} })();assetTasks.push(task);
   });
   try{
    await page.goto(target.href,{waitUntil:"networkidle2",timeout:22000}).catch(()=>{});
    await new Promise(resolve=>setTimeout(resolve,800));
    const final=safeUrl(page.url());if(!final||(sameOrigin&&final.origin!==rootOrigin))continue;
    const links=await page.$$eval("a[href]",els=>els.map(a=>a.href)).catch(()=>[]);
    if(item.depth<maxDepth)for(const href of links){const next=safeUrl(href,final.href);if(next&&(!sameOrigin||next.origin===rootOrigin)&&!visited.has(next.href)&&queue.length<maxPages*6)queue.push({url:next.href,depth:item.depth+1});}
    const html=await page.content();
    const output=pageMap.has(final.href)?pageMap.get(final.href):(pageMap.size===0?"site/index.html":"site/page-"+hash(final.href)+".html");
    pageMap.set(final.href,output);
    zip.file(output,html);
   }finally{await page.close().catch(()=>{});}
  }
  await Promise.allSettled(assetTasks);
  if(!pageMap.size)throw new Error("No pages could be captured. Check the URL or whether the site allows browser access.");
  for(const [remote,local] of assetMap){const relative="./assets/"+local.split("/").pop();for(const path of Object.values(pageMap)){const file=zip.file(path);if(file){const html=await file.async("string");zip.file(path,html.split(remote).join(relative));}}}
  for(const [remote,local] of pageMap){const targetUrl=new URL(remote);for(const [other,otherPath] of pageMap){const rel=otherPath==="site/index.html"?"./index.html":"./"+otherPath.replace("site/","");const from=zip.file(local);if(from){const html=await from.async("string");zip.file(local,html.split(other).join(rel));}}}
  zip.file("README.txt","Hirotaka Clone export\n\nBest-effort browser-rendered frontend capture. Review links, forms, scripts, assets and responsive behavior before reuse. Server-side logic and protected resources are not included.\n");
  const blob=await zip.generateAsync({type:"uint8array",compression:"DEFLATE",compressionOptions:{level:5}});
  return {blob,pages:pageMap.size,assets:assetCount};
 }finally{await browser.close();}
}
export default {
 async fetch(request,env){
  const origin=request.headers.get("Origin")||"",url=new URL(request.url);
  if(request.method==="OPTIONS")return new Response(null,{headers:{...cors(origin,env),"Access-Control-Max-Age":"86400"}});
  if(url.pathname==="/api/health"&&request.method==="GET")return json({ok:true,service:"hirotaka-clone-api",browserRendering:!!env.BROWSER},200,origin,env);
  if(url.pathname!=="/api/clone"||request.method!=="POST")return json({error:"Not found"},404,origin,env);
  if(origin!==env.ALLOWED_ORIGIN)return json({error:"Origin not allowed"},403,origin,env);
  let body;try{body=await request.json()}catch{return json({error:"Request body must be valid JSON."},400,origin,env)}
  if(typeof body.url!=="string"||body.url.length>2048)return json({error:"A website URL is required."},400,origin,env);
  try{const result=await buildArchive(body,env);return new Response(result.blob,{headers:{"Content-Type":"application/zip","Content-Disposition":"attachment; filename=hirotaka-clone.zip","X-Clone-Pages":String(result.pages),"X-Clone-Assets":String(result.assets),...cors(origin,env)}})}
  catch(error){return json({error:error instanceof Error?error.message:"The clone could not be completed."},400,origin,env)}
 }
};