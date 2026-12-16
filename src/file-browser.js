'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runtimeInfo } = require('./network-access');
function readableDirectory(dir) {
  try { return fs.statSync(dir).isDirectory() && (fs.accessSync(dir, fs.constants.R_OK | fs.constants.X_OK), true); } catch { return false; }
}
function expandHome(dir, home) { return dir === '~' ? home : /^~[/\\]/.test(dir) ? path.join(home, dir.slice(2)) : dir; }
async function browse(dir, { home = os.homedir(), env = process.env, platform = process.platform, rememberedPath = '' } = {}) {
  const termux = runtimeInfo(env,platform).platform === 'android-termux';
  const locations = [{ label: termux ? 'Termux 홈' : '홈', path: home, available: readableDirectory(home) }];
  let shared = '', storageNotice = '';
  if (termux) {
    shared = [path.join(home,'storage','shared'),'/sdcard'].find(readableDirectory) || path.join(home,'storage','shared');
    const downloads = [path.join(home,'storage','downloads'),path.join(shared,'Download')].find(readableDirectory) || path.join(home,'storage','downloads');
    locations.unshift({label:'폰 공유 저장소',path:shared,available:readableDirectory(shared)}, {label:'다운로드',path:downloads,available:readableDirectory(downloads)});
    storageNotice = readableDirectory(shared) ? '실행 기기의 폰 공유 저장소입니다. 개발 도구 설치·실행이 필요한 프로젝트는 Termux 홈을 권장합니다.' : '폰 공유 저장소를 열 수 없습니다. Termux에서 termux-setup-storage를 실행하고 Android 저장소 권한을 허용해 주세요.';
  }
  let fallbackNotice = '';
  const explicit = typeof dir === 'string' && !!dir.trim();
  let target;
  if (explicit) target=path.resolve(expandHome(dir,home));
  else if(rememberedPath && readableDirectory(rememberedPath)) target=path.resolve(rememberedPath);
  else {
    if(rememberedPath)fallbackNotice='이전에 열었던 폴더에 접근할 수 없어 기본 위치를 열었습니다.';
    target=path.resolve(termux && readableDirectory(shared)?shared:home);
  }
  let entries;
  try {
    entries=fs.readdirSync(target,{withFileTypes:true}).filter(x=>!x.name.startsWith('.')&&x.name!=='node_modules').map(x=>{
      let directory=x.isDirectory(), unavailable=false;
      if(x.isSymbolicLink())try{directory=fs.statSync(path.join(target,x.name)).isDirectory();}catch{unavailable=true;}
      return {name:x.name,directory,unavailable,path:path.join(target,x.name)};
    }).sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name)).slice(0,400);
  } catch(err) {
    const reason=['EACCES','EPERM'].includes(err.code)?'폴더 접근 권한이 없습니다.':'폴더를 열 수 없습니다.';
    throw new Error(reason+' '+target+(termux?' 폰 저장소라면 termux-setup-storage와 Android 저장소 권한을 확인해 주세요.':''));
  }
  const drives=platform==='win32'?'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(x=>x+':\\').filter(x=>fs.existsSync(x)):['/'];
  return {path:target,parent:path.dirname(target),drives,locations,entries,termux,notice:[fallbackNotice,storageNotice].filter(Boolean).join('\n')};
}
async function createDirectory(parent,name){
  if(typeof parent!=='string'||!path.isAbsolute(parent))throw new Error('폴더를 열고 다시 시도해 주세요.');
  if(typeof name!=='string'||!name.trim()||name==='.'||name==='..'||/[<>:"/\\|?*\x00-\x1f]/.test(name)||/[. ]$/.test(name)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name))throw new Error('올바른 새 폴더 이름을 입력해 주세요. 경로 구분자와 특수 문자는 사용할 수 없습니다.');
  try{
    const base=await fs.promises.realpath(parent);if(!(await fs.promises.stat(base)).isDirectory())throw new Error('상위 폴더를 찾을 수 없습니다.');
    const target=path.join(base,name);await fs.promises.mkdir(target);return {path:target};
  }catch(err){if(err.code==='EEXIST')throw new Error('같은 이름의 파일이나 폴더가 이미 있습니다.');if(['EACCES','EPERM','EROFS'].includes(err.code))throw new Error('이 위치에 폴더를 만들 권한이 없습니다. 폰 저장소라면 Android 저장소 권한을 확인해 주세요.');if(err.code==='ENOENT')throw new Error('상위 폴더를 찾을 수 없습니다. 폴더를 다시 열어 주세요.');throw err;}
}
module.exports={browse,readableDirectory,createDirectory};
