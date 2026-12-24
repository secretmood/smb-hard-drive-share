import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHandlers,parseSmbMounts,normalizeAddress,mountAddress,mergeHistory,createBackgroundWatcher} from './main.mjs';
test('browse mounted shares only; open original with system or chosen app',async()=>{
 const base=await mkdtemp(join(tmpdir(),'orca-smb-'));
 try{
  const vol=join(base,'共享盘'), project=join(vol,'项目'), app=join(base,'Sample.app');
  await mkdir(vol);await mkdir(project);await mkdir(app);
  const file=join(project,'测试.xlsx');
  await writeFile(file,'sample');
  await mkdir(join(project,'子目录'));await writeFile(join(project,'文档.pdf'),'example');
  await writeFile(join(project,'evil.sh'),'');await writeFile(join(project,'~$lock.xlsx'),'');
  await symlink(file,join(vol,'alias.xlsx'));await symlink(project,join(vol,'alias-dir'));
  let mounts=[vol], calls=[];
  const h=createHandlers(null,{isMac:true,mount:async()=>mounts,apps:async()=>[{path:app,name:'Sample'}],open:async(...a)=>calls.push(a)});
  assert.deepEqual(await h.shares(),{mounts:[vol]});
  assert.deepEqual((await h.browse({mount:vol})).rows.map(r=>r.name),['项目']);
  const rows=(await h.browse({mount:vol,dir:'项目',details:true})).rows;
  assert.equal(rows.length,3);assert.ok(rows.every(r=>Number.isFinite(r.modified)));
  await h.open({mount:vol,file:'项目/测试.xlsx'});
  await h.open({mount:vol,file:'项目/测试.xlsx',app});
  assert.deepEqual(calls,[[null,await realpath(file)],[app,await realpath(file)]]);
  for(const f of ['../outside.xlsx','/tmp/escape.xlsx','alias.xlsx','alias-dir/测试.xlsx','项目/evil.sh','项目/~$lock.xlsx'])await assert.rejects(h.open({mount:vol,file:f}));
  await assert.rejects(h.open({mount:vol,file:'项目/测试.xlsx',app:'/tmp/Unlisted.app'}));
  await assert.rejects(h.browse({mount:project}),/断开/);
  mounts=[];await assert.rejects(h.open({mount:vol,file:'项目/测试.xlsx'}),/断开/);
 }finally{await rm(base,{recursive:true,force:true});}
});
test('hand off only SMB URLs without credentials to the system',async()=>{
 const seen=[];
 const h=createHandlers(null,{isMac:true,connect:async u=>seen.push(u)});
 await h.connect({address:'smb://example.local/share'});
 for(const address of ['file:///etc/passwd','smb://user:secret@example.local/share','smb://example.local/share?token=x','smb://example.local/share#x'])await assert.rejects(h.connect({address}));
 assert.deepEqual(seen,['smb://example.local/share']);
});
test('locate copied document or directory, never opens or searches outside its mounted share',async()=>{
 const base=await mkdtemp(join(tmpdir(),'orca-clipboard-path-'));
 try{
  const share=join(base,'卷 资料'), dir=join(share,'项目','交付'); await mkdir(dir,{recursive:true});
  const name='卫生人才“测试”（新版）.docx', full=join(dir,name);
  await writeFile(full,'sample');await symlink(full,join(dir,'alias.docx'));
  let copy=full, calls=0;
  const h=createHandlers(null,{isMac:true,mount:async()=>[share],clipboard:async()=>copy,open:async()=>{calls++;}});
  assert.deepEqual(await h.locateCopied(),{mount:share,dir:'项目/交付',file:name});
  assert.deepEqual((await h.browse({mount:share,dir:'项目/交付',reveal:name})).rows.map(r=>r.name),[name]);
  copy=dir;assert.deepEqual(await h.locateCopied(),{mount:share,dir:'项目/交付'});
  for(const bad of ['https://host/file',join(base,'卷 资料2','copy.docx'),full+'\n'+full,join(dir,'alias.docx')]){
    copy=bad;await assert.rejects(h.locateCopied());
  }
  copy=join(dir,'缺失.docx');
  assert.deepEqual(await h.locateCopied(),{mount:share,dir:'项目/交付',missingFile:true});
  assert.deepEqual((await h.watchClipboard({after:'other'})).found,{mount:share,dir:'项目/交付',missingFile:true});
  copy=join(dir,'不存在的子目录','缺失.docx');await assert.rejects(h.locateCopied());
  assert.equal(calls,0);
 }finally{await rm(base,{recursive:true,force:true});}
});
test('automatic mode takes baseline and ignores unchanged and non-path clipboard texts',async()=>{
 const vol=await mkdtemp(join(tmpdir(),'orca-watch-'));
 try{
  const file=join(vol,'实际文件.docx');await writeFile(file,'x');
  let text=file;
  const h=createHandlers(null,{isMac:true,mount:async()=>[vol],clipboard:async()=>text});
  assert.equal((await h.locatePath({path:file})).file,'实际文件.docx');
  const a=await h.watchClipboard({baseline:true});assert.deepEqual(Object.keys(a),['tag']);
  assert.deepEqual(await h.watchClipboard({after:a.tag}),a);
  for(const value of ['这是段聊天', '请查看 '+file, file+'\n评论','https://example.com/file','/tmp/example.docx']){
   text=value;assert.equal((await h.watchClipboard({after:a.tag})).found,undefined);
  }
  text=file;const w=await h.watchClipboard({after:'different'});assert.equal(w.found.file,'实际文件.docx');
 }finally{await rm(vol,{recursive:true,force:true});}
});
test('automatic tracking switches between two shares; alternate roots stay scoped',async()=>{
 const base=await mkdtemp(join(tmpdir(),'orca-multi-smb-'));
 try {
  const a=join(base,'工作'), b=join(base,'资料-1');
  const remote='/Volumes/资料服务器/共享';
  for(const v of [a,b]){await mkdir(join(v,'项目'),{recursive:true});await writeFile(join(v,'项目','记录.docx'),'fixture');}
  let mounted=[a,b], clip=join(a,'项目','记录.docx');
  const h=createHandlers(null,{isMac:true,mount:async()=>mounted,clipboard:async()=>clip});
  const rule=await h.validateMapping({remote,mount:b});
  const a1=await h.watchClipboard({mappings:[rule]});assert.equal(a1.found.mount,a);
  clip=join(b,'项目','记录.docx');
  assert.equal((await h.watchClipboard({after:a1.tag,mappings:[rule]})).found.mount,b);
  clip=remote+'/项目/记录.docx';
  assert.deepEqual((await h.watchClipboard({mappings:[rule]})).found,{mount:b,dir:'项目',file:'记录.docx'});
  assert.equal((await h.locateCopied({mappings:[rule]})).mount,b);
  for(const value of ['请看 '+clip,remote+'备份/项目/记录.docx',remote+'/../记录.docx']){
   clip=value;assert.equal((await h.watchClipboard({mappings:[rule],after:'other'})).found,undefined);
  }
  clip=remote+'/项目/记录.docx';mounted=[a];
  await assert.rejects(h.locateCopied({mappings:[rule]}),/断开/);
  await assert.rejects(h.validateMapping({remote:'/Volumes',mount:a}),/具体/);
 }finally{await rm(base,{recursive:true,force:true});}
});
test('mapped Windows drive roots select the actual matching SMB shares',async()=>{
 const base=await mkdtemp(join(tmpdir(),'orca-win-roots-'));
 try{
  const d=join(base,'ExampleShareD'), e=join(base,'ExampleShareE');
  for(const m of [d,e]){await mkdir(join(m,'资料'),{recursive:true}); await writeFile(join(m,'资料','说明.docx'),'sample');}
  let clip='d:\\资料\\说明.docx';
  const h=createHandlers(null,{isMac:true,mount:async()=>[d,e],clipboard:async()=>clip});
  const dr=await h.validateMapping({remote:'D:\\',mount:d}), er=await h.validateMapping({remote:'E:\\',mount:e});
  const mappings=[dr,er];
  const first=await h.watchClipboard({mappings});assert.deepEqual(first.found,{mount:d,dir:'资料',file:'说明.docx'});
  clip='E:\\资料\\说明.docx';assert.deepEqual((await h.watchClipboard({mappings,after:first.tag})).found,{mount:e,dir:'资料',file:'说明.docx'});
  assert.deepEqual(await h.locatePath({path:'E:\\',mappings}),{mount:e,dir:''});
  for(const path of ['D:资料\\说明.docx','Z:\\资料\\说明.docx','D:\\资料\\..\\说明.docx','D:\\资料\\说明.docx:other']){
   await assert.rejects(h.locatePath({path,mappings}));
  }
 }finally{await rm(base,{recursive:true,force:true});}
});
test('SMB display name comes from share, not the macOS mountpoint',async()=>{
 const lines=[
 '//account@192.0.2.10/D on /Volumes/192.0.2.10 (smbfs, nodev, nosuid)',
 '//account@192.0.2.10/E on /Volumes/192.0.2.10-1 (smbfs, nodev, nosuid)',
 '//account@host/%E8%B5%84%E6%96%99%20A on /Volumes/资料 A (smbfs)',
 '//account@192.0.2.11/Engineering on /Volumes/192.0.2.11 (smbfs)',
 '/dev/disk3s1 on /Volumes/外置盘 (apfs, local)'
 ].join('\n');
 const details=parseSmbMounts(lines);
 assert.deepEqual(details,[{mount:'/Volumes/192.0.2.10',name:'D'},{mount:'/Volumes/192.0.2.10-1',name:'E'},{mount:'/Volumes/资料 A',name:'资料 A'},{mount:'/Volumes/192.0.2.11',name:'Engineering'}]);
 const h=createHandlers(null,{isMac:true,mountDetails:async()=>details});
 const r=await h.shares({details:true});
 assert.deepEqual(r.shares,details);assert.equal(r.mounts.length,4);
});
test('disconnect targets only mounted SMB, refuses busy, and verifies removal',async()=>{
 const example='/Volumes/Example', sibling='/Volumes/Other';
 let mounts=[example,sibling],busy=true,calls=[];
 const h=createHandlers(null,{isMac:true,mount:async()=>mounts,unmount:async name=>{
  calls.push(name);if(busy)throw Object.assign(Error('umount: Resource busy'),{stderr:'Device busy'});
  mounts=mounts.filter(m=>m!==name);
 }});
 assert.deepEqual(await h.disconnect({mount:'/Volumes/LocalDisk'}),{disconnected:true,already:true});
 await assert.rejects(h.disconnect({mount:'relative'}),/绝对路径/);
 assert.deepEqual(calls,[]);
 await assert.rejects(h.disconnect({mount:example}),/正在使用/);
 assert.deepEqual(mounts,[example,sibling]);
 busy=false;assert.deepEqual(await h.disconnect({mount:example}),{disconnected:true});
 assert.deepEqual(mounts,[sibling]);
 assert.deepEqual(calls,[example,example]);
 const still=createHandlers(null,{isMac:true,mount:async()=>[sibling],unmount:async()=>{}});
 await assert.rejects(still.disconnect({mount:sibling}),/仍然连接/);
});

test('mount history retains successful shared addresses but never credentials',()=>{
 const records=parseSmbMounts('//myuser:secret@server/D on /Volumes/D (smbfs, nodev)\n//user@server/%E8%B5%84%E6%96%99%20A on /Volumes/资料 A (smbfs)',true);
 assert.deepEqual(records.map(r=>r.address),['smb://server/D','smb://server/%E8%B5%84%E6%96%99%20A']);
 assert.equal(normalizeAddress('smb://user:pass@server/D'),null);
 const first=mergeHistory([],records,new Set(),100);
 assert.equal(first.length,2);assert.ok(!JSON.stringify(first).includes('secret'));
 assert.deepEqual(mergeHistory(first,[],new Set(),200),first);
 const next=mergeHistory(first,[records[0]],new Set(),300);
 assert.equal(next[0].address,'smb://server/D');assert.equal(next[0].lastConnected,300);
 assert.equal(next.length,2);
});
test('background path detection seeds baseline, ignores text, opens once on valid file, stops when disabled',async()=>{
 const root=await mkdtemp(join(tmpdir(),'orca-smb-background-'));
 try{
  const file=join(root,'document.docx');await writeFile(file,'sample');
  let clipboard=file,enabled=true,calls=[];
  const h=createHandlers(null,{isMac:true,mount:async()=>[root],clipboard:async()=>clipboard});
  const watcher=createBackgroundWatcher({watch:h.watchClipboard,enabled:async()=>enabled,open:async f=>calls.push(f)});
  await watcher.tick();assert.equal(calls.length,0);
  clipboard='普通文字';await watcher.tick();assert.equal(calls.length,0);
  clipboard=file;await watcher.tick();await watcher.tick();assert.deepEqual(calls,[{mount:root,dir:'',file:'document.docx'}]);
  enabled=false;clipboard='other';await watcher.tick();clipboard=file;await watcher.tick();assert.equal(calls.length,1);
  enabled=true;await watcher.tick();assert.equal(calls.length,1);
  watcher.stop();
 }finally{await rm(root,{recursive:true,force:true});}
});

test('identical content copied again produces a distinct clipboard tag',async()=>{
 const base=await mkdtemp(join(tmpdir(),'orca-smb-repeat-'));
 try{
  const f=join(base,'same.docx');await writeFile(f,'fixture');let seq=4;
  const h=createHandlers(null,{isMac:true,mount:async()=>[base],clipboard:async()=>({count:seq,text:f})});
  const first=await h.watchClipboard({baseline:true});seq++;
  const next=await h.watchClipboard({after:first.tag});assert.equal(next.found.file,'same.docx');
  assert.notEqual(next.tag,first.tag);assert.equal((await h.watchClipboard({after:next.tag})).found,undefined);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('background retries a transient sidebar failure without requiring another copy',async()=>{
 let tag='base', clock=0, calls=0;const found={mount:'/Volumes/example',dir:'project',missingFile:true};
 const watcher=createBackgroundWatcher({now:()=>clock,enabled:async()=>true,watch:async({after,baseline})=>({tag,...(!baseline&&after!==tag?{found}:{})}),open:async()=>{if(++calls===1)throw Error('temporary');}});
 await watcher.tick();tag='new';await watcher.tick();assert.equal(calls,1);
 await watcher.tick();assert.equal(calls,1);clock=1500;await watcher.tick();assert.equal(calls,2);
 await watcher.tick();assert.equal(calls,2);watcher.stop();
});

test('reconnect a unique historical share, resolve actual renamed mount, do not mount other shares',async()=>{
 const root=await mkdtemp(join(tmpdir(),'orca-reconnect-'));
 try{
  await mkdir(join(root,'project'));await writeFile(join(root,'project','a.docx'),'x');
  let mounted=[],calls=[],seq=1,clipboard='/Volumes/Share/project/a.docx';
  const history=[{address:'smb://server/Share',name:'Share'},{address:'smb://other/D',name:'D'}];
  const h=createHandlers(null,{isMac:true,mountDetails:async()=>mounted,clipboard:async()=>({count:seq,text:clipboard}),connect:async a=>{calls.push(a);mounted=[{address:a,mount:root,name:'Share'}]},wait:async()=>{}});
  const baseline=await h.watchClipboard({baseline:true,history});assert.equal(calls.length,0);
  seq++;let result=await h.watchClipboard({after:baseline.tag,history});
  assert.deepEqual(result.found,{mount:root,dir:'project',file:'a.docx'});assert.deepEqual(calls,['smb://server/Share']);
  seq++;await h.watchClipboard({after:result.tag,history});assert.equal(calls.length,1);
  mounted=[];clipboard='/Volumes/Share/project/missing.docx';seq++;
  result=await h.watchClipboard({after:'old',history});assert.deepEqual(result.found,{mount:root,dir:'project',missingFile:true});assert.equal(calls.length,2);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('unknown, malformed or ambiguous historical paths do not establish connections',async()=>{
 let calls=[],clipboard='';const history=[{address:'smb://one/D',name:'D'},{address:'smb://two/D',name:'D'},{address:'smb://one/Share',name:'Share'}];
 const h=createHandlers(null,{isMac:true,mountDetails:async()=>[],clipboard:async()=>clipboard,connect:async a=>calls.push(a),wait:async()=>{},reconnectPolls:1});
 for(const x of ['ordinary text','/Volumes/unknown/a.docx','/Volumes/Share/../bad.docx','/Volumes/D/a.docx','D:\\a.docx','smb://attacker/Share/a.docx','/Volumes/Share/a.docx\ntext']){
  clipboard=x;assert.equal((await h.watchClipboard({history,after:'old'})).found,undefined);
 }
 assert.deepEqual(calls,[]);
});
test('history reconnect uses mapped Windows drive and times out without repeatedly opening login',async()=>{
 const root=await mkdtemp(join(tmpdir(),'orca-reconnect-win-'));
 try{
  await writeFile(join(root,'A.docx'),'x');let mounts=[],calls=0,waits=0;
  const history=[{address:'smb://server/D',name:'D'}];
  const h=createHandlers(null,{isMac:true,mountDetails:async()=>mounts,connect:async()=>{calls++;},wait:async()=>{if(++waits===2)mounts=[{mount:root,address:'smb://server/D'}]},reconnectPolls:4});
  assert.deepEqual(await h.locatePath({path:'D:\\A.docx',history}),{mount:root,dir:'',file:'A.docx'});assert.equal(calls,1);
  mounts=[];waits=10;
  await assert.rejects(h.locatePath({path:'D:\\A.docx',history}),/没有恢复/);assert.equal(calls,2);
 }finally{await rm(root,{recursive:true,force:true});}
});
