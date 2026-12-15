> AGY 초기 버전의 원본 인수인계 기록입니다. 현재 버전의 기능·검증 범위는 루트 README.md를 확인하세요.

# Codex 인수인계 가이드 (HANDOFF_FOR_CODEX)

이 문서는 **AGY × Codex Studio**의 현재까지의 구현 상태와 설계 원칙, 그리고 **Codex가 이어서 완성해야 할 작업 목록**을 정리한 인수인계서입니다.

---

## 1. 프로젝트 목표 및 사용자 페르소나

- **목표**: Google **Antigravity CLI (`agy`)**와 OpenAI **Codex CLI (`codex`)**를 하나의 로컬 GUI 프로그램으로 연결해, 사용자가 터미널(CMD)을 열거나 명령어를 외우지 않고도 두 AI가 **자동 협업(계획 → 제작 → 교차 검수 → 자동 보완)** 하도록 만드는 것.
- **핵심 사용자**: 전문 개발자가 아닌 **바이브코더(Vibe Coder)**.
  - 화면에 전문 용어(`read-only`, `workspace-write`, `NDJSON`, `VERDICT`, raw diff 등)를 직접 노출하지 말고 쉬운 한국어로 안내해야 합니다.
  - 개발자용 상세 로그/CLI 명령/Diff는 접이식(`details`)이나 서랍/모달 안에 숨겨 두는 현재 UX 원칙을 유지해 주세요.

---

## 2. 반드시 지켜야 할 공식 허용 범위 & 보안 원칙

1. **공식 비대화형 CLI 프로토콜만 사용**
   - **Antigravity CLI (`agy`)**: `agy --input-format stream-json --output-format stream-json` + `stdin` NDJSON 메시지, 세션 재개는 `--conversation <id>`
   - **Codex CLI (`codex`)**: `codex exec --json -` + `stdin` 프롬프트 전달, 세션 재개는 `codex exec -C <dir> --sandbox <mode> --json resume <thread_id> -` (`-C`와 `--sandbox`가 `resume` 앞에 와야 함)
   - 폐기된 `--full-auto` 플래그는 사용하지 마세요.
2. **인증·권한 우회 금지**
   - 사용자가 로컬 PC에서 미리 로그인한 `agy` / `codex login` (또는 `CODEX_API_KEY`) 세션을 그대로 재사용합니다. 토큰 파일 직접 파싱/추출 금지.
   - 분석·검수 단계는 항상 읽기 전용(`agy`: `--mode plan --sandbox`, `codex`: `--sandbox read-only`)을 강제하고, `--dangerously-skip-permissions`는 읽기 전용 단계에서 절대 켜지 마세요.
3. **로컬 전용 보안**
   - 서버는 반드시 `127.0.0.1` 루프백에만 바인딩하고, 쉘 문자열 결합 대신 `child_process.spawn` 인자 배열 + `stdin` 파이프를 유지하세요.

---

## 3. 현재 구현된 파일 구조 (외부 npm 의존성 0개 · Node.js 18+)

```text
agy-codex-studio/
├── package.json                  # npm start / npm test (의존성 없음)
├── server.js                     # 127.0.0.1:4318 HTTP + SSE 실시간 스트리밍 서버
├── start.bat / start.sh          # Windows / macOS·Linux 원클릭 실행 런처
├── README.md                     # 사용자 안내서
├── HANDOFF_FOR_CODEX.md          # 현재 문서 (Codex 인수인계서)
├── src/
│   ├── env-check.js              # agy, codex, git 설치 여부 및 agy models 자동 탐지
│   ├── git-utils.js              # 작업 폴더 검증, git status/diff 수집
│   ├── store.js                  # .studio-data/settings.json, history.json 로컬 저장
│   ├── orchestrator.js           # 자동 협업 루프(Plan→Build→Review→Fix), 병렬 비교, 단독 실행, 승인 게이트
│   └── adapters/
│       ├── agy-adapter.js        # Antigravity CLI 공식 stream-json 어댑터
│       ├── codex-adapter.js      # Codex CLI 공식 exec --json / resume 어댑터
│       └── mock-adapter.js       # CLI 미설치 환경용 체험(Dry-Run) 시뮬레이션 어댑터
├── public/
│   ├── index.html                # 바이브코더 친화 중앙 집중형 GUI (함께 만들기 / 두 AI에게 묻기 / 한 AI만 쓰기)
│   ├── styles.css                # 따뜻한 라이트 톤 Vanilla CSS 디자인 시스템
│   └── app.js                    # SSE 수신, 마크다운 렌더링, 4단계 진행바, 아이디어 카드, 서랍/모달 제어
└── tests/
    └── orchestrator.test.js      # node:test 기반 단위/통합 테스트 7건 (현재 7/7 통과)
```

---

## 4. 현재 완료된 검증 상태

- `npm test` 실행 시 **7/7 테스트 모두 통과**
  - `agy` / `codex` 공식 플래그 생성 및 최소 권한 가드 검증
  - NDJSON / JSONL 스트림 파서 검증
  - `Plan → Build → Review #1 (CHANGES_REQUESTED) → Fix #1 (resume) → Review #2 (APPROVED)` 자동 루프 검증
  - 중간 확인(승인 게이트) 일시정지 및 프롬프트/메모 반영 검증
- 브라우저 GUI 종단 점검 완료 (콘솔 에러 0건, 마크다운 렌더링, 4단계 진행바, 완료 배너, 설정 모달 확인).
- **주의**: 개발 환경(리모트 리눅스 VM)에 `agy`와 `codex` 바이너리가 설치되어 있지 않아, **실제 로컬 `agy`·`codex` 바이너리 호출은 아직 실환경에서 테스트하지 못했습니다** (시뮬레이션 모드로만 검증됨).

---

## 5. Codex가 이어서 진행하면 좋은 우선 작업 목록

1. **[최우선] 실제 로컬 `agy` + `codex` CLI 연동 실전 테스트 및 Windows 호환성 보강**
   - 실제 `agy --version`, `codex --version`, `agy --input-format stream-json --output-format stream-json`, `codex exec --json -` 실행 시 출력 포맷이나 stderr 처리에 어긋나는 부분이 있는지 확인하고 [src/adapters/agy-adapter.js](src/adapters/agy-adapter.js)와 [src/adapters/codex-adapter.js](src/adapters/codex-adapter.js)를 보정해 주세요.
   - 특히 Windows(`win32`)에서 `spawn(..., { shell: true })` 사용 시 경로에 공백이 있거나 `stdin` 종료 처리에서 문제가 생기지 않는지 확인해 주세요.
2. **작업 폴더 선택기(Folder Picker) 추가**
   - 현재는 설정 모달에서 경로를 직접 타이핑해야 합니다. 바이브코더를 위해 OS 기본 폴더 선택창(예: Windows PowerShell `FolderBrowserDialog`, macOS `osascript`, Linux `zenity` 또는 간단한 GUI 폴더 탐색 모달)으로 클릭해서 폴더를 고를 수 있게 해주세요.
3. **안심 되돌리기(Undo / 스냅샷) 기능**
   - 코드 수정(Build/Fix) 단계 실행 전 자동으로 Git 체크포인트(또는 임시 백업)를 만들어 두고, 결과가 마음에 안 들면 완료 카드에서 **"방금 수정 되돌리기"** 버튼 한 번으로 원복할 수 있게 추가해 주세요.
4. **협업 완료 후 이어서 수정 요청(Follow-up) 기능**
   - 현재 완료 카드에는 `새 작업 시작하기`만 있습니다. 방금 끝난 협업 결과에 이어서 "버튼 색깔만 파란색으로 바꿔줘"처럼 추가 요청을 바로 이어갈 수 있게 해주세요.
5. **실행 기록 상세 보기**
   - 현재 기록 서랍(`history-drawer`)에는 요약 목록만 표시됩니다. 항목을 클릭하면 과거 협업 대화 내용을 다시 펼쳐볼 수 있게 해주세요.
6. **(선택) 독립 데스크톱 앱 패키징**
   - 사용자가 원한다면 `start.bat` 대신 Electron 등으로 더블 클릭 실행 가능한 단일 앱으로 감싸는 구성도 고려할 수 있습니다.

---

## 6. 시작 명령어

```bash
cd agy-codex-studio
npm test     # 기존 7개 테스트 확인
npm start    # http://127.0.0.1:4318 로컬 서버 실행
```
