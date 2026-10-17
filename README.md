# INFOtype — 개인 워크스페이스

Netlify 프런트엔드 + Render API + Supabase PostgreSQL/Storage 배포는 [`DEPLOY-SUPABASE-NETLIFY.md`](./DEPLOY-SUPABASE-NETLIFY.md)를 따라 하세요. 현재 배포 환경 변수와 검증 한계는 [`SUPABASE-MIGRATION-STATUS.md`](./SUPABASE-MIGRATION-STATUS.md)에 정리했습니다.

노트북을 기본으로 만들고 휴대전화와 태블릿 화면에도 대응하도록 구성한 개인용 학습·일정·프로젝트 웹앱입니다. 기존 INFOtype 화이트·그레이·블랙 디자인을 유지했습니다.

## 구현된 기능

- 최초 등록은 휴대전화 번호·생년월일·서버의 일회성 등록 보안키로 보호하고, 이후 로그인은 WebAuthn 패스키만 사용
- 패스키 등록/삭제, 요청 제한, HTTP-only 세션 쿠키, CSRF 토큰 (SMS/OTP 로그인과 계정 복구 흐름은 제거)
- Supabase PostgreSQL 기반 개인 데이터 저장 및 비공개 Supabase Storage 파일 저장
- 대시보드 요약: 파일 수, 내일 일정, 진행 중 프로젝트, 수행평가 진행률
- 할 일 생성·수정·완료·삭제, 예상 소요시간, 우선순위, 주간 타임테이블과 고정 일정을 반영한 빈 시간 자동 배정
- 주간 반복 학원·개인 일정 등록/삭제, NEIS 학교 시간표 주간 조회와 급식 조회 연결
- 수행평가 마감·반영 비율·진행률 관리, 보고서 파일 첨부 필수 옵션, 제출 완료 상태
- 시작일/마감일/진행률을 갖는 프로젝트와 날짜별 일지
- 학년·학기별 성적, 필기·수행 반영 비율 검증 및 가중 점수 산출
- 사진/PDF/텍스트 코드 미리보기, STL 브라우저 3D 뷰어, 일반 문서 다운로드
- 파일을 프로젝트·수행평가에 연결, 여러 파일 동시 업로드 (파일당 100MB, 최대 20개)
- 월간 캘린더, `.ics` 가져오기/내보내기, Apple Calendar 구독 피드와 공개 iCloud 캘린더 일정 가져오기
- Google Drive OAuth 연결, Drive 파일 가져오기, 사이트 업로드 파일의 Drive 사본 저장 (Google 문서/시트/슬라이드는 PDF/XLSX/PPTX로 가져오기)
- Kakao OAuth 연결, 본인 '나와의 채팅' 테스트 전송, 한국 시간 기준 매일 일정 요약 전송
- 한국 학교 NEIS API 인증키와 학교 코드 설정
- 노트북, 태블릿, 모바일을 위한 반응형 레이아웃과 작은 화면 하단 메뉴

## 실행하기

필요한 환경: Node.js 20.11 이상, npm, Supabase 프로젝트. 로컬 실행도 Supabase PostgreSQL 연결 주소가 필요합니다. `.env.example`을 `.env`로 복사한 뒤 `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`를 본인 Supabase 값으로 설정하세요. `DATABASE_URL`은 가능하면 Session Pooler URI를 사용합니다.

```bash
cd infotype-app
cp .env.example .env
npm install
npm run dev
```

브라우저에서 `http://localhost:3000`을 엽니다. 설정이 비어 있으면 데이터 API와 파일 저장 기능은 작동하지 않습니다. `npm install` 단계에서 의존성 패키지를 내려받습니다. macOS는 `start-macos.command`를 실행해 시작할 수도 있고, Windows는 `start-windows.bat`을 사용할 수 있습니다.

### 최초 등록과 패스키 로그인

1. Supabase에서 `202610170002_postgres_runtime.sql`, `202610170003_passkey_only_registration.sql`, `202610170004_smart_timetable_integrations.sql`을 순서대로 실행합니다. 이미 앞의 마이그레이션을 적용했다면 004만 추가로 실행하면 됩니다.
2. Render의 Environment에 `INITIAL_REGISTRATION_SECRET`을 길고 무작위인 비밀값으로 설정합니다. 이 값은 브라우저 코드나 GitHub에 넣지 말고, 최초 등록 화면에 직접 입력할 때만 사용합니다.
3. 최초 등록 화면에서 휴대전화 번호, 생년월일, 보안키를 입력해 계정을 만들고 패스키를 등록합니다. 생년월일 원문은 저장하지 않고 `TOKEN_ENCRYPTION_KEY`로 만든 HMAC 해시만 보관합니다.
4. 등록이 완료되면 신규 계정 생성은 차단되고, 이후 로그인은 패스키만 허용됩니다. SMS/Twilio 인증과 전화번호 복구는 제거했으므로 다른 기기에서도 로그인할 수 있도록 두 번째 패스키를 미리 등록하거나 패스키 공급자의 동기화를 확인하세요.

패스키는 HTTPS 도메인에서 등록해야 합니다. macOS/iOS에서는 iCloud 키체인과 연동될 수 있지만, 웹사이트가 특정 패스키 공급자를 강제로 선택하게 할 수는 없습니다.

## 외부 서비스 연결

### Google Drive

1. Google Cloud 프로젝트에서 Google Drive API를 활성화합니다. Drive 파일 읽기와 INFOtype 업로드 파일 사본 생성을 위해 `drive.readonly` 및 `drive.file` 권한을 요청합니다. 기존 연결 사용자는 **Drive 권한 갱신**을 눌러 다시 승인해야 합니다.
2. OAuth 동의 화면과 웹 애플리케이션 OAuth 클라이언트를 만듭니다.
3. 승인된 리디렉션 URI에 `${BASE_URL}/api/integrations/google/callback`을 등록합니다.
4. `.env`에 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`를 설정합니다.
5. 로그인 후 **연결된 서비스 → Google Drive 연결**을 선택합니다.

읽기 전용 Drive 범위를 요청합니다. INFOtype은 Google 계정 비밀번호를 저장하지 않고 OAuth 토큰을 암호화해 보관합니다.

### 카카오톡 일정 알림

1. Kakao Developers에서 앱과 REST API 키를 만듭니다.
2. 카카오 로그인 기능과 `talk_message` 동의 항목을 설정합니다.
3. 리디렉션 URI에 `${BASE_URL}/api/integrations/kakao/callback`을 등록합니다.
4. `.env`에 `KAKAO_REST_API_KEY`, `KAKAO_REDIRECT_URI`를 입력합니다.
5. **연결된 서비스 → 카카오톡 연결** 후 일정 알림을 켜고 시간대를 저장합니다.

이 구현은 카카오 메시지 API의 권한 모델에 맞춰 연결한 계정의 **나와의 채팅방**에 보내도록 했습니다. 임의의 친구에게 개인 메시지를 보내는 기능은 포함하지 않습니다. 자동 발송은 서버가 계속 실행 중일 때 설정한 한국 시간에 수행됩니다.

### Apple Calendar

캘린더 화면에서 `.ics 내보내기`를 선택하거나 **구독 링크 확인**을 눌러 개인 피드를 복사합니다. Apple Calendar에서 구독 캘린더로 추가하면 INFOtype 일정 변경이 주기적으로 반영됩니다. `.ics` 파일은 INFOtype으로 가져올 수도 있습니다.

Apple Calendar → INFOtype 방향은 Apple 캘린더의 공개 구독 URL을 연결해 불러오는 방식입니다. 공개 구독을 허용하지 않은 비공개 캘린더는 자동으로 읽을 수 없으므로 `.ics` 파일을 가져오세요. INFOtype → Apple Calendar 방향은 개인 구독 피드를 제공합니다. 이는 양방향 실시간 동기화가 아니며, 외부 Apple 일정은 캘린더 화면에서 동기화 버튼을 눌러 불러옵니다. 두 URL 모두 비밀 주소이므로 공유하지 마세요.

### NEIS 시간표와 급식

NEIS Open API 인증키와 학교의 교육청 코드·학교 코드를 입력합니다. 학교 종류, 학년, 반까지 맞아야 실제 시간표 정보가 조회됩니다. 인증키는 암호화해 저장하며 서버 환경변수 `NEIS_API_KEY`로 설정할 수도 있습니다.

## 배포 전 반드시 설정할 항목

`.env.example`을 복사한 뒤 Supabase 연결 값과 실제 배포 정보에 맞게 변경해야 합니다. 운영 배포는 `DATABASE_URL`에 Supabase Session Pooler URI를 사용합니다.

```dotenv
NODE_ENV=production
BASE_URL=https://your-real-domain.example
RP_ID=your-real-domain.example
SESSION_SECRET=긴-무작위-비밀값-최소-32자
TOKEN_ENCRYPTION_KEY=openssl-rand-base64-32-출력값
```

키 생성 명령 예시:

```bash
openssl rand -base64 32
```

배포 플랫폼의 비밀 환경변수 설정에 `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY`, `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`를 넣으세요. **토큰 암호화 키는 생성 후 바꾸거나 잃어버리면 기존 Google/Kakao/NEIS 저장 토큰을 복호화할 수 없습니다.** 데이터는 Supabase PostgreSQL과 비공개 Storage에 저장되므로 Supabase 백업과 암호화 키를 안전하게 관리하세요. 운영 환경에서는 HTTPS, 정기 백업, 로그 접근제어, 데이터 삭제·보존 정책도 필요합니다.

## 보안 및 구현 범위에 대한 중요한 점

- WebAuthn은 기기의 생체 인증 또는 PIN 기반 사용자 확인을 요구합니다. **웹사이트가 Apple iCloud 키체인만을 강제로 고르는 것은 웹 표준상 보장할 수 없습니다.** 플랫폼 패스키를 요청하므로 Apple 기기에서는 iCloud 키체인을 사용할 수 있고, 다른 기기에서는 해당 OS의 패스키 공급자가 표시될 수 있습니다.
- SMS 인증은 해당 전화번호를 사용할 수 있다는 확인이지, 주민등록 기반 실명/KYC 인증은 아닙니다. 실명 확인이 필요하면 별도 인증 사업자 계약과 심사가 필요합니다.
- 외부 서비스의 아이디·비밀번호를 이 앱에 직접 등록하거나 보관하지 않습니다. Google/Kakao는 공식 OAuth를 사용합니다.
- 프로젝트 코드는 로컬 실행이 가능한 전체 소스입니다. 서비스 자격 증명, 실제 도메인, SMS 발신번호가 주어지지 않았으므로 이 묶음에는 해당 비밀키를 포함하지 않았고, 실제 외부 계정 연결은 사용자가 위 설정을 마친 뒤 동작합니다.
- GitHub Actions의 `Check` 워크플로에서 `npm install`과 `npm run check`를 실행해 JavaScript 문법 검사를 확인합니다. 실제 외부 계정 OAuth, Apple IMAP 인증, Render/Netlify 운영 배포는 각 서비스의 환경변수와 관리자 설정이 완료되어야 검증할 수 있습니다.


## 메일 연결 설정

- **Gmail**: Render 환경변수 `GMAIL_REDIRECT_URI=https://infotype.netlify.app/api/integrations/gmail/callback`를 추가하고 Google Cloud OAuth 웹 클라이언트에도 같은 URI를 등록합니다. `GOOGLE_CLIENT_ID`와 `GOOGLE_CLIENT_SECRET`을 재사용하며 Gmail 읽기 전용 권한만 요청합니다. OAuth 동의 화면이 테스트 상태라면 Gmail 계정을 테스트 사용자로 추가하세요.
- **iCloud Mail**: Apple 계정 설정에서 앱 전용 암호를 생성한 뒤 INFOtype의 연결된 서비스 화면에서 iCloud 이메일과 앱 전용 암호를 입력합니다. Apple 계정의 기본 암호를 사용하지 않습니다. 서버는 연결 정보를 `TOKEN_ENCRYPTION_KEY`로 암호화해 저장하고, 최근 20개 메일의 제목/보낸 사람/날짜만 표시합니다. 본문과 첨부파일은 자동 다운로드하지 않습니다.
- 메일 연결은 INFOtype 패스키 로그인과 별개입니다. 메일 첨부파일을 INFOtype 저장소로 자동 복사하지 않아 별도 용량을 차지하지 않습니다.


### 수행평가 가져오기 범위

학교 주간 시간표·급식은 NEIS Open API로 조회합니다. NEIS 공개 API는 개인별 수행평가 과제·제출물 목록을 일반적인 방식으로 제공하지 않으므로, 수행평가는 INFOtype에서 직접 등록하고 관련 파일을 연결하는 방식입니다. 학교 LMS에서 공식 내보내기(.ics/CSV 등)를 제공하면 형식에 맞춘 가져오기 기능을 별도로 추가할 수 있습니다.


### 비공개 Apple 캘린더의 .ics 왕복 가져오기/내보내기

- **Apple → INFOtype:** Mac 캘린더 앱에서 대상 캘린더를 선택하고 `파일 → 내보내기 → 캘린더 내보내기`로 `.ics` 파일을 저장합니다. INFOtype 캘린더에서 `.ics 가져오기`로 올립니다.
- **INFOtype → Apple:** INFOtype 캘린더에서 `Apple 캘린더용 .ics 내보내기`를 누른 뒤 Mac 캘린더 앱에서 `파일 → 가져오기`로 해당 `.ics` 파일을 선택하고 대상 캘린더를 지정합니다.
- 반복해서 가져올 때 UID가 같은 일정은 기존 가져온 할 일을 갱신하도록 처리합니다. 이는 파일 기반 왕복 절차이며 실시간 자동 양방향 동기화는 아닙니다. iCloud CalDAV 자동 동기화는 아직 운영 계정에서 검증되지 않았습니다.
