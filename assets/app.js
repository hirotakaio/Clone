const API_BASE=window.CLONE_API_BASE||'https://hirotaka-clone-api.hirotakaa.workers.dev';
const form=document.querySelector('#clone-form'),progress=document.querySelector('#progress'),result=document.querySelector('#result'),button=document.querySelector('#start-button');
let progressTimer=null,startedAt=0,stageIndex=0;
const stages=[
 ['Launching browser…','Starting a browser session in the cloud.'],
 ['Opening the website…','Waiting for the page to render and its scripts to run.'],
 ['Capturing pages and assets…','Collecting public images, SVGs, fonts, stylesheets and scripts.'],
 ['Preparing your archive…','Organizing the captured files and building the ZIP download.']
];
function showStage(index){const stage=stages[Math.min(index,stages.length-1)];document.querySelector('#progress-label').textContent=stage[0];document.querySelector('#progress-detail').textContent=stage[1]+' Elapsed: '+Math.floor((Date.now()-startedAt)/1000)+'s.'}
form.addEventListener('submit',async e=>{
 e.preventDefault();button.disabled=true;button.textContent='Working…';progress.hidden=false;result.hidden=true;startedAt=Date.now();stageIndex=0;showStage(stageIndex);
 progressTimer=setInterval(()=>{if(stageIndex<3&&Date.now()-startedAt>(stageIndex+1)*7000)stageIndex++;showStage(stageIndex)},1000);
 try{
  const res=await fetch(API_BASE+'/api/clone',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:document.querySelector('#target-url').value,maxPages:+document.querySelector('#max-pages').value,maxDepth:+document.querySelector('#max-depth').value,sameOrigin:document.querySelector('#same-origin').checked})});
  if(!res.ok){const err=await res.json().catch(()=>({}));if(res.status===429||/rate.?limit/i.test(err.error||''))throw new Error('Cloudflare is temporarily limiting browser sessions. Wait a little while before trying again, and avoid running multiple clones at once.');throw new Error(err.error||'Request failed: '+res.status)}
  const blob=await res.blob(),a=document.createElement('a'),objectUrl=URL.createObjectURL(blob);a.href=objectUrl;a.download='hirotaka-clone.zip';a.click();setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
  progress.hidden=true;result.hidden=false;result.textContent='Export complete — '+res.headers.get('X-Clone-Pages')+' pages and '+res.headers.get('X-Clone-Assets')+' assets. Total time: '+Math.floor((Date.now()-startedAt)/1000)+'s.';
 }catch(err){document.querySelector('#progress-label').textContent='Clone failed';document.querySelector('#progress-detail').textContent=err.message}
 finally{clearInterval(progressTimer);progressTimer=null;button.disabled=false;button.textContent='Start clone →'}
});
const banner=document.querySelector('#cookie-banner'),key='hiro-clone-cookie-choice';
if(!localStorage.getItem(key))banner.hidden=false;
banner.querySelectorAll('[data-cookie]').forEach(b=>b.addEventListener('click',()=>{localStorage.setItem(key,b.dataset.cookie);banner.hidden=true}));
