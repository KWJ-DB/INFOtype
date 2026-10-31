# INFOtype 2

학생 한 명이 혼자 쓰는 개인 워크스페이스입니다. 시간표·수행평가·공부 시간·오답노트·성적·프로젝트·파일을 한곳에서 관리해요.

## 기능

| 영역 | 내용 |
| --- | --- |
| 로그인 | 최초 등록(이름·전화번호·생년월일·등록 보안키·동의) 후 **패스키 전용** 로그인, 로그인 전환 애니메이션, 기기별 패스키 관리 |
| 오늘 | 교시 타임라인과 현재 시각 선, 남은 빈 시간, 오늘 할 일·밀린 일, 다가오는 마감, 이번 주 변동, 진행 중 프로젝트, 최근 메모 |
| 일정·시간표 | 주간 고정 시간표(교시 종 시간표, **과목별 색**, **A/B 순환 주차**), 반복 일정, 이번 주 변동(‘휴강’은 수업을 빼고 빈 시간으로), iCloud 캘린더 **양방향 동기화**(할 일·변동 일정·평가 마감·D-day를 iCloud에 쓰고, Apple 캘린더에서 고치거나 지운 내용을 가져옴, 캘린더별 원래 색으로 표시), 빈 시간 자동 계산 |
| 공부 타이머 | 과목별 스톱워치·뽀모도로, **하루 기준 시각**(기본 새벽 4시: 새벽 공부도 전날 기록), 다른 화면에서도 계속 재는 미니 타이머, 하루 목표, 2주 막대그래프, 과목별 시간, 연속 공부일, 직접 기록 |
| 자료함 | 책·프린트·자료별 바코드/ISBN 등록, 사진 OCR, 표지·첫 장 기록, NFC 스티커, 과목별 **칸막이 없는 L자파일**, 파일 안 자료 메모·일괄 이동, 소형 라벨 인쇄, CSV 내보내기, 진도·단원·할 일 연결, 대여·반납 이력과 반납 예정일, 보유 현황 보고서 |
| 오답·암기 | 문제 사진·내 답·풀이·틀린 이유 오답노트, 암기카드(엑셀 붙여넣기로 여러 장), 1·3·7·14·30일 간격 복습 |
| D-day | 여러 개 등록, 핀 꽂은 D-day를 오늘 화면에 표시 |
| 분량 나누기 | 문제집 쪽수·강의 수를 기간과 요일에 맞춰 날짜별 할 일로 자동 배분 |
| 할 일 | 빠른 추가, 반복(매일·평일·매주·매달), 체크리스트, 하루 마무리(못 끝낸 일 내일로·기분·회고), 할 일에서 바로 타이머, 중요도·걸리는 시간, **빈 시간 자동 배치**(원래 마감일 보존), 메일→할 일 |
| 역산 계획 | 시험일·마감일에서 거꾸로: 시험공부·수행평가 준비 템플릿, 단계 편집 |
| 수행평가·시험 | 내 학년 수행·지필 평가, 공지 내용·**공지 사진**, 보고서 첨부, 준비 단계, **공지 보내기**(공유 시트·복사·카카오톡 나와의 채팅) |
| 내 성적 | 과목별 성적표, 평가 항목·반영 비율, **루브릭**, 환산 점수, A–E / A–C / P/F 성취도와 기준 조정, 학기별 추이, CSV 내보내기. 내 학년 것만 보여요 |
| 프로젝트 | 학교·개인·가족 분류(설정에서 변경), 날짜별 기록과 **코드 기록**, 진행률, 파일(STL 3D 미리보기·사진·PDF·코드), 연결 할 일·메모, 기록 PDF 저장(인쇄) |
| 아이디어 메모 | 글 + **그림**(Apple Pencil 필압, 형광펜·지우개, 모눈·줄 배경, 되돌리기), 색·고정, 그림을 PNG 파일로 저장 |
| 파일 | Supabase 비공개 저장소, 미리보기, 종류·프로젝트 연결, Google Drive 탐색·가져오기·자동 사본 |
| 메일 | Gmail(읽기 전용 OAuth), iCloud 메일(앱 전용 암호) |
| 학교 정보 | 학교 이름으로 검색해 연결, 내 학년 학사일정(일정으로 추가), 급식, 우리 반 시간표 (나이스 OpenAPI) |
| 기타 | 바로가기 링크, JSON 백업, 학기별 성적 추이, ⌘K 전체 검색, 캘린더 구독 피드·.ics 가져오기/내보내기, 매일 카카오톡 요약, 다크 모드, 모바일 하단 탭 |

## 구조

```
server/            Express 5 API (ESM, JSDoc 타입 검사)
  routes/          도메인별 라우터 (auth, tasks, schedule, grades …)
  lib/             성적 계산, 빈 시간·배치, ICS, 저장소, 암호화
  migrations/      순서대로 한 번씩 자동 적용되는 SQL (v1 DB와 호환)
web/               React + Vite + TypeScript 프런트엔드
test/              단위 테스트 + 실제 PostgreSQL API 테스트
```

## 로컬 실행

필요한 것: Node.js 20.11+, PostgreSQL 14+.

```bash
cp .env.example .env          # DATABASE_URL, INITIAL_REGISTRATION_SECRET 확인
npm install && npm --prefix web install
npm run dev                   # API :3000 + 웹 :5173 (http://localhost:5173)
```

Supabase 값을 비워 두면 파일은 `data/uploads`에 저장됩니다. 서버가 시작할 때 마이그레이션이 자동 적용됩니다(`npm run migrate`로 따로 실행 가능).

한 서버로 묶어 실행하려면 `npm run build && npm start` (BASE_URL=http://localhost:3000) 또는 `docker build -t infotype . && docker run -p 3000:3000 --env-file .env infotype`.

## 테스트

```bash
createdb infotype_test        # 또는 TEST_DATABASE_URL 지정
npm run check                 # 서버 타입 검사 + 테스트 + 웹 타입 검사
```

## 배포 (Cloudflare Pages + Render + Supabase)

웹은 **Cloudflare Pages(infotype.pages.dev)**, API는 **Render**, 데이터는 **Supabase**예요. 기존 설정을 그대로 두고 배포돼요.

1. **Cloudflare Pages**: 지금 설정(루트 디렉터리 `netlify-site`, 빌드 명령 `npm run build`, 출력 디렉터리 `public`) 그대로 쓰면 돼요. `netlify-site`는 이제 `web`을 빌드해서 `public`으로 복사하고, `functions/`가 `/api`와 `/calendar/feed`를 Render로 넘겨요.
   - Render 주소가 `https://infotype-api.onrender.com`이 아니면 Pages 환경 변수 `BACKEND_ORIGIN`에 실제 주소를 넣어 주세요.
   - Node 22를 쓰도록 `.node-version`이 들어 있어요. 빌드가 Node 버전 때문에 실패하면 Pages 환경 변수 `NODE_VERSION=22`를 추가해 주세요.
2. **Render (API)**: Build `npm ci --omit=dev`(또는 `npm install`), Start `npm start`. 환경 변수는 `render.yaml` 참고.
   - `BASE_URL=https://infotype.pages.dev`, `RP_ID=infotype.pages.dev` (패스키는 이 주소에서만 동작해요. 미리보기 주소 `xxxx.infotype.pages.dev`에서는 로그인되지 않아요.)
   - 첫 배포 때 v2 마이그레이션이 자동 적용되고 기존 데이터·패스키는 그대로 이어져요. 예전 성적은 성적표로 옮겨져요.
3. 외부 연결 리디렉션 URI: `https://infotype.pages.dev/api/integrations/google/callback`, `/gmail/callback`, `/kakao/callback`.

다른 호스팅: `netlify.toml`(Netlify), `Dockerfile`(API와 웹을 한 서버로)도 들어 있어요.

### 보안 메모

- 세션은 HTTP-only 쿠키 + PostgreSQL 저장, 쓰기 요청은 CSRF 토큰 필수.
- OAuth 토큰·앱 전용 암호·NEIS 키는 AES-256-GCM으로 암호화해 저장 (`TOKEN_ENCRYPTION_KEY`는 바꾸면 기존 연결을 다시 해야 합니다).
- 생년월일은 HMAC 해시만, 전화번호는 암호화해서 보관합니다.
- 첫 계정이 생기면 신규 가입은 닫힙니다(`ALLOW_ADDITIONAL_USERS=true`로 열 수 있음).
