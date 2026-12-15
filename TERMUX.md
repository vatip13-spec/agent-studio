# Termux에서 AI 교배기 실행

앱 자체는 Node.js 로컬 서버와 브라우저로 실행할 수 있도록 구성했습니다. Android 실기기에서는 아직 확인하지 못했습니다. 각 에이전트 CLI가 해당 Termux 환경에서 실행되어야 실제 작업도 가능합니다. CLI 설치에 실패해도 앱의 프로젝트·문서·대화 관리와 체험 모드는 사용할 수 있습니다.

## 앱 준비

Termux에서 다음을 실행하세요.

```sh
pkg update
pkg install nodejs-lts git unzip
termux-setup-storage
```

Android 다운로드 폴더에 ZIP을 저장했다면 다음처럼 **Termux 홈**에 풀어주세요. 공유 저장소에서 바로 실행하지 마세요.

```sh
unzip /sdcard/Download/AI-교배기-v1.6.2.zip -d "$HOME"
cd "$HOME/agent-studio"
sh start-termux.sh
```

브라우저가 자동으로 열리지 않으면 http://127.0.0.1:4318 에 접속하세요. 프로젝트 폴더도 가능하면 Termux 홈 안에 두세요. Android 배터리 최적화로 Termux가 종료될 수 있으므로 장시간 작업 시 해당 설정을 확인하세요. 실행 스크립트는 사용 가능한 경우 wake lock을 잡고 종료할 때 해제합니다.

## 폴더 선택 기본 위치

처음에는 **폰 공유 저장소**를 엽니다. 정상적으로 접근할 수 있는 `~/storage/shared` 또는 `/sdcard`를 확인해 사용하며, 그 뒤부터는 마지막으로 열었던 프로젝트 폴더를 기억합니다. 선택창에서 폰 공유 저장소·다운로드·Termux 홈을 바로 선택할 수 있습니다. Termux의 공유 저장소 링크를 디렉터리로 탐색하도록 처리했습니다.

권한이 없다면 선택창에 `termux-setup-storage`와 Android 저장소 권한 안내를 표시하고 Termux 홈을 엽니다. 폴더 선택이 Android의 파일 접근 권한을 우회하거나 다른 앱의 비공개 파일에 접근하는 기능은 아닙니다. 프로그램·CLI 설치와 실행 권한이 필요한 프로젝트는 기존 안내대로 Termux 홈을 권장하며, 공유 저장소의 일반 파일은 허용된 범위에서 탐색합니다.

공식 근거: TermuxInstaller의 storage/shared·downloads 링크 생성 및 termux-setup-storage 도구.
https://github.com/termux/termux-app/blob/master/app/src/main/java/com/termux/app/TermuxInstaller.java
https://github.com/termux/termux-tools/blob/master/scripts/termux-setup-storage.in

## 에이전트별 차이

| 에이전트 | 확인한 범위 |
| --- | --- |
| AGY | 공식 변경 기록 v1.2.15부터 Android Termux용 네이티브 바이너리 지원. 사용량 비대화형 조회에는 v1.5.22 이상 필요 |
| Codex | 앱은 codex exec / app-server를 실행. 설치한 Termux용 codex가 이 기능과 read-only/workspace-write를 지원하는지 확인 필요. 일반 Linux 바이너리가 Android에서 작동한다고 가정하지 않음 |
| Claude Code | 공식 지원 OS 목록에 Android/Termux가 없음. 네이티브 설치 성공을 보장하지 않음. 지원되는 Linux 환경을 Termux의 proot 안에 구성하는 경우 앱·CLI·프로젝트를 같은 Linux 환경에서 실행해야 함. 미검증 |

AGY를 먼저 설치해 단독으로 쓰려면 공식 설치 안내에 따라 설치하고 `agy`를 직접 실행해 로그인하세요.

```sh
curl -fsSL https://antigravity.google/cli/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
agy --version
agy
```

설치 명령에 curl/bash가 없다면 `pkg install curl bash`로 준비하세요. 이후 앱 설정에서 AGY만 선택해 사용할 수 있습니다. Codex·Claude Code도 터미널에서 직접 실행·로그인이 되는 것을 확인한 뒤 앱에서 추가하세요. CLI 바이너리나 로그인 정보는 ZIP에 포함하지 않습니다.

이미 동작하는 CLI가 있다면 다시 설치할 필요가 없습니다. 앱의 연결 및 설정에 실행 파일 경로를 입력하세요. 다른 환경에 설치한 바이너리 경로만 지정하는 것으로 proot의 라이브러리·명령 환경까지 공유되지는 않습니다.

## Termux를 실행 기기로 사용

Termux에서 이 앱을 실행하고 Windows/macOS/Linux/다른 Android/iPhone/iPad의 브라우저로 접속하는 구성을 지원하도록 작성했습니다. 프로젝트와 CLI는 Termux에 두며 접속 기기는 화면과 조작만 담당합니다. 실제 Android·iOS 기기 간 연결과 각 CLI의 실기기 동작을 모두 검증한 것은 아닙니다.

### Android Tailscale 앱을 사용하는 경우

1. 실행 Android 기기와 접속 기기에서 Tailscale을 연결합니다.
2. Termux에서 `sh start-termux.sh`를 실행하고 같은 Android 기기 브라우저에서 http://127.0.0.1:4318 을 엽니다.
3. 설정 → 일반에서 자동 연결을 사용합니다. 자동 감지가 실패하면 접속 방식·주소 직접 지정에서 **실행 Android 기기의 Tailscale IP**를 입력하고 저장 후 프로그램을 재실행합니다.
4. 접속 기기 브라우저에서 `http://실행기기TailscaleIP:4318`을 엽니다.

앱을 경유하는 Android VPN 인터페이스의 이름·열람 권한은 환경마다 다릅니다. 수동 IP도 기기에 실제 할당되어 있고 수신할 수 있어야 합니다. 바인딩 실패 메시지가 나오는 경우 그 구성의 실제 수신 경로를 확인해야 합니다.

### Termux 안의 별도 userspace tailscaled를 사용하는 경우

실제로 userspace 데몬을 실행·로그인한 경우에만 설정 → 일반에서 **Userspace · localhost 전달**을 선택합니다. 해당 데몬의 소켓 경로가 기본값과 다르면 같은 화면에서 지정하세요. 데몬 상태 JSON으로 주소를 불러오거나 자신의 IP를 직접 지정할 수 있습니다. 저장 후 프로그램을 다시 실행하세요.

Tailscale의 userspace 방식은 수신 접속을 동일 포트의 127.0.0.1로 전달합니다. 앱은 IP를 직접 바인딩하지 않고 자신의 Tailscale 주소를 Host 허용 목록에 등록하여 전달 요청을 받습니다. 일반 Android Tailscale 앱에 이 방식을 임의로 지정하지 마세요. 데몬의 설치·인증·운영은 자동 구성하지 않습니다.

Android 배터리 최적화와 절전으로 Termux가 종료되면 서버도 종료됩니다. 앱은 가능한 환경에서 wake lock을 사용하지만 OS에 의한 종료까지 막지는 않습니다. 화면을 다시 열면 브라우저가 상태를 갱신하며, 프로젝트·대화는 실행 기기에 저장됩니다.

## 다른 실행 기기에 접속

Android를 브라우저 화면으로만 쓸 때는 Termux나 CLI를 설치할 필요가 없습니다. 실행 기기와 Android의 Tailscale을 연결하고 실행 기기에 표시된 주소를 브라우저에서 여세요. iPhone/iPad도 같은 원리로 접속합니다. 실행 기기에는 필요한 CLI가 설치·로그인되어 있어야 합니다.

## 공식 자료

- AGY Android 지원: https://antigravity.google/docs/changelog/ (v1.2.15)
- AGY 설치: https://antigravity.google/docs/getting-started/
- Codex 설치 안내: https://github.com/openai/codex
- Claude Code 지원 OS: https://code.claude.com/docs/en/setup
