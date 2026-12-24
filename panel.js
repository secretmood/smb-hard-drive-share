const $=id=>document.getElementById(id);
const make=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text)el.textContent=text;return el;};
const fmt=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const names=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
let dir='', rows=[], selected=null, busy=false, history=[''], index=0, view='list', rootLabel='共享目录', ready=false, clipped=false;
const req=async(name,input)=>(await window.orca.host.call('plugin.request',{name,input})).output;
let locateExpanded=false;
let direction=1, mount='', mounts=[], appList=[], checking=0, managing=false;
let shareLabels=new Map(), shareEntries=[], connectionHistory=[];
const lastMountKey='smb-originals.active-share.v1';
const mappingKey='smb-originals.mappings.v1';
let mappings=[];
try{const stored=JSON.parse(localStorage.getItem(mappingKey)??'[]');if(Array.isArray(stored))mappings=stored.filter(r=>typeof r?.remote==='string'&&typeof r.mount==='string').slice(0,32);}catch{}
async function setMappings(values){
 try{localStorage.setItem(mappingKey,JSON.stringify(values));}catch{throw Error('未能保存路径对应关系，请检查插件存储设置。');}
 await req('setMappings',{mappings:values});
 mappings=values;renderMappings();
}
function defaultStatus(){return mount&&!managing?'复制路径自动定位 · 直接打开共享原件':'选择或连接 SMB 共享';}
function msg(t='',error=false){const el=$('msg');const value=t||defaultStatus();if(el.textContent!==value)el.textContent=value;el.title=value;el.hidden=false;el.classList.toggle('error',error);el.dataset.isDefault=String(!t);}
function setLocatorExpanded(value,focus=false){
 locateExpanded=!!value;buttons();
 if(locateExpanded&&focus)$('locatePath').focus();
}
$('toggleLocator').onclick=()=>setLocatorExpanded(!locateExpanded,true);
$('locatePath').addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();setLocatorExpanded(false);$('toggleLocator').focus();}});

function buttons(){
 const showFiles=!!mount&&!managing;
 $('paneTitle').textContent=managing?'添加 SMB 共享':'SMB 硬盘共享';
 $('mountHome').hidden=showFiles;
 $('jumpBox').hidden=!showFiles||!locateExpanded;
 $('toggleLocator').setAttribute('aria-expanded',String(showFiles&&locateExpanded));
 $('toggleLocator').setAttribute('aria-pressed',String(showFiles&&locateExpanded));
 $('toggleLocator').title=locateExpanded?'收起定位':'手动定位';
 if($('msg').dataset.isDefault==='true')msg();
 $('addShare').hidden=!showFiles;
 $('returnFiles').hidden=!mount||!managing;
 $('navigation').hidden=!showFiles;
 $('filters').hidden=!showFiles;
 $('fileFooter').hidden=!showFiles;
 $('crumb').hidden=!showFiles;
 $('files').hidden=!showFiles;
 $('columns').hidden=!showFiles||view==='grid';
 $('addShare').disabled=busy;
 $('returnFiles').disabled=busy;
  $('back').disabled=busy||!ready||index===0;
 $('forward').disabled=busy||!ready||index>=history.length-1;
 $('up').disabled=busy||!ready||!dir;$('reload').disabled=busy||!ready;
 $('open').disabled=busy||!selected;
 $('open').textContent=selected?.dir?'进入文件夹':'打开';
 $('openAs').disabled=busy||!selected||selected.dir;
 $('detect').disabled=busy;
 $('locate').disabled=busy;
 $('toggleLocator').disabled=busy;
 $('connectGo').disabled=busy;
 for(const b of document.querySelectorAll('#mountList button,#connectionHistory button'))b.disabled=busy;

}
async function task(fn,{keepMessage=false}={}){if(busy)return;busy=true;buttons();if(!keepMessage)msg();try{await fn();}catch(e){msg(e.message||String(e),true);}finally{busy=false;buttons();}}
function pathName(fn){return dir?dir+'/'+fn:fn;}
function formatSize(n){if(typeof n!=='number')return '—';if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';if(n<1073741824)return (n/1048576).toFixed(1)+' MB';return (n/1073741824).toFixed(1)+' GB';}
function icon(f){
 const el=make('span','glyph');el.setAttribute('aria-hidden','true');
 if(f.dir){
  el.classList.add('folder');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg'),p=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 28 24');
  p.setAttribute('d','M2 5a2 2 0 0 1 2-2h8l3 3h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z');p.setAttribute('fill','currentColor');svg.append(p);el.append(svg);return el;
 }
 const ext=f.name.split('.').pop().toLowerCase();
 const kind=/^(docx?|wps)$/.test(ext)?['word','W']:/^(xlsx?|et)$/.test(ext)?['sheet','X']:/^(pptx?|dps|odp)$/.test(ext)?['slides','P']:['',''+ext.slice(0,4).toUpperCase()];
 if(kind[0])el.classList.add(kind[0]);el.textContent=kind[1];return el;
}
function breadcrumb(){
 const c=$('crumb');c.replaceChildren();
 let path='';const parts=dir?dir.split('/'):[];
 for(const [i,label] of [rootLabel,...parts].entries()){
  if(i){c.append(make('span','sep','›'));path=path?path+'/'+label:label;}
  const target=path,b=make('button','',label);b.title=label;
  if(i===parts.length)b.setAttribute('aria-current','location');
  b.onclick=()=>{if(ready&&target!==dir)go(target);};c.append(b);
 }
}
function choose(f){
 selected=f;
 for(const b of $('files').querySelectorAll('.row'))b.setAttribute('aria-pressed',String(b.dataset.name===f?.name));
 $('selection').textContent=f?f.name:'';
 buttons();
}
function openCurrent(f,choice=null){
 if(!f)return;
 if(f.dir){go(pathName(f.name));return;}
 return task(async()=>{const result=await req('open',{mount,file:pathName(f.name),...(choice??{})});msg(result.readOnly?'已打开共享原件，但当前文件不可写，不能保存回原件。':'已交给本机应用打开共享原件，未下载副本。',result.readOnly);},{keepMessage:true});
}
function currentRows(){
 const q=$('search').value.trim().normalize('NFKC').toLocaleLowerCase('zh-CN'), sort=$('sort').value;
 return rows.filter(r=>!q||r.name.normalize('NFKC').toLocaleLowerCase('zh-CN').includes(q)).sort((a,b)=>{
   const order=Number(b.dir)-Number(a.dir);
   if(order)return order;
   if(sort==='newest'&&(b.modified??0)!==(a.modified??0))return direction*((b.modified??0)-(a.modified??0));
   if(sort==='size'&&(b.size??0)!==(a.size??0))return direction*((b.size??0)-(a.size??0));
   return direction*names.compare(a.name,b.name);
 });
}
function render(){
 const list=$('files');list.classList.toggle('tiles',view==='grid');$('columns').hidden=!ready||view==='grid';
 for(const k of ['list','grid'])$(k).setAttribute('aria-pressed',String(view===k));
 for(const b of $('columns').querySelectorAll('button')){
  const k=b.dataset.sort, name={name:'名称',newest:'修改时间',size:'大小'}[k], cur=k===$('sort').value;
  b.textContent=name+(cur?(direction===1?' ↓':' ↑'):'');b.setAttribute('aria-pressed',String(cur));
 }
 list.replaceChildren();
 const items=currentRows();
 if(selected&&!items.some(x=>x.name===selected.name))selected=null;
 for(const f of items){
  const li=make('li'),b=make('button','row'),title=make('span','name');
  title.append(icon(f),make('span','label',f.name));
  const date=typeof f.modified==='number'&&Number.isFinite(f.modified)?fmt.format(f.modified):'—';
  b.append(title,make('span','date',date),make('span','size',formatSize(f.size)));
  b.type='button';b.dataset.name=f.name;b.title=f.name;b.setAttribute('aria-pressed',String(f.name===selected?.name));
  b.setAttribute('aria-label',f.name+(f.dir?'，文件夹':'，办公文件'));
  b.onclick=e=>{if(e.isTrusted)choose(f);};
  b.ondblclick=e=>{if(e.isTrusted)openCurrent(f);};
  b.onkeydown=e=>{if(e.isTrusted&&e.key==='Enter'){e.preventDefault();openCurrent(f);}};
  li.append(b);list.append(li);
 }
 if(!ready)$('count').textContent='未连接';
 else if(items.length!==rows.length)$('count').textContent=items.length+' / '+rows.length+' 项'+(clipped?'（部分）':'');
 else $('count').textContent=items.length+' 项'+(clipped?'（部分）':'');
 $('selection').textContent=selected?.name??'';
 buttons();
}
async function load(target,reveal=''){
 const r=await req('browse',{mount,dir:target,details:true,...(reveal?{reveal}:{})});
 if(target!==dir||reveal)$('files').scrollTop=0;
 dir=target;rows=r.rows;clipped=r.truncated;ready=true;
 selected=null;breadcrumb();render();
 if(r.truncated)msg('文件夹较大，仅显示部分条目。请进入更具体的文件夹。');
 else if(!rows.length)msg('这里没有文件夹或支持打开的文件。');
}
function go(target,newIndex=null,refresh=false){
 return task(async()=>{
  await load(target);
  if(!refresh){
   if(newIndex===null){history=history.slice(0,index+1);history.push(target);index=history.length-1;}
   else index=newIndex;
   $('search').value='';render();
  }
 });
}
$('back').onclick=()=>go(history[index-1],index-1);
$('forward').onclick=()=>go(history[index+1],index+1);
$('up').onclick=()=>go(dir.split('/').slice(0,-1).join('/'));
$('reload').onclick=()=>task(async()=>{
 const s=await readShares();mounts=s.mounts??[];
 if(mounts.includes(mount)){rootLabel=mountName(mount);await load(dir);renderShares();return;}
 await refresh(false,mounts);
});
$('open').onclick=e=>{if(e.isTrusted)openCurrent(selected);};
for(const k of ['list','grid'])$(k).onclick=()=>{view=k;render();};
$('search').oninput=render;
$('sort').onchange=()=>{direction=1;render();};
for(const b of $('columns').querySelectorAll('button'))b.onclick=()=>{
 if($('sort').value===b.dataset.sort)direction*=-1;else{$('sort').value=b.dataset.sort;direction=1;}
 render();
};
function fillApps(){
 const el=$('onceApp');el.replaceChildren();
 for(const {name,path} of [{name:'跟随 macOS 默认应用',path:''},...appList]){
  const o=make('option','',name);o.value=path;if(path)o.title=path;el.append(o);
 }
}
$('openAs').onclick=e=>{
 if(!e.isTrusted||!selected||selected.dir)return;
 task(async()=>{const r=await req('applications',{});appList=r.apps??[];fillApps();$('appDialog').returnValue='';$('appDialog').showModal();});
};
$('appDialog').addEventListener('close',()=>{
 if($('appDialog').returnValue==='open'){const app=$('onceApp').value;openCurrent(selected,app?{app}:{});}
});
function mountName(p){return shareLabels.get(p)??(p.split('/').filter(Boolean).at(-1)||p);}
async function readShares(){
 const result=await req('shares',{details:true});
 const entries=result.shares??[], total=new Map(), order=new Map();
 shareEntries=entries;connectionHistory=result.history??connectionHistory;
 renderConnectionHistory();
 for(const r of entries)total.set(r.name,(total.get(r.name)??0)+1);
 shareLabels=new Map(entries.map(r=>{
  const n=(order.get(r.name)??0)+1;order.set(r.name,n);
  return [r.mount,total.get(r.name)>1?r.name+'（'+n+'）':r.name];
 }));
 return result;
}
async function enter(p){
 mount=p;rootLabel=mountName(p);dir='';history=[''];index=0;rows=[];selected=null;ready=false;$('search').value='';
 try{await load('');managing=false;rememberMount();renderShares();buttons();}catch(e){mount='';showMounts();throw e;}
}
function rememberMount(){try{localStorage.setItem(lastMountKey,mount);}catch{}}
function renderShares(){
 const list=$('mountList'), quick=$('quickShares');list.replaceChildren();quick.replaceChildren();
 $('shareSummary').replaceChildren(make('span','shareName',mount?mountName(mount):'共享盘'),make('span','shareCount',' · '+mounts.length+' 盘'));
 $('shareSummary').title=(mount?mountName(mount)+' · ':'')+mounts.length+' 个共享';
 $('switchShare').hidden=mounts.length<1;
 if(mounts.length)list.append(make('div','shareLabel','已连接的共享'));
 for(const p of mounts){
  const shareName=mountName(p);
  for(const parent of [list,quick]){
   const b=make('button','shareEntry',shareName);b.type='button';b.title=p;b.disabled=busy;
   if(p===mount)b.setAttribute('aria-current','true');
   b.onclick=e=>{
    if(!e.isTrusted)return;
    $('switchShare').open=false;
    task(async()=>{if(p===mount&&ready){managing=false;buttons();return;}await enter(p);});
   };
   if(parent===list){
    const wrapper=make('div','shareRow'), stop=make('button','ejectShare','断开');
    stop.type='button';stop.disabled=busy;stop.setAttribute('aria-label','断开 '+shareName);
    stop.title='只断开这台 Mac 的连接，不删除文件';
    stop.onclick=e=>{if(e.isTrusted)void task(()=>disconnectShare(p,shareName),{keepMessage:true});};
    wrapper.append(b,stop);parent.append(wrapper);
   }else parent.append(b);
  }
 }
}
async function disconnectShare(p,label){
 const outcome=await req('disconnect',{mount:p});
 if(!outcome?.disconnected)throw Error('共享盘没有断开。');
 const updated=await readShares();mounts=updated.mounts??[];
 if(!mounts.includes(mount)){
  mount='';rootLabel='共享目录';dir='';history=[''];index=0;rows=[];selected=null;ready=false;clipped=false;$('search').value='';rememberMount();breadcrumb();render();
 }
 showMounts();
 msg('已断开 '+label+'。');
}
function renderConnectionHistory(){
 const list=$('connectionHistory');list.replaceChildren();
 $('historySection').hidden=!connectionHistory.length;
 for(const line of connectionHistory){
  const wrapper=make('div','shareRow historyRow'), button=make('button','shareEntry'), remove=make('button','ejectShare','移除');
  button.type=remove.type='button';button.title=line.address;remove.title='仅清除历史记录，不断开共享';
  button.append(make('strong','',line.name),make('span','historyAddress',line.address));
  button.disabled=remove.disabled=busy;
  button.onclick=e=>{if(e.isTrusted)void task(()=>connectShare(line.address));};
  remove.onclick=e=>{if(e.isTrusted)void task(async()=>{const r=await req('removeHistory',{address:line.address});connectionHistory=r.history??[];renderConnectionHistory();});};
  wrapper.append(button,remove);list.append(wrapper);
 }
}
function showMounts(){
 managing=true;locateExpanded=false;$('switchShare').open=false;renderShares();renderConnectionHistory();renderMappings();buttons();
}
$('addShare').onclick=()=>task(()=>refresh(true));
$('returnFiles').onclick=()=>{if(mount){managing=false;buttons();msg();}};
function renderMappings(){
 const list=$('mappingList'), select=$('localShare');list.replaceChildren();select.replaceChildren();
 for(const root of mounts){
  const option=make('option','',mountName(root));option.value=root;select.append(option);
 }
 $('addMapping').disabled=!mounts.length;
 for(const r of mappings){
  const li=make('li'), remove=make('button','','移除');remove.type='button';
  li.append(make('span','',r.remote+' → '+mountName(r.mount)+(mounts.includes(r.mount)?'':'（未挂载）')),remove);
  remove.onclick=()=>task(async()=>setMappings(mappings.filter(x=>x.remote!==r.remote)));
  list.append(li);
 }
}
$('mappingForm').onsubmit=e=>{
 e.preventDefault();if(!e.isTrusted)return;
 task(async()=>{
  const rule=await req('validateMapping',{remote:$('remoteRoot').value,mount:$('localShare').value});
  const values=mappings.filter(r=>r.remote!==rule.remote);
  if(values.length>=32)throw Error('最多可保存 32 条路径对应关系。');
  await setMappings([...values,rule]);$('remoteRoot').value='';
  msg('路径对应关系已保存。');
 });
};
async function refresh(forceHome=false,known=null){
 mounts=known??(await readShares()).mounts??[];
 if(!forceHome&&mounts.length){
  let preferred=null;try{preferred=localStorage.getItem(lastMountKey);}catch{}
  await enter(mounts.includes(preferred)?preferred:mounts[0]);return;
 }
 showMounts();
}
async function reveal(found){
  const previous={mount,rootLabel,dir,history,index,rows,selected,ready,clipped,managing,search:$('search').value};
  try{
   const s=await readShares();mounts=s.mounts??[];
   mount=found.mount;rootLabel=mountName(mount);
   $('search').value='';
   await load(found.dir,found.file);
   managing=false;buttons();
   history=[''];if(found.dir)history.push(found.dir);index=history.length-1;
   if(found.file){
    const row=rows.find(r=>r.name===found.file);
    if(!row)throw Error('文件不在这个目录里。');
    choose(row);
    msg('已定位共享原件。双击打开，或用底部的「打开方式」。');
    const list=$('files'), item=[...list.querySelectorAll('.row')].find(b=>b.dataset.name===found.file);
    if(item){
     const box=list.getBoundingClientRect(), row=item.getBoundingClientRect();
     list.scrollTop+=row.top-box.top-(list.clientHeight-row.height)/2;
    }
   }else{
    $('files').scrollTop=0;
    msg(found.missingFile?'已定位上一级文件夹，未找到复制路径中的文件。':'已定位共享文件夹。',!!found.missingFile);
   }
   rememberMount();renderShares();
  }catch(e){
   ({mount,rootLabel,dir,history,index,rows,selected,ready,clipped,managing}=previous);
   $('search').value=previous.search;breadcrumb();render();throw e;
  }

}
$('locateForm').onsubmit=e=>{
 e.preventDefault();if(!e.isTrusted)return;
 task(async()=>{
  const value=$('locatePath').value.trim();
  const found=value?await req('locatePath',{path:value,mappings}):await req('locateCopied',{mappings});
  await reveal(found);$('locatePath').value='';setLocatorExpanded(false);
 });
};
let followTimer=null, lastClipboard=null, probing=false, watching=true;
async function checkClipboard(){
 if(!watching||document.visibilityState!=='visible'||probing||busy||$('appDialog').open)return;
 if(document.activeElement===$('locatePath')&&$('locatePath').value)return;
 probing=true;
 try{
  const pending=await req('pendingLocate',{});
  if(pending.found){
   if(!busy&&document.visibilityState==='visible'){
    await task(async()=>{await reveal(pending.found);await req('confirmLocate',{id:pending.id});});
   }
   return;
  }
  if(managing)return;
  const r=await req('watchClipboard',{after:lastClipboard,mappings});
  if(!watching||managing||document.visibilityState!=='visible'||busy||$('appDialog').open)return;
  if(r.found&&(r.found.missingFile||!(mount===r.found.mount&&dir===r.found.dir&&(!r.found.file||selected?.name===r.found.file))))await task(()=>reveal(r.found));
  lastClipboard=r.tag??lastClipboard;
 }catch{}finally{probing=false;}
}
function beginFollowing(){
 watching=true;
 if(!followTimer)followTimer=setInterval(checkClipboard,850);
 void checkClipboard();
}
document.addEventListener('visibilitychange',()=>void checkClipboard());
window.addEventListener('focus',()=>void checkClipboard());
window.addEventListener('pagehide',()=>{watching=false;clearInterval(followTimer);followTimer=null;});
window.addEventListener('pageshow',beginFollowing);
$('detect').onclick=()=>task(()=>refresh(true));
async function connectShare(address){
 const before=(await readShares()).mounts??[];
 const existing=shareEntries.find(r=>r.address===address);
 if(existing){mounts=before;await enter(existing.mount);return;}
 const connected=await req('connect',{address});
 address=connected.address??address;
 $('server').value='';
 msg('请在 macOS 窗口完成连接，完成后会自动进入共享盘。');
 const token=++checking;
 void waitForMount(token,before,address);
}
$('connectForm').onsubmit=e=>{
 e.preventDefault();if(e.isTrusted)void task(()=>connectShare($('server').value.trim()));
};
async function waitForMount(token,before,address){
 try{
  for(let i=0;i<60&&checking===token;i++){
   await new Promise(r=>setTimeout(r,1000));
   const r=await readShares();
   const added=(r.shares??[]).find(x=>!before.includes(x.mount)&&(x.address===address||x.address?.startsWith(address+'/')))?.mount;
   if(added){if(busy)continue;await task(async()=>{mounts=r.mounts;await enter(added);});return;}
  }
  if(checking===token&&managing)msg('没有检测到新增共享盘。若已在 macOS 连好，点一下「刷新」。');
 }catch(e){if(checking===token&&managing)msg(e.message,true);}
}
async function initialize(){
 const r=await req('getMappings',{});
 if(Array.isArray(r.mappings)){mappings=r.mappings;try{localStorage.setItem(mappingKey,JSON.stringify(mappings));}catch{}}
 else if(mappings.length)await req('setMappings',{mappings});
 const auto=await req('getAutoReveal',{});$('autoReveal').checked=!!auto.enabled;
 await refresh();
}
$('autoReveal').onchange=e=>{if(e.isTrusted)void task(async()=>{const r=await req('setAutoReveal',{enabled:$('autoReveal').checked});$('autoReveal').checked=!!r.enabled;});};
try{window.orca.plugin.on('clipboard.located',()=>{void checkClipboard();});}catch{}
render();
void task(initialize).then(beginFollowing);
