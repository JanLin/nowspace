// node rec.mjs <instance> <dark|light|both> name,name… [phone]
import {spawn} from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
const H=path.dirname(fileURLToPath(import.meta.url)),N=process.argv[2],themes=process.argv[3]==='both'?['dark','light']:[process.argv[3]],names=process.argv[4].split(','),PHONE=process.argv[5]==='phone';
const V=`${H}/i${N}/vault`,BASE=`http://localhost:814${N}/`,OUT=H+'/out',C=os.homedir()+'/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell';
const demos=(await import(H+(PHONE?'/demos-phone.mjs':'/demos.mjs'))).default,sleep=t=>new Promise(r=>setTimeout(r,t));fs.mkdirSync(OUT,{recursive:true});
const chrome=spawn(C,['--remote-debugging-port=934'+N,'--user-data-dir='+H+'/i'+N+'/chrome','--hide-scrollbars','about:blank'],{stdio:'ignore'});
let ws;for(let i=0;i<60&&!ws;i++){await sleep(200);try{const t=(await(await fetch(`http://127.0.0.1:934${N}/json`)).json()).find(t=>t.type==='page');ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise((r,x)=>{ws.onopen=r;ws.onerror=x})}catch{ws=null}}
let id=0,dragData=null;const P=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Input.dragIntercepted')dragData=m.params.data;if(m.id){const[a,b]=P.get(m.id);P.delete(m.id);m.error?b(new Error(m.error.message)):a(m.result)}};
const cdp=(method,params={})=>new Promise((a,b)=>{P.set(++id,[a,b]);ws.send(JSON.stringify({id,method,params}))});
const ev=async x=>{const r=await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error((r.exceptionDetails.exception?.description||'').split('\n')[0]+' :: '+x.slice(0,120));return r.result.value};
let t0=0,marks=[],cur=[],taps=[],mx,my,drag=false;const now=()=>(Date.now()-t0)/1000,mark=()=>cur.push([now(),mx,my]);
const doc='(window.__f?window.__f.contentDocument:document)';
const J=js=>`(()=>{const D=${doc},$=(q,t,n=0)=>[...D.querySelectorAll(q)].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&(t==null||(t instanceof RegExp?t.test(e.innerText.trim()):e.innerText.trim()===t))})[n];return ${js}})()`;
const at=async js=>{for(let i=0;i<12;i++){const r=await ev(`(()=>{const e=${J(js)};if(!e)return null;const r=e.getBoundingClientRect(),o=window.__f?window.__f.getBoundingClientRect():{x:0,y:0};return[r.x+o.x+Math.min(r.width/2,e.__w||1e9),r.y+o.y+r.height/2]})()`);if(r&&r[0]+r[1]>2)return r;await sleep(150)}throw new Error('not found '+js)};
const mouse=(type,x,y,o={})=>cdp('Input.dispatchMouseEvent',{type,x,y,button:drag||o.button?'left':'none',buttons:drag||type==='mousePressed'?1:0,clickCount:o.count??(o.button?1:0)});
// Constant feel: time grows with distance; ease in and out; ends exactly on target.
const move=async(x,y,ms)=>{const a=mx,b=my,d=Math.hypot(x-a,y-b);if(d<1)return;ms??=Math.min(1000,320+d*1.1);mark();const s=Date.now();for(;;){const t=Math.min(1,(Date.now()-s)/ms),k=t*t*t*(t*(6*t-15)+10);mx=a+(x-a)*k;my=b+(y-b)*k;mark();
 if(drag&&dragData)await cdp('Input.dispatchDragEvent',{type:'dragOver',x:mx,y:my,data:dragData});else await mouse('mouseMoved',mx,my);if(drag)await ev(`window.__ghost&&__ghost(${mx},${my})`);if(t===1)break;await sleep(12)}};
const go=async(js,dx=0,dy=0)=>{const[x,y]=await at(js);await move(x+dx,y+dy)};
const press=async()=>{await sleep(180);taps.push(now());await mouse('mousePressed',mx,my,{button:1});await mouse('mouseReleased',mx,my,{button:1})};
// Aim, let hover states settle, correct smoothly (never jump) if the target shifted.
const click=async(js,dx=0,dy=0)=>{await go(js,dx,dy);await sleep(120);await go(js,dx,dy);await press()};
const type=async(s,ms=55)=>{for(const c of s){await cdp('Input.insertText',{text:c});await sleep(ms)}};
const key=async(k,code=k,vk=0,mod=0,text)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:k,code,windowsVirtualKeyCode:vk,modifiers:mod,text});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:k,code,windowsVirtualKeyCode:vk,modifiers:mod})};
const enter=()=>key('Enter','Enter',13,0,'\r');
const dbl=async(js,dx=0,dy=0)=>{await go(js,dx,dy);await sleep(150);await press();await sleep(110);taps.push(now());await mouse('mousePressed',mx,my,{button:1,count:2});await mouse('mouseReleased',mx,my,{button:1,count:2})};
const dragTo=async(from,to,label,dx=0,dy=0)=>{await go(from);await sleep(250);dragData=null;taps.push(now());await mouse('mousePressed',mx,my,{button:1});drag=true;
 for(let i=0;i<14&&!dragData;i++){mx+=1.2;my+=.6;mark();await mouse('mouseMoved',mx,my);await sleep(16)}if(!dragData){drag=false;throw new Error('no drag '+from)}
 await ev(`(()=>{const g=document.createElement('div');g.textContent=${JSON.stringify(label)};g.style.cssText='position:fixed;z-index:99999;left:0;top:0;pointer-events:none;padding:4px 10px;border-radius:6px;font-size:13px;background:var(--bg-active);color:var(--text-active);border:1px solid var(--accent)';document.body.append(g);window.__ghost=(x,y)=>g.style.transform='translate('+(x+14)+'px,'+(y+6)+'px)';window.__gone=()=>{g.remove();window.__ghost=null};__ghost(${mx},${my})})()`);
 await cdp('Input.dispatchDragEvent',{type:'dragEnter',x:mx,y:my,data:dragData});const[x,y]=await at(to);await move(x+dx,y+dy,1100);await sleep(350);await cdp('Input.dispatchDragEvent',{type:'drop',x:mx,y:my,data:dragData});drag=false;await mouse('mouseReleased',mx,my,{button:1});await ev('__gone()')};
const scroll=async(dy,ms=900)=>{const s=Date.now();let done=0;while(done!==dy){const t=Math.min(1,(Date.now()-s)/ms),k=t*t*(3-2*t),q=Math.round(dy*k)-done;if(q)await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',x:mx,y:my,deltaX:0,deltaY:q});done+=q;if(t===1)break;await sleep(25)}};
const read=f=>fs.existsSync(V+'/'+f)?fs.readFileSync(V+'/'+f,'utf8'):'';const write=(f,s)=>{fs.mkdirSync(path.dirname(V+'/'+f),{recursive:true});fs.writeFileSync(V+'/'+f,s)};
const files=()=>{const o={};const w=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true}))e.isDirectory()?w(d+'/'+e.name):e.name.endsWith('.md')&&(o[path.relative(V,d+'/'+e.name)]=fs.readFileSync(d+'/'+e.name,'utf8'))};w(V);return o};
const step=n=>marks.push([+now().toFixed(2),n]);const selectAll=async js=>{await go(js);await press();await sleep(250);await key('a','KeyA',65,4);await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:4,commands:['selectAll']});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:4})};
const sweep=async(p,q)=>{await move(...p);await sleep(200);taps.push(now());dragData=null;await mouse('mousePressed',mx,my,{button:1});drag=true;await move(...q,1100);drag=false;await mouse('mouseReleased',mx,my,{button:1})};
const api={dbl,sweep,step,selectAll,click,go,move,type,key,enter,dragTo,scroll,sleep,ev:x=>ev(J(x)),raw:ev,at,read,write,cdp,press,V};
let bad=0;
try{await cdp('Page.enable');await cdp('Input.setInterceptDrags',{enabled:true});await cdp('Browser.grantPermissions',{permissions:['clipboardReadWrite','clipboardSanitizedWrite']}).catch(()=>{});
await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`{const R=Date,off=new R(2026,11,24,10,0).getTime()-${1000*fs.readFileSync(`${H}/i${N}/epoch`,'utf8')};const F=function(...a){return new.target?(a.length?new R(...a):new R(R.now()+off)):new R(R.now()+off).toString()};F.prototype=R.prototype;F.now=()=>R.now()+off;F.parse=R.parse;F.UTC=R.UTC;Object.defineProperty(F,Symbol.hasInstance,{value:x=>x instanceof R});window.Date=F}try{localStorage.setItem('nowspace-tour-seen','1');localStorage.setItem('nowspace-theme','system')}catch{}`});
for(const name of names)for(const theme of themes){const d=demos[name];if(!d){console.log('no demo',name);continue}
 for(const e of fs.readdirSync(V))fs.rmSync(V+'/'+e,{recursive:true,force:true});fs.cpSync(H+'/seed',V,{recursive:true});d.seed?.(api);
 const[vw,vh]=d.size??(PHONE?[390,470]:[900,600]),[cx,cy,w,h]=d.clip??[0,0,vw,vh],scale=PHONE?2:1200/w,W=w*scale,base=`${OUT}/${name}${PHONE?'-phone':''}-${theme}`;await cdp('Emulation.setDeviceMetricsOverride',{width:vw,height:vh,deviceScaleFactor:scale,mobile:PHONE});await cdp('Emulation.setTouchEmulationEnabled',{enabled:PHONE});await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
 await cdp('Page.navigate',{url:'about:blank'});await sleep(150);await cdp('Storage.clearDataForOrigin',{origin:BASE.slice(0,-1),storageTypes:'local_storage'});await cdp('Page.navigate',{url:BASE+(d.hash??'')});await sleep(2200);mx=cx+w*(PHONE?.5:.55);my=cy+h*(PHONE?.93:.8);await mouse('mouseMoved',mx,my);
 let err;try{await d.setup?.(api)}catch(e){err=e}await sleep(400);const before=files();
 const dir=`${H}/i${N}/f`;fs.rmSync(dir,{recursive:true,force:true});fs.mkdirSync(dir);cur=[];taps=[];marks=[];const fr=[];let run=true;t0=Date.now();mark();
 const cap=(async()=>{while(run){const s=now(),r=await cdp('Page.captureScreenshot',{format:'jpeg',quality:93,clip:{x:cx,y:cy,width:w,height:h,scale:1}});fs.writeFileSync(`${dir}/${fr.length}.jpg`,Buffer.from(r.data,'base64'));fr.push([(s+now())/2,fr.length])}})();
 const log=[{t:0,files:before}];let last=before;   // the vault as it really was, moment by moment
 const watch=(async()=>{while(run){const f=files(),t=now();if(JSON.stringify(f)!==JSON.stringify(last)){log.push({t,files:f});last=f}await sleep(80)}})();
 await sleep(500);if(!err)try{await d.run(api)}catch(e){err=e}await sleep(d.hold??1400);
 for(let i=0;i<40&&log.length>1&&now()-log.at(-1).t<1.6;i++)await sleep(100);mark();const dur=now();run=false;await cap;await watch;drag=false;await sleep(1400);
 fr[0][0]=0;fs.writeFileSync(dir+'/frames.json',JSON.stringify({w:W,r:PHONE?13:10,h:Math.round(h*scale/2)*2,fps:30,dur,scale,dark:theme==='dark',frames:fr,cur:cur.map(([t,x,y])=>[t,x-cx,y-cy]),taps}));
 const code=await new Promise(r=>spawn(H+'/enc',[dir,base+'.mp4'],{stdio:'inherit'}).on('close',r));
 fs.writeFileSync(base+'.files.json',JSON.stringify(log));
 if(marks.length)fs.writeFileSync(base+'.marks.json',JSON.stringify(marks));
 let msg=`${name} ${theme} ${err?'ERR '+err.message:'ok'} ${dur.toFixed(1)}s files@${log.slice(1).map(l=>l.t.toFixed(1))}${JSON.stringify(files())===JSON.stringify(last)?'':' LATE'} ${(fr.length/dur).toFixed(0)}fps enc${code}${marks.length?' '+JSON.stringify(marks):''} ${(fs.statSync(base+'.mp4').size/1024)|0}KB`;if(err)bad++;
 if(theme===themes[0]){const after=files();for(const f of new Set([...Object.keys(before),...Object.keys(after)])){if((before[f]??'')===(after[f]??''))continue;const b=(before[f]??'').split('\n'),a=(after[f]??'').split('\n');msg+=`\n  ${f}`;for(const l of b)if(!a.includes(l))msg+='\n   - '+l;for(const l of a)if(!b.includes(l))msg+='\n   + '+l}}
 console.log(msg)}}finally{chrome.kill()}process.exit(bad?1:0);
