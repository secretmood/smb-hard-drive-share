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
export function parseSmbMounts(stdout){
 return stdout.split('\n').flatMap(line=>{
  const parts=line.match(/^(.*?) on (.+) \(smbfs(?:,|\))/);
  if(!parts)return [];
  const [,source,mount]=parts;
  const raw=source.startsWith('//')?source.slice(source.indexOf('/',2)+1):'';
  let name=raw;
  try{name=decodeURIComponent(raw);}catch{}
  if(!name||raw===source||/[\u0000-\u001f\u007f/\\]/.test(name))name=P.basename(mount);
  return [{mount,name}];
 });
}
async function readMountedShares(){
 const {stdout}=await run('/sbin/mount',[],{timeout:5000,maxBuffer:1048576});
 return parseSmbMounts(stdout);
}
export function createHandlers(orca,{isMac=process.platform==='darwin',mountDetails=readMountedShares,
 mount=async()=>(await mountDetails()).map(r=>r.mount),
 open=async(app,f)=>run('/usr/bin/open',app?['-a',app,f]:[f],{timeout:10000}),
 connect=async url=>run('/usr/bin/open',[url],{timeout:10000}), apps=discoverApps,
 unmount=async root=>run('/sbin/umount',[root],{timeout:8000}),
 clipboard=async()=>(await run('/usr/bin/pbpaste',['-Prefer','txt'],{timeout:3000,maxBuffer:32768,env:{...process.env,LC_ALL:'en_US.UTF-8'}})).stdout}={}){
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
 async function resolveCopied(input,routes=[]){
    const volumes=await mount();
    if(!volumes.length) throw Error('还没有连接 SMB 共享，请先连接。');
    let raw=typeof input==='string'?input.trim():'';
    if(!raw||raw.length>4096||/[\u0000-\u001f\u007f]/.test(raw)) throw Error('请输入或复制一个文件或文件夹的完整路径。');
    if(raw.startsWith('file://')){
      try {
        const u=new URL(raw);
        if(u.hostname||u.search||u.hash)throw Error();
        raw=fileURLToPath(u);
      }catch{throw Error('请使用文件的绝对路径，不要用网页链接。');}
    }
    const target=pathKey(raw);
    const explicit=Array.isArray(routes)?routes.slice(0,32).flatMap(r=>{
      try{const item=mapping(r);return [{key:pathKey(item.remote),mount:item.mount}];}catch{return [];}
    }):[];
    const route=[...volumes.map(v=>({key:pathKey(v),mount:v})),...explicit]
      .filter(r=>target.win===r.key.win&&(target.match===r.key.match||target.match.startsWith(r.key.match.endsWith('/')?r.key.match:r.key.match+'/')))
      .sort((a,b)=>b.key.match.length-a.key.match.length)[0];
    if(!route) throw Error(target.win?'还没设置该 Windows 路径的对应共享盘。':'路径不在已连接的 SMB 共享盘。');
    const match=route.mount;
    const relative=validate(target.full.slice(route.key.full.length).replace(/^\/+/,''),true);
    let stat;
    try { stat=await fs.stat(await rooted(await share(match),relative)); }
    catch(e){if(e.code==='ENOENT')throw Error('共享盘里找不到这个路径，请核对名称或确认文件有没有移动。');throw e;}
    if(stat.isDirectory()) return {mount:match,dir:relative};
    if(!stat.isFile()||!office.test(relative)||P.basename(relative).startsWith('~$'))throw Error('这不是支持打开的共享文档。');
    const dir=P.dirname(relative);
    return {mount:match,dir:dir==='.'?'':dir,file:P.basename(relative)};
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
    try { await connect(u.href); } catch { throw Error('无法启动 macOS 共享连接，请检查地址后重试。'); }
    return {ok:true};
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
  locatePath:async({path,mappings}={})=>resolveCopied(path,mappings),
  locateCopied:async({mappings}={})=>{
    let raw;
    try{raw=await clipboard();}catch{throw Error('读不到已复制的文本，请重新复制或粘贴路径。');}
    return resolveCopied(raw,mappings);
  },
  watchClipboard:async(input)=>{
    if(!isMac)return {};
    let raw;
    try{raw=await clipboard();}catch{return {};}
    if(typeof raw!=='string'||raw.length>4096)return {tag:null};
    const tag=createHash('sha256').update(raw).digest('hex');
    if(input?.baseline===true||tag===input?.after)return {tag};
    try{return {tag,found:await resolveCopied(raw,input?.mappings)};}catch{return {tag};}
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
export default function activate(orca){
 for(const [name,fn] of Object.entries(createHandlers(orca))) orca.panels.handle(name,fn);
}
