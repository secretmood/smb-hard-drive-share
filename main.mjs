import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile), P=path.posix;
const office=/\.(docx|doc|xlsx|xls|pptx|ppt|wps|et|dps|pdf|txt|md|csv|tsv|rtf|odt|ods|odp|png|jpe?g|gif|webp|tiff?)$/i;
function rel(root,target,p=P){
  const r=p.relative(root,target);
  if(r==='..'||r.startsWith('..'+p.sep)||p.isAbsolute(r)) throw Error('文件不在配置的共享目录内。');
  return r;
}
function absolute(s){if(typeof s!=='string'||!P.isAbsolute(s)||/[\r\n\0]/.test(s)) throw Error('请输入完整绝对路径。');return P.normalize(s);}
async function rooted(root,r){
  let f=root;
  for(const name of r.split('/').filter(Boolean)){
    if(name==='.'||name==='..'||/[\0\\]/.test(name)) throw Error('路径无效。');
    f=P.join(f,name);
    const st=await fs.lstat(f);
    if(st.isSymbolicLink()) throw Error('不打开符号链接。');
  }
  const real=await fs.realpath(f);
  rel(root,real);
  return real;
}
export function parseSmbMounts(stdout, withAddress=false){
 return stdout.split('\n').flatMap(line=>{
  const parts=line.match(/^(.*?) on (.+) \(smbfs(?:,|\))/);
  if(!parts)return [];
  const [,source,mount]=parts;
  const raw=source.startsWith('//')?source.slice(source.indexOf('/',2)+1):'';
  let name=raw;
  try{name=decodeURIComponent(raw);}catch{}
  if(!name||raw===source||/[\u0000-\u001f\u007f/\\]/.test(name))name=P.basename(mount);
  const address=mountAddress(source);
  return [{mount,name,...(withAddress&&address?{address}:{})}];
 });
}
async function readClipboardSnapshot(){
 // Native pasteboard sequence distinguishes a second copy of identical text. No text is saved.
 const jxa='ObjC.import("AppKit"); var p=$.NSPasteboard.generalPasteboard; var v=p.stringForType($.NSPasteboardTypeString); var t=v?ObjC.unwrap(v):""; JSON.stringify({count:Number(p.changeCount),text:typeof t==="string"&&t.length<=4096?t:""});';
 try{
  const {stdout}=await run('/usr/bin/osascript',['-l','JavaScript','-e',jxa],{timeout:3000,maxBuffer:32768});
  const r=JSON.parse(stdout);if(Number.isFinite(r.count)&&typeof r.text==='string')return r;
 }catch{}
 return (await run('/usr/bin/pbpaste',['-Prefer','txt'],{timeout:3000,maxBuffer:32768,env:{...process.env,LC_ALL:'en_US.UTF-8'}})).stdout;
}
function clipboardText(value){return typeof value==='string'?value:value?.text;}
async function readMountedShares(){
 const {stdout}=await run('/sbin/mount',[],{timeout:5000,maxBuffer:1048576});
 return parseSmbMounts(stdout,true);
}
export function createHandlers(orca,{isMac=process.platform==='darwin',mountDetails=readMountedShares,
 mount=async()=>(await mountDetails()).map(r=>r.mount),
 open=async(app,f)=>run('/usr/bin/open',app?['-a',app,f]:[f],{timeout:10000}),
 connect=async url=>run('/usr/bin/open',[url],{timeout:10000}), apps=discoverApps,
 unmount=async root=>run('/sbin/umount',[root],{timeout:8000}),
 clipboard=readClipboardSnapshot,wait=ms=>new Promise(r=>setTimeout(r,ms)),reconnectPolls=40}={}){
 async function share(value){
   if(!isMac) throw Error('请在 macOS 的 Orca 桌面端使用。');
   const root=absolute(value);
   if(!(await mount()).includes(root)) throw Error('共享已断开，请重新连接。');
   return fs.realpath(root);
 }
 function pathKey(raw){
    if(!raw||raw.length>4096||/[\u0000-\u001f\u007f]/.test(raw))
      throw Error('请输入或复制一个文件或文件夹的完整路径。');
    if(/^[a-z]:[\\/]/i.test(raw)){
      const tail=raw.slice(3).split(/[\\/]+/).filter(Boolean);
      if(tail.some(k=>k==='..'||k==='.'||/[<>:"|?*]/.test(k)))throw Error('Windows 路径无效。');
      const full=raw[0].toUpperCase()+':/'+tail.join('/');
      return {full,match:full.toLowerCase(),win:true};
    }
    if(!P.isAbsolute(raw)||raw.split('/').includes('..')||raw.includes('\\'))
      throw Error('请输入或复制文件或文件夹的完整路径。');
    const full=absolute(raw).replace(/\/+$/,'')||'/';
    return {full,match:full,win:false};
 }
 function mapping(input){
    const remote=typeof input?.remote==='string'?input.remote.trim():'';
    const local=typeof input?.mount==='string'?input.mount.trim():'';
    const key=pathKey(remote);
    if(key.full==='/'||key.full==='/Volumes')throw Error('请选择具体的共享文件夹，不要使用系统根目录。');
    return {remote:key.win?key.full.replace(/\//g,'\\'):key.full,mount:absolute(local)};
 }
 function copiedKey(input){
    let raw=typeof input==='string'?input.trim():'';
    if(!raw||raw.length>4096||/[\u0000-\u001f\u007f]/.test(raw)) throw Error('请输入或复制一个文件或文件夹的完整路径。');
    if(raw.startsWith('file://')){
      try {
        const u=new URL(raw);
        if(u.hostname||u.search||u.hash)throw Error();
        raw=fileURLToPath(u);
      }catch{throw Error('请使用文件的绝对路径，不要用网页链接。');}
    }
    return pathKey(raw);
 }
 async function resolveCopied(input,routes=[],onlyExplicit=false){
    const volumes=await mount();
    if(!volumes.length) throw Error('还没有连接 SMB 共享，请先连接。');
    const target=copiedKey(input);
    const explicit=Array.isArray(routes)?routes.slice(0,32).flatMap(r=>{
      try{const item=mapping(r);return [{key:pathKey(item.remote),mount:item.mount}];}catch{return [];}
    }):[];
    const route=[...(onlyExplicit?[]:volumes.map(v=>({key:pathKey(v),mount:v}))),...explicit]
      .filter(r=>target.win===r.key.win&&(target.match===r.key.match||target.match.startsWith(r.key.match.endsWith('/')?r.key.match:r.key.match+'/')))
      .sort((a,b)=>b.key.match.length-a.key.match.length)[0];
    if(!route) throw Error(target.win?'还没设置该 Windows 路径的对应共享盘。':'路径不在已连接的 SMB 共享盘。');
    const match=route.mount;
    const relative=validate(target.full.slice(route.key.full.length).replace(/^\/+/,''),true);
    let stat;
    try { stat=await fs.stat(await rooted(await share(match),relative)); }
    catch(e){
      if(e.code!=='ENOENT')throw e;
      // A stale file link may still point to an existing shared folder. Do not guess a file.
      if(relative&&office.test(relative)&&!P.basename(relative).startsWith('~$')){
        const parent=P.dirname(relative), dir=parent==='.'?'':parent;
        const folder=await rooted(await share(match),dir).catch(()=>null);
        if(folder&&(await fs.stat(folder).catch(()=>null))?.isDirectory())
          return {mount:match,dir,missingFile:true};
      }
      throw Error('共享盘里找不到这个路径，请核对名称或确认文件有没有移动。');
    }
    if(stat.isDirectory()) return {mount:match,dir:relative};
    if(!stat.isFile()||!office.test(relative)||P.basename(relative).startsWith('~$'))throw Error('这不是支持打开的共享文档。');
    const dir=P.dirname(relative);
    return {mount:match,dir:dir==='.'?'':dir,file:P.basename(relative)};
 }
 // Only reconnect a single unambiguous address that was previously mounted successfully.
 function historyMatch(input,routes,history){
    const target=copiedKey(input), candidates=[];
    const matches=key=>target.win===key.win&&(target.match===key.match||target.match.startsWith(key.match.endsWith('/')?key.match:key.match+'/'));
    for(const row of Array.isArray(history)?history:[]){
      const address=normalizeAddress(row?.address);if(!address)continue;
      let name;try{name=decodeURIComponent(new URL(address).pathname.slice(1));}catch{continue;}
      if(!name||/[\/\\\x00-\x1f]/.test(name))continue;
      const roots=[P.join('/Volumes',name)];
      if(typeof row.mount==='string'&&/^\/Volumes\/[^/]+$/.test(row.mount))roots.push(row.mount);
      if(/^[A-Za-z]$/.test(name))roots.push(name.toUpperCase()+':/');
      for(const item of Array.isArray(routes)?routes:[]){
        try{const r=mapping(item);if(roots.includes(r.mount))roots.push(r.remote);}catch{}
      }
      for(const root of new Set(roots)){
        let key;try{key=pathKey(root);}catch{continue;}
        if(!matches(key))continue;
        try{validate(target.full.slice(key.full.length).replace(/^\/+/,''),true);}catch{continue;}
        candidates.push({address,root:key.win?key.full.replace(/\//g,'\\'):key.full,length:key.match.length});
      }
    }
    candidates.sort((a,b)=>b.length-a.length);
    if(!candidates.length)return null;
    const best=candidates.filter(c=>c.length===candidates[0].length);
    if(new Set(best.map(c=>c.address)).size!==1)return null;
    return best[0];
 }
 let connecting=null;
 async function resolveWithHistory(input,routes,history){
    const candidate=historyMatch(input,routes,history);
    if(!candidate)return resolveCopied(input,routes);
    {
      const {address,root}=candidate;
      const getCurrent=async()=>(await mountDetails()).find(r=>normalizeAddress(r.address)===address);
      let entry=await getCurrent();
      if(!entry){
        // Coalesce the panel and worker if they request the same connection.
        if(connecting&&connecting.address!==address)throw Error('正在恢复另一个共享盘，请稍后重试。');
        if(!connecting){
          const promise=(async()=>{
            await connect(address);
            for(let i=0;i<reconnectPolls;i++){
              const mounted=await getCurrent();if(mounted)return mounted;
              await wait(1000);
            }
            throw Error('历史 SMB 连接没有恢复，请检查网络或在 macOS 完成登录。');
          })();
          connecting={address,promise};
          promise.finally(()=>{if(connecting?.promise===promise)connecting=null;}).catch(()=>{});
        }
        entry=await connecting.promise;
      }
      // macOS may assign a different mount name after reconnect; use the actual mount.
      const adjusted=[{remote:root,mount:entry.mount},...(routes??[]).filter(r=>r.remote!==root)];
      return resolveCopied(input,adjusted,true);
    }
 }
 return {
  shares:async(input)=>{
    if(!isMac)return input?.details?{mounts:[],shares:[]}:{mounts:[]};
    if(!input?.details)return {mounts:await mount()};
    const [mounts,entries]=await Promise.all([mount(),mountDetails()]);
    return {mounts,shares:entries.filter(r=>mounts.includes(r.mount))};
  },
  applications:async()=>({apps:await apps().catch(()=>[])}),
  connect:async(input)=>{
    let u; try { u=new URL(input?.address); } catch { throw Error('请输入 SMB 地址，例如 smb://服务器/共享名。'); }
    if(!isMac||u.protocol!=='smb:'||!u.hostname||u.username||u.password||u.search||u.hash||/[\u0000-\u001f\u007f]/.test(input.address)) throw Error('请输入不含账号或密码的 SMB 地址。凭据由 macOS 处理。');
    const address=normalizeAddress(input.address);if(!address)throw Error('请输入有效的 SMB 地址。');
    try { await connect(address); } catch { throw Error('无法启动 macOS 共享连接，请检查地址后重试。'); }
    return {ok:true,address};
  },
  disconnect:async({mount:requested}={})=>{
    if(!isMac)throw Error('请在 macOS 的 Orca 桌面端断开共享。');
    const root=absolute(requested);
    if(!(await mount()).includes(root))return {disconnected:true,already:true};
    try{await unmount(root);}catch(e){
      if(!(await mount()).includes(root))return {disconnected:true,already:true};
      if(/busy|ebusy|正在使用|忙碌/i.test(String(e.stderr??'')+' '+String(e.message??'')))
        throw Error('这个共享盘正在使用。请保存并关闭相关文件或窗口，再断开。');
      if(e.killed)throw Error('共享盘没有及时回应，没有强制断开。请稍后重试。');
      throw Error('macOS 未能正常推出这个共享盘。你可以在 Finder 中查看原因。');
    }
    if((await mount()).includes(root))throw Error('共享盘仍然连接，未执行强制断开。');
    return {disconnected:true};
  },
  validateMapping:async(input)=>{
    const route=mapping(input);
    await share(route.mount);
    return route;
  },
  locatePath:async({path,mappings,history}={})=>history?resolveWithHistory(path,mappings,history):resolveCopied(path,mappings),
  locateCopied:async({mappings,history}={})=>{
    let raw;
    try{raw=clipboardText(await clipboard());}catch{throw Error('读不到已复制的文本，请重新复制或粘贴路径。');}
    return history?resolveWithHistory(raw,mappings,history):resolveCopied(raw,mappings);
  },
  watchClipboard:async(input)=>{
    if(!isMac)return {};
    let raw,snapshot;
    try{snapshot=await clipboard();raw=clipboardText(snapshot);}catch{return {};}
    if(typeof raw!=='string'||raw.length>4096)return {tag:null};
    const tag=createHash('sha256').update(String(snapshot?.count??'')+'\0'+raw).digest('hex');
    if(input?.baseline===true||tag===input?.after)return {tag};
    try{
      const found=input?.history?await resolveWithHistory(raw,input.mappings,input.history):await resolveCopied(raw,input?.mappings);
      if(input?.history){const next=await clipboard();if(String(next?.count??'')!==String(snapshot?.count??'')||clipboardText(next)!==raw)return {tag};}
      return {tag,found};
    }catch{return {tag};}
  },
  browse:async(input)=>{
    const root=await share(input?.mount);
    const dir=validate(input?.dir??'',true);
    const target=await rooted(root,dir);
    const rows=[];
    const stream=await fs.opendir(target);
    let scanned=0, truncated=false;
    for await (const d of stream){
       if(++scanned>10000||rows.length>=800){truncated=true;break;}
       if(d.name.startsWith('.')||d.name.startsWith('~$')||/[\0\\]/.test(d.name)) continue;
       if(d.isDirectory()) rows.push({name:d.name,dir:true});
       else if(d.isFile()&&office.test(d.name)) rows.push({name:d.name,dir:false});
    }
    if(input?.reveal){
      const name=validate(input.reveal,false);
      if(name.includes('/')||!office.test(name)||name.startsWith('~$'))throw Error('文件名无效。');
      if(!rows.some(r=>r.name===name)){
        const pinned=await fs.lstat(await rooted(root,dir?dir+'/'+name:name));
        if(!pinned.isFile())throw Error('共享盘里找不到这个文件。');
        rows.push({name,dir:false});
      }
    }
    rows.sort((a,b)=>Number(b.dir)-Number(a.dir)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
    if(input?.details===true){
      // Bounded probing avoids flooding a network mount. A file may disappear between list and stat.
      for(let i=0;i<rows.length;i+=12) await Promise.all(rows.slice(i,i+12).map(async row=>{
        try {
          const stat=await fs.lstat(P.join(target,row.name));
          if((row.dir&&stat.isDirectory())||(!row.dir&&stat.isFile())){
            row.modified=stat.mtimeMs;
            if(!row.dir) row.size=stat.size;
          }
        } catch {/* A move or permissions change does not make the whole directory fail. */}
      }));
    }
    return {rows,truncated};
  },
  open:async(input)=>{
    const root=await share(input?.mount), r=validate(input?.file,false);
    if(!office.test(r)||P.basename(r).startsWith('~$')) throw Error('不支持这种文件类型。');
    const f=await rooted(root,r);
    if(!(await fs.stat(f)).isFile()) throw Error('请选择文件。');
    const app=input?.app?await validateApp(input.app,apps):null;
    const readOnly=await fs.access(f,constants.W_OK).then(()=>false,()=>true);
    try { await open(app,f); } catch { throw Error(app?'无法用所选应用打开原件。请检查应用或换一个。':'系统无法打开原件。可在「打开方式」选择已安装的应用。'); }
    return {opened:true,readOnly};
  }
 };
}
async function discoverApps(){
 const candidates=new Set();
 const roots=['/Applications','/Applications/Utilities','/System/Applications','/System/Applications/Utilities',P.join(homedir(),'Applications')];
 try {
  const {stdout}=await run('/sbin/mount',[],{timeout:5000,maxBuffer:1048576});
  const names=stdout.split('\n').flatMap(x=>{const m=x.match(/ on (\/Volumes\/[^/]+) \((apfs|hfs|exfat|msdos)(?:,|\))/);return m?[m[1]]:[];});
  for(const dir of names)for(const name of ['Applications','应用程序'])roots.push(P.join(dir,name));
 }catch{}
 await Promise.all(roots.map(async root=>{
  for(const entry of await fs.readdir(root).catch(()=>[])) if(/\.app$/i.test(entry)) candidates.add(P.join(root,entry));
 }));
 const rows=await Promise.all([...candidates].sort().slice(0,600).map(async app=>{
  try { if(!(await fs.stat(P.join(app,'Contents','Info.plist'))).isFile())return null; }catch{return null;}
  return {path:app,name:P.basename(app,'.app')};
 }));
 return rows.filter(Boolean).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
}
async function validateApp(app,discover){
 const p=absolute(app);
 if(!/\.app$/i.test(p)||!(await discover()).some(row=>row.path===p)||!(await fs.stat(p)).isDirectory()) throw Error('应用已不存在或不在本机应用列表中，请重新选择。');
 return p;
}
function validate(r,allowEmpty){
 if(typeof r!=='string'||r.length>4096||P.isAbsolute(r)||(!r&&!allowEmpty)||
 r.split('/').some(x=>x==='..'||x==='.'||x.startsWith('.')||/[\r\n\0\\]/.test(x))) throw Error('路径无效。');
 return r;
}
const MAP_KEY='smb-mappings-v1', HISTORY_KEY='smb-connection-history-v1';
export function normalizeAddress(value){
 const raw=typeof value==='string'?value.trim():'';
 if(!raw||raw.length>2048||/[\u0000-\u001f\u007f]/.test(raw))return null;
 try{
  const u=new URL(raw);
  if(u.protocol!=='smb:'||!u.hostname||u.username||u.password||u.search||u.hash)return null;
  const names=u.pathname.split('/').filter(Boolean).map(s=>decodeURIComponent(s));
  if(names.some(s=>s==='.'||s==='..'||/[\x00-\x1f\x7f/\\]/.test(s)))return null;
  return 'smb://'+u.hostname.toLowerCase()+(u.port?':'+u.port:'')+(names.length?'/'+names.map(encodeURIComponent).join('/'):'');
 }catch{return null;}
}
export function mountAddress(source){
 if(typeof source!=='string'||!source.startsWith('//'))return null;
 const split=source.indexOf('/',2);
 if(split<0)return null;
 const host=source.slice(2,split).split('@').at(-1);
 const share=source.slice(split+1);
 if(!host||!share)return null;
 return normalizeAddress('smb://'+host+'/'+share.replace(/ /g,'%20'));
}
export function mergeHistory(saved,entries,seen=new Set(),now=Date.now()){
 const all=new Map();
 for(const r of Array.isArray(saved)?saved:[]){
  const address=normalizeAddress(r?.address);
  if(address)all.set(address,{address,name:typeof r.name==='string'?r.name.slice(0,200):address,lastConnected:Number.isFinite(r.lastConnected)?r.lastConnected:0,...(typeof r.mount==='string'&&/^\/Volumes\/[^/]+$/.test(r.mount)?{mount:r.mount}:{})});
 }
 for(const row of entries??[]){
  const address=normalizeAddress(row.address);
  if(!address)continue;
  const previous=all.get(address);
  const mount=typeof row.mount==='string'&&/^\/Volumes\/[^/]+$/.test(row.mount)?row.mount:previous?.mount;
  if(!seen.has(address)||mount!==previous?.mount)all.set(address,{address,name:String(row.name||address).slice(0,200),lastConnected:!seen.has(address)?now:previous?.lastConnected??now,...(mount?{mount}:{})});
 }
 return [...all.values()].sort((a,b)=>b.lastConnected-a.lastConnected).slice(0,30);
}
export function createBackgroundWatcher({watch,enabled,open,mappings=async()=>[],now=()=>Date.now()}){
 let last=null,busy=false,stopped=false,failedTag=null,failures=0,retryAt=0;
 return {
  async tick(){
   if(stopped||busy)return;
   busy=true;
   try{
    if(!(await enabled())){last=null;failedTag=null;failures=0;retryAt=0;return;}
    const baseline=last===null;
    const r=await watch({after:last,baseline,mappings:baseline?[]:await mappings()});
    if(stopped||!(await enabled()))return;
    if(!baseline&&r.found){
      if(failedTag!==r.tag){failedTag=r.tag;failures=0;retryAt=0;}
      if(now()<retryAt)return;
      try{await open(r.found);failedTag=null;failures=0;}
      catch{
        failures++;
        if(failures<5){retryAt=now()+Math.min(1500*failures,6000);return;}
        failedTag=null;failures=0;
      }
    }
    if(r.tag)last=r.tag;
   }catch{}finally{busy=false;}
  },
  stop(){stopped=true;}
 };
}
async function revealPanel(){
 // The supported local Orca CLI changes only the sidebar; it never brings Orca to the foreground.
 // Use the actual running Orca bundle, not a caller-specific hard-coded absolute path.
 const outer=process.execPath.match(/^(.*?\.app)\/Contents\//)?.[1];
 const embedded=outer?P.join(outer,'Contents/Resources/bin/orca'):null;
 let cli=embedded;
 if(!cli||!await fs.access(cli,constants.X_OK).then(()=>true,()=>false)){
  const env=process.env.ORCA_CLI_COMMAND;
  cli=env&&P.isAbsolute(env)&&await fs.access(env,constants.X_OK).then(()=>true,()=>false)?env:'orca';
 }
 const {stdout}=await run(cli,['plugin','list','--environment','local','--json'],{timeout:5000,maxBuffer:1024*1024});
 const plugins=JSON.parse(stdout)?.result?.plugins??[];
 const self=plugins.filter(p=>p.pluginKey?.endsWith('.smb-originals')&&p.version==='0.4.18'&&['idle','running'].includes(p.status));
 if(self.length!==1)throw Error('Cannot identify unique enabled SMB plugin.');
 const opened=await run(cli,['plugin','open',self[0].pluginKey,'--panel','smb-originals','--environment','local','--json'],{timeout:5000,maxBuffer:65536});
 if(JSON.parse(opened.stdout)?.ok!==true)throw Error('Local Orca sidebar did not open.');
}
let runtimeTimer=null, runtimeWatcher=null;
export default function activate(orca){
 const handlers=createHandlers(orca);
 const seen=new Set();
 let historyBusy=Promise.resolve(),pending=null,pendingSequence=0;
 const getHistory=async()=>mergeHistory(await orca.storage.get(HISTORY_KEY),[]);
 const locatePath=handlers.locatePath, locateCopied=handlers.locateCopied;
 handlers.locatePath=async input=>locatePath({...input,history:await getHistory()});
 handlers.locateCopied=async input=>locateCopied({...input,history:await getHistory()});
 const refreshHistory=async entries=>{
  const next=historyBusy.then(async()=>{
   const previous=await getHistory(), next=mergeHistory(previous,entries,seen);
   seen.clear();for(const r of entries)if(r.address)seen.add(r.address);
   if(JSON.stringify(next)!==JSON.stringify(previous))await orca.storage.set(HISTORY_KEY,next);
   return next;
  });
  historyBusy=next.catch(()=>{});return next;
 };
 const shares=handlers.shares;
 handlers.shares=async input=>{
  const r=await shares(input);
  if(!input?.details)return r;
  return {...r,history:await refreshHistory(r.shares??[])};
 };
 handlers.removeHistory=async({address}={})=>{
  const target=normalizeAddress(address);if(!target)throw Error('无效连接。');
  const next=historyBusy.then(async()=>{
   const rows=(await getHistory()).filter(r=>r.address!==target);
   await orca.storage.set(HISTORY_KEY,rows);return {history:rows};
  });historyBusy=next.catch(()=>{});return next;
 };
 handlers.getMappings=async()=>({mappings:await orca.storage.get(MAP_KEY)});
 handlers.setMappings=async({mappings}={})=>{
  const clean=Array.isArray(mappings)?mappings.slice(0,32).filter(r=>typeof r?.remote==='string'&&typeof r.mount==='string'&&r.remote.length<=4096&&r.mount.length<=4096):[];
  await orca.storage.set(MAP_KEY,clean);return {ok:true};
 };
 handlers.pendingLocate=async()=>{if(pending&&Date.now()-pending.at>=60000)pending=null;return pending?{found:pending.found,id:pending.id}:{found:null};};
 handlers.confirmLocate=async({id}={})=>{if(pending?.id===id)pending=null;return {ok:true};};
 handlers.showPanel=async()=>{await revealPanel();return {ok:true};};
 handlers.getAutoReveal=async()=>({enabled:await orca.settings.get('autoReveal')===true});
 handlers.setAutoReveal=async({enabled}={})=>{
  await orca.settings.set('autoReveal',enabled===true);return {enabled:enabled===true};
 };
 for(const [name,fn] of Object.entries(handlers))orca.panels.handle(name,fn);
 // The useful status-bar command keeps this worker warm using Orca's supported lifecycle.
 orca.commands.register('smb.show',async()=>{await revealPanel();return 'SMB 硬盘共享已打开';});
 runtimeWatcher=createBackgroundWatcher({watch:async input=>handlers.watchClipboard({...input,history:input.baseline?null:await getHistory()}),enabled:async()=>process.platform==='darwin'&&await orca.settings.get('autoReveal')===true,
  mappings:async()=>await orca.storage.get(MAP_KEY)??[],
  open:async found=>{pending={found,at:Date.now(),id:++pendingSequence};try{await revealPanel();orca.log('SMB: valid shared path opened plugin sidebar');orca.panels.post('clipboard.located',null);}catch(e){pending=null;orca.log('SMB: sidebar reveal failed; will retry');throw e;}}
 });
 let lastHistory=0;
 const tick=()=>{
  void runtimeWatcher.tick();
  if(process.platform==='darwin'&&Date.now()-lastHistory>=15000){lastHistory=Date.now();void readMountedShares().then(refreshHistory).catch(()=>{});}
 };
 runtimeTimer=setInterval(tick,850);
 tick();
}
export function deactivate(){
 if(runtimeTimer)clearInterval(runtimeTimer);
 runtimeTimer=null;runtimeWatcher?.stop();runtimeWatcher=null;
}
