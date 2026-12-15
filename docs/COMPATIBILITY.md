# 실행 기기·접속 기기 호환 점검

AI 교배기 1.6.0 · 2026-12-15

## 조합별 앱 구현 범위

이 표는 코드와 HTTP 프로토콜 점검에 따른 구현 범위이며 모든 실물 기기에서 통과했다는 뜻은 아닙니다. 각 칸의 연결에는 Tailscale 경로와 권한·브라우저·서버 유지 조건이 적용됩니다.

| 실행 기기 | Windows/macOS/Linux 브라우저 | Android 브라우저 | iPhone/iPad 브라우저 |
| --- | --- | --- | --- |
| Windows | 구현 지원 | 구현 지원 | 구현 지원 |
| macOS | 구현 지원 | 구현 지원 | 구현 지원 |
| Linux | 구현 지원 | 구현 지원 | 구현 지원 |
| Android Termux + 시스템 VPN | 구현 지원 · 주소 감지/수신 조건부 | 동일 | 동일 |
| Android Termux + userspace 데몬 | localhost 전달 경로 구현 | 동일 | 동일 |
| iOS/iPadOS 자체 서버 설치 | 지원 대상 아님 | 지원 대상 아님 | 지원 대상 아님 |

브라우저는 같은 HTTP·JSON API와 SSE를 사용하고 OS/브라우저 User-Agent로 실행 모델을 바꾸지 않습니다. 접속 기기에 CLI는 필요하지 않습니다. 실행 기기에서 Node.js 18 이상, 프로젝트 접근 권한, 선택한 CLI의 실행·로그인이 필요합니다. 오래된 브라우저는 지원을 보장하지 않습니다. dialog·structuredClone·EventSource 등 현대 브라우저 기능을 사용합니다.

## 발견한 문제와 보완

- 기존 Tailscale 지원은 IP 직접 바인딩만 고려하여 userspace 전달 경로의 Host가 등록되지 않았습니다. userspace 모드를 추가해 127.0.0.1 전달을 받습니다.
- Termux의 VPN 인터페이스가 tun0 등으로 나타나는 경우를 감지에 포함했습니다. 자동 인터페이스 열람이 차단되면 자신의 IP를 설정 화면에서 지정합니다.
- 별도 tailscaled 소켓을 사용하는 환경을 위해 소켓 경로 설정을 추가했습니다.
- 접속 설정은 실행 기기에 저장하고 재실행 때 반영합니다. 환경 변수는 저장값보다 우선합니다.
- UI·현재 안내문·실행 로그·오류 메시지의 PC 한정 표현을 실행 기기로 수정했습니다.
- 모바일 브라우저가 다시 활성화되면 상태·사용량을 갱신하고 작성 중인 요청은 유지합니다. HTTP에서 Clipboard API가 없을 때의 선택 기반 복사 대체 경로도 유지합니다.

## CLI별 실행 환경 조건

| CLI | Windows/macOS/Linux | Android Termux |
| --- | --- | --- |
| AGY | 해당 OS용 공식 설치와 로그인 필요 | 공식 변경 기록에 네이티브 Android Termux 바이너리가 명시됨. 앱에서 쓰는 ACP/샌드박스 등은 설치 버전에서 실제 동작해야 함 |
| Codex | 공식 README에 해당 OS 설치 경로 안내 | 확인한 공식 README는 Android를 별도 지원 대상으로 명시하지 않음. 설치한 바이너리의 exec/app-server와 샌드박스 동작을 직접 확인해야 함 |
| Claude Code | 공식 요구사항의 OS/아키텍처·버전을 충족해야 함 | 확인한 공식 OS 목록에 Android/Termux가 없음. 네이티브 성공을 보장하지 않음. proot를 쓰면 앱·CLI·프로젝트를 같은 Linux 환경에서 실행해야 하며 이 경로는 미검증 |

브라우저 화면의 호환성이 CLI 바이너리의 플랫폼 지원을 추가해 주지는 않습니다. 한 CLI가 동작하지 않으면 설정에서 실행 가능한 CLI만 선택할 수 있습니다. 앱 관리 화면과 체험 모드는 실제 CLI 호출 없이 사용할 수 있습니다.

## 검증 범위

v1.5.4 전체 자동 검사 122개 통과. v1.6.0에서 주소 표시·복사·네트워크·HTTP 관련 26개를 재검증하여 통과했습니다. 네트워크 추가 검사에는 OS/Termux 환경 식별, tun 인터페이스, 수동 주소/소켓 설정, 저장/환경 변수 우선순위, userspace 전달 Host, 임의 Host/Origin/LAN 거부, 실제 로컬 HTTP 상태·작업·SSE 공유가 포함됩니다.

Windows Chrome/macOS Safari/Android Chrome/iOS Safari 형식의 요청 헤더로 같은 API가 거부되지 않는 것을 확인했습니다. 이는 브라우저를 실제 실행한 검사가 아닙니다. 네트워크·프로토콜 대역과 Linux의 허용된 로컬 소켓에서 검증했습니다.

실제 Windows/macOS/Android/iOS 기기, Tailscale 라우팅·방화벽·절전·Safari 렌더링, 실제 계정의 CLI 호출을 모두 확보하여 검증하지 못했습니다. 따라서 모든 조합의 완전 호환 인증으로 해석할 수 없습니다. 기기마다 CLI와 Tailscale 연결 상태가 확인되어야 합니다.

## 확인한 공식 자료

- Tailscale userspace 수신 전달: https://tailscale.com/docs/reference/faq/other-vpns
- Tailscale Android: https://tailscale.com/docs/install/android
- Tailscale iOS: https://tailscale.com/docs/install/ios
- AGY Android Termux 변경 기록: https://antigravity.google/docs/changelog/ (v1.2.15)
- Codex 설치: https://github.com/openai/codex/blob/main/README.md
- Claude Code 시스템 요구사항: https://code.claude.com/docs/en/setup

## 1.6.0 모바일 UI 점검

900px 이하 전용 스타일 mobile.css를 추가했습니다. 사용량 카드는 1~3개 CLI에 맞춰 열 수를 바꾸고, 헤더·입력 조작을 압축합니다. 모바일 키보드 Enter 줄바꿈, 전송 화살표의 접근성 이름, VisualViewport 높이 변화·키보드 상태·초안 보존을 자동 대역으로 확인했습니다. 전체 자동 검사 124개 통과이며 실제 iOS/Android 브라우저의 렌더링과 터치·네이티브 선택 메뉴·키보드 검증을 대체하지 않습니다.
