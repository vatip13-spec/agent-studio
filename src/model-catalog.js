'use strict';
const os=require('node:os');
const readline=require('node:readline');
const{launch,stopProcess,capture}=require('./process-launcher');
const EFFORTS=['minimal','low','medium','high','xhigh','max','ultracode'];
function rpcSession(bin,args,cwd,work,timeout=15000){
 return new Promise((resolve,reject)=>{
  let proc;try{proc=launch(bin,args,{cwd,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32',windowsHide:true});}catch(err){reject(err);return;}
  const pending=new Map();let next=0,done=false,stderr='';
  const rl=readline.createInterface({input:proc.stdout});
  const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);rl.close();stopProcess(proc);for(const p of pending.values())p.reject(err||new Error('모델 조회 연결 종료'));pending.clear();err?reject(err):resolve(value);};
  const timer=setTimeout(()=>finish(new Error('모델 목록 조회 시간이 초과되었습니다. CLI 설치·로그인을 확인해 주세요.')),timeout);
  const send=msg=>{if(!done&&!proc.stdin.destroyed)proc.stdin.write(JSON.stringify(msg)+'\n');};
  const call=(method,params)=>new Promise((resolve,reject)=>{const id=++next;pending.set(id,{resolve,reject});send({jsonrpc:'2.0',id,method,params});});
  rl.on('line',line=>{let m;try{m=JSON.parse(line);}catch{return;}if(m.method&&m.id!==undefined){send({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Model discovery does not execute tools or approve requests'}});return;}const p=pending.get(m.id);if(!p)return;pending.delete(m.id);m.error?p.reject(new Error(m.error.message||'모델 조회 실패')):p.resolve(m.result);});
  proc.stderr.on('data',x=>stderr=(stderr+x).slice(-4000));proc.stdin.on('error',err=>finish(err));proc.on('error',err=>finish(err));proc.on('close',()=>finish(new Error(stderr||'모델 목록을 받기 전에 CLI가 종료되었습니다.')));
  Promise.resolve().then(()=>work({call,notify:(method,params)=>send({method,params})})).then(v=>finish(null,v),finish);
 });
}
function flatten(options){return(options||[]).flatMap(x=>Array.isArray(x.options)?flatten(x.options):[x]);}
function normalize(models){return [...new Map(models.filter(x=>x&&typeof x.id==='string'&&x.id.trim()).map(x=>[x.id,{...x,id:x.id.trim(),name:String(x.name||x.id),efforts:(x.efforts||[]).map(e=>({extra:'xhigh','very high':'xhigh'})[String(e).toLowerCase()]||String(e).toLowerCase()).filter(e=>EFFORTS.includes(e))}])).values()];}
async function codexModels(bin,cwd){return rpcSession(bin,['app-server'],cwd,async({call,notify})=>{
 await call('initialize',{clientInfo:{name:'ai_crossbreeder',title:'AI 교배기',version:'1.6.2'}});notify('initialized');const result=[];let cursor;
 for(let page=0;page<20;page++){const r=await call('model/list',{limit:100,includeHidden:true,...(cursor?{cursor}:{})});for(const m of r.data||[])result.push({id:m.model||m.id,name:m.displayName||m.model||m.id,efforts:(m.supportedReasoningEfforts||[]).map(e=>e.reasoningEffort),defaultEffort:m.defaultReasoningEffort,isDefault:!!m.isDefault,hidden:!!m.hidden});if(!r.nextCursor)return normalize(result);if(r.nextCursor===cursor)throw new Error('모델 목록 페이지가 반복됩니다.');cursor=r.nextCursor;}throw new Error('모델 목록 페이지 한도를 초과했습니다.');
});}
async function agyModels(bin,cwd){
 try{return await rpcSession(bin,['acp','--sandbox'],cwd,async({call})=>{
 await call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'ai_crossbreeder',version:'1.6.2'}});
 const session=await call('session/new',{cwd,mcpServers:[]});const config=session.configOptions||[];const model=config.find(c=>c.id==='model'||c.category==='model');const effort=config.find(c=>['thought_level','thinking_level','effort'].includes(c.id)||c.category==='thought_level');
 const models=normalize((model?flatten(model.options).map(m=>({id:m.value,name:m.name||m.value,isDefault:m.value===model.currentValue,efforts:m.value===model.currentValue&&effort?flatten(effort.options).map(e=>e.value):[]})):(session.models?.availableModels||[]).map(m=>({id:m.modelId,name:m.name||m.modelId}))));if(!models.length)throw new Error('ACP에 모델 선택 목록이 없습니다.');return models;
 });}catch(first){
 const raw=await capture(bin,['models'],{cwd,timeout:8000});let data;try{data=JSON.parse(raw);}catch{}
 if(data){const list=Array.isArray(data)?data:data.models||data.data||[];return normalize(list.map(m=>({id:m.id||m.slug||m.modelId||m.model,name:m.name||m.label||m.displayName})));}
 const rows=raw.replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).map(line=>line.trim()).filter(line=>!/^(models?|id|name|available|slug)\b/i.test(line)).map(line=>line.match(/^([\w.\/-]+)\s+(.+)$/)).filter(Boolean).map(m=>({id:m[1],name:m[2]}));if(!rows.length)throw first;return normalize(rows);
 }
}
async function discoverModels(settings,agent,cwd=os.homedir()){
 const checkedAt=new Date().toISOString();try{
  if(!['agy','codex','claude'].includes(agent))throw new Error('에이전트를 확인해 주세요.');
  if(agent==='claude')return{ok:true,checkedAt,source:'documented-aliases',warning:'Claude Code 공식 별칭입니다. 계정별 사용 가능 목록을 조회한 결과는 아닙니다. 전체 모델 ID를 직접 입력할 수 있습니다.',models:['opus','sonnet','haiku','fable','opusplan'].map(id=>({id,name:id+' · Claude Code 별칭',efforts:[]}))};
  const models=await(agent==='codex'?codexModels(settings.codexPath||'codex',cwd):agyModels(settings.agyPath||'agy',cwd));if(!models.length)throw new Error('CLI에서 모델 목록을 받지 못했습니다. 직접 입력을 사용하거나 새로고침해 주세요.');return{ok:true,checkedAt,source:agent==='codex'?'app-server/model/list':'agy/cli',models};
 }catch(err){return{ok:false,checkedAt,error:err.message,models:[]};}
}
class ModelCatalog{constructor(){this.cache=new Map();}get(settings,agent,cwd,force=false){const key=JSON.stringify([agent,settings[agent+'Path'],cwd]);const old=this.cache.get(key);if(old?.pending)return old.pending;if(!force&&old&&Date.now()-old.at<300000)return Promise.resolve(old.value);const entry={at:Date.now()};entry.pending=discoverModels(settings,agent,cwd).then(value=>{entry.value=value;entry.pending=null;entry.at=Date.now();return value;});this.cache.set(key,entry);return entry.pending;}}
module.exports={ModelCatalog,discoverModels,codexModels,agyModels,normalize};
