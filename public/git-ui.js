'use strict';
let gitProjectId='',gitBusy=false;
document.querySelector('#modal').addEventListener('cancel',event=>{if(gitBusy)event.preventDefault();});
function gitAuthHelp(){return `<details><summary>GitHub 인증 · Windows / Termux</summary><p class="help">Git 인증은 프로그램을 실행하는 기기에 저장됩니다. 기존 Git 인증 또는 SSH 키가 있으면 그대로 사용합니다. GitHub CLI로 연결하려면 아래 명령을 실행 기기의 터미널에서 한 번 실행하세요.</p><pre class="raw-output">gh auth login --hostname github.com --git-protocol https --web\ngh auth setup-git --hostname github.com</pre><p class="help">GitHub CLI가 없으면 Windows는 <code>winget install --id GitHub.cli</code>, Termux는 <code>pkg install gh</code>로 설치합니다. 로그인 뒤 프로그램을 다시 실행하세요. 비공개 저장소는 읽기 권한, 업로드는 쓰기 권한이 필요합니다.</p></details>`;}
function gitCloneForm(){
 modal('GitHub에서 프로젝트 가져오기',`<form id="git-clone-form"><div class="field"><label>GitHub 저장소 주소</label><input id="git-url" required placeholder="https://github.com/사용자/저장소.git"></div><div class="field"><label>저장할 상위 폴더</label><div class="input-row"><input id="git-parent" required placeholder="실행 기기의 폴더"><button type="button" data-action="git-pick-parent">폴더 선택</button></div></div><div class="field"><label>새 폴더 이름</label><input id="git-directory" required placeholder="my-project"></div><p class="help">선택한 상위 폴더 안에 새 폴더를 만들고 저장소를 내려받습니다. 같은 이름의 기존 폴더는 덮어쓰지 않습니다.</p>${gitAuthHelp()}<p id="git-feedback" role="status"></p><div class="modal-footer"><button class="primary" type="submit">가져오고 프로젝트 만들기</button></div></form>`,'GITHUB');
}
async function gitPanel(id){
 gitProjectId=id||state.projectId;if(!gitProjectId)throw new Error('프로젝트를 먼저 선택해 주세요.');
 modal('Git · GitHub', '<p role="status">저장소 상태를 확인하고 있습니다…</p>','PROJECT');
 const p=state.data.projects.find(p=>p.id===gitProjectId);
 try{const data=await api('/api/projects/'+gitProjectId+'/git');gitRender(data,p);}catch(e){$('#modal-body').innerHTML='<p class="help">'+esc(e.message)+'</p>'+gitAuthHelp();}
}
function gitRender(data,p){
 const connected=data.isRepo&&data.remote;
 $('#modal-body').innerHTML=`<div class="git-panel"><p class="help">${esc(p?.name)} · ${esc(data.folder)}</p>${data.isRepo?`<p><b>${esc(data.branch||'브랜치 없음')}</b> · ${esc(data.upstream||'원격 추적 브랜치 없음')}</p><p class="git-remote">${esc(data.remote||'연결한 GitHub 저장소 없음')}</p><p class="help">앞섬 / 뒤처짐 ${esc(data.counts||'확인되지 않음')} · 마지막 원격 조회 기준</p>`:'<p>이 폴더에 Git 저장소를 만들고 GitHub 주소를 연결할 수 있습니다.</p>'}
 <details ${!connected?'open':''}><summary>저장소 연결 · 커밋 작성자</summary><form id="git-connect-form"><div class="field"><label>GitHub 저장소 주소</label><input id="git-connect-url" required value="${esc(data.remote||'')}" placeholder="https://github.com/사용자/저장소.git"></div><div class="input-row"><div class="field"><label>작성자 이름</label><input id="git-author" value="${esc(data.name||'')}" required></div><div class="field"><label>작성자 이메일</label><input id="git-email" type="email" value="${esc(data.email||'')}" required></div></div><p class="help">GitHub에서 만든 저장소의 주소를 입력하세요. 작성자 정보는 이 프로젝트에만 저장합니다. 새 로컬 폴더는 빈 GitHub 저장소에 연결하세요.</p><button type="submit">연결 및 작성자 저장</button></form></details>
 ${data.isRepo?`<div class="git-actions"><button type="button" data-action="git-refresh">새로고침</button><button type="button" data-action="git-op" data-op="fetch" ${!connected?'disabled':''}>원격 상태 조회</button><button type="button" data-action="git-op" data-op="pull" ${!connected?'disabled':''}>최신 내용 받기</button></div><form id="git-commit-form"><b>변경 파일 ${data.files.length}개</b><p class="help">커밋할 파일을 선택하세요. 비밀키·환경 설정 파일이 포함되지 않았는지 확인해 주세요.</p><div class="git-files">${data.files.map(f=>`<label class="git-file"><input type="checkbox" name="git-file" value="${esc(f.file)}"><code>${esc(f.status)}</code><span>${esc(f.file)}${f.original?' ← '+esc(f.original):''}</span></label>`).join('')||'<p class="help">변경된 파일이 없습니다.</p>'}</div><div class="field"><label>커밋 메시지</label><input id="git-message" required maxlength="4000" placeholder="변경한 내용을 적어 주세요"></div><button type="submit" ${!data.files.length?'disabled':''}>선택 파일 커밋</button></form><div class="modal-footer"><span class="help">커밋을 마친 뒤 GitHub에 올립니다.</span><button class="primary" type="button" data-action="git-op" data-op="push" ${!connected?'disabled':''}>GitHub에 업로드</button></div>`:''}
 <p id="git-feedback" role="status"></p>${gitAuthHelp()}</div>`;
}
async function gitOperation(action,extra={}){
 if(gitBusy)return;gitBusy=true;const id=gitProjectId;const box=$('#modal-body');const disabled=[...box.querySelectorAll('button,input')].map(el=>[el,el.disabled]);disabled.forEach(([el])=>el.disabled=true);$('#git-feedback').textContent=action==='push'?'GitHub에 업로드하고 있습니다…':'Git 작업을 처리하고 있습니다…';
 try{const data=await api('/api/projects/'+id+'/git',{action,...extra});if(gitProjectId===id&&$('#git-feedback')){gitRender(data,state.data.projects.find(p=>p.id===id));$('#git-feedback').textContent='완료했습니다.';}}
 catch(e){if($('#git-feedback'))$('#git-feedback').textContent=e.message;disabled.forEach(([el,was])=>el.disabled=was);}
 finally{gitBusy=false;}
}
document.addEventListener('submit',async event=>{
 const form=event.target;
 if(!['git-clone-form','git-connect-form','git-commit-form'].includes(form.id))return;
 event.preventDefault();if(gitBusy)return;
 if(form.id==='git-connect-form')return gitOperation('connect',{url:$('#git-connect-url').value,name:$('#git-author').value,email:$('#git-email').value});
 if(form.id==='git-commit-form')return gitOperation('commit',{message:$('#git-message').value,files:[...form.querySelectorAll('[name="git-file"]:checked')].map(el=>el.value)});
 gitBusy=true;const button=form.querySelector('[type="submit"]');button.disabled=true;$('#git-feedback').textContent='저장소를 내려받고 있습니다…';
 try{const p=await api('/api/git/clone',{url:$('#git-url').value,parent:$('#git-parent').value,directory:$('#git-directory').value});$('#modal').close();await refresh();await switchProject(p.id);toast('GitHub 프로젝트를 가져왔습니다.');}
 catch(e){if($('#git-feedback'))$('#git-feedback').textContent=e.message;button.disabled=false;}finally{gitBusy=false;}
});
