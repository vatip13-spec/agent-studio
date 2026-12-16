'use strict';
const {execFile}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const locks=new Set();
function run(cwd,args,timeout=120000){return new Promise((resolve,reject)=>execFile('git',args,{cwd,timeout,windowsHide:true,maxBuffer:8*1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',GIT_SSH_COMMAND:'ssh -oBatchMode=yes -oConnectTimeout=15'}},(err,out,stderr)=>err?reject(new Error((stderr||err.message).replace(/https:\/\/[^\s/@]+:[^\s/@]+@/g,'https://***@').slice(0,6000))):resolve(out)));}
function remoteURL(value){const s=String(value||'').trim();if(!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?\/?$/.test(s)&&!/^git@github\.com:[\w.-]+\/[\w.-]+(?:\.git)?$/.test(s))throw new Error('GitHub 저장소 주소를 입력해 주세요. 예 https://github.com/사용자/저장소.git');return s;}
async function exclusive(folder,fn){const key=fs.realpathSync(folder);if(locks.has(key))throw new Error('이 폴더의 Git 작업이 진행 중입니다.');locks.add(key);try{return await fn(key);}finally{locks.delete(key);}}
async function root(folder){const real=fs.realpathSync(folder);const top=(await run(real,['rev-parse','--show-toplevel'])).trim();if(fs.realpathSync(top)!==real)throw new Error('프로젝트 폴더를 Git 저장소 최상위 폴더로 지정해 주세요.');return real;}
async function status(folder){
 const cwd=fs.realpathSync(folder);try{await run(cwd,['rev-parse','--git-dir']);}catch(e){if(/ENOENT|not found/i.test(e.message))throw new Error('Git을 찾을 수 없습니다. 실행 기기에 Git을 설치해 주세요.');return {isRepo:false,folder:cwd};}
 await root(cwd);
 const raw=await run(cwd,['status','--porcelain=v1','-z','--untracked-files=all']);const parts=raw.split('\0'),files=[];
 for(let i=0;i<parts.length;i++){const row=parts[i];if(!row)continue;const code=row.slice(0,2),name=row.slice(3);const original=/[RC]/.test(code)?parts[++i]:undefined;files.push({status:code,file:name,original});}
 const optional=async args=>{try{return (await run(cwd,args)).trim();}catch{return '';}};
 const [branch,remote,upstream,counts,name,email]=await Promise.all([optional(['symbolic-ref','--short','HEAD']),optional(['config','--get','remote.origin.url']),optional(['rev-parse','--abbrev-ref','@{upstream}']),optional(['rev-list','--left-right','--count','HEAD...@{upstream}']),optional(['config','user.name']),optional(['config','user.email'])]);
 return {isRepo:true,folder:cwd,branch,remote:remote.replace(/https:\/\/[^\s/@]+:[^\s/@]+@/g,'https://***@'),upstream,counts,files,name,email};
}
async function clone(input){const url=remoteURL(input.url),parent=fs.realpathSync(String(input.parent||'')),name=String(input.directory||'').trim();if(!name||name==='.'||name==='..'||! /^[\p{L}\p{N}_. -]+$/u.test(name))throw new Error('새 폴더 이름을 입력해 주세요. 경로 구분자는 사용할 수 없습니다.');return exclusive(parent,async()=>{const target=path.join(parent,name);if(fs.existsSync(target))throw new Error('같은 이름의 폴더가 이미 있습니다. 다른 이름을 지정해 주세요.');await run(parent,['clone','--',url,target]);return {folder:target};});}
async function operate(folder,input){return exclusive(folder,async cwd=>{
 if(input.action==='connect'){
  const url=remoteURL(input.url);try{await root(cwd);}catch(e){const inside=await run(cwd,['rev-parse','--is-inside-work-tree']).catch(()=> '');if(inside.trim()==='true')throw e;await run(cwd,['init']);}
  const exists=await run(cwd,['config','--get','remote.origin.url']).catch(()=> '');if(exists.trim()&&exists.trim()!==url)throw new Error('이미 다른 origin이 연결되어 있습니다. 기존 주소를 확인해 주세요.');if(!exists.trim())await run(cwd,['remote','add','origin',url]);
  for(const [key,value] of [['user.name',input.name],['user.email',input.email]])if(String(value||'').trim())await run(cwd,['config','--local',key,String(value).trim()]);
 }else{
  await root(cwd);const s=await status(cwd);
  if(input.action==='fetch')await run(cwd,['fetch','origin']);
  else if(input.action==='pull'){if(s.files.length)throw new Error('변경 파일을 먼저 커밋한 뒤 최신 내용을 받아 주세요.');if(!s.branch)throw new Error('브랜치를 먼저 선택해 주세요.');await run(cwd,['pull','--ff-only','origin',s.branch]);}
  else if(input.action==='commit'){
   const message=String(input.message||'').trim(),selected=input.files;if(!message||message.length>4000)throw new Error('커밋 메시지를 입력해 주세요.');if(!Array.isArray(selected)||!selected.length)throw new Error('커밋할 파일을 선택해 주세요.');
   const paths=new Set();for(const name of selected){const f=s.files.find(x=>x.file===name);if(!f)throw new Error('파일 상태가 바뀌었습니다. 새로고침해 주세요.');paths.add(f.file);if(f.original)paths.add(f.original);}
   if(paths.size>300)throw new Error('한 번에 300개 이하의 파일을 선택해 주세요.');
   const stage=[];for(const name of paths){if(fs.existsSync(path.join(cwd,name))||await run(cwd,['--literal-pathspecs','ls-files','--error-unmatch','--',name]).then(()=>true,()=>false))stage.push(name);}if(stage.length)await run(cwd,['--literal-pathspecs','add','--',...stage]);await run(cwd,['--literal-pathspecs','commit','--only','-m',message,'--',...paths]);
  }else if(input.action==='push'){remoteURL(s.remote);if(!s.branch)throw new Error('브랜치를 먼저 선택해 주세요.');await run(cwd,['push','--set-upstream','origin',s.branch]);}
  else throw new Error('지원하지 않는 Git 작업입니다.');
 }
 return status(cwd);
});}
function isBusy(folder){try{return locks.has(fs.realpathSync(folder));}catch{return false;}}
module.exports={status,clone,operate,remoteURL,isBusy};
