# INFOtype 2

수업·평가·일정·프로젝트·파일을 한곳에서 관리하는 개인 워크스페이스입니다. 교사와 학생 모두 쓸 수 있고, 처음 로그인할 때 고른 역할에 맞춰 메뉴 이름과 템플릿이 바뀝니다.

## 기능

| 영역 | 내용 |
| --- | --- |
| 로그인 | 최초 등록(이름·전화번호·생년월일·등록 보안키·동의) 후 **패스키 전용** 로그인, 로그인 전환 애니메이션, 기기별 패스키 관리 |
| 오늘 | 교시 타임라인과 현재 시각 선, 남은 빈 시간, 오늘 할 일·밀린 일, 다가오는 마감, 이번 주 변동, 진행 중 프로젝트, 최근 메모 |
| 일정·시간표 | 주간 고정 시간표(교시 종 시간표, **학년별/과목별 색**), 반복 일정, 이번 주 변동(‘휴강’은 수업을 빼고 빈 시간으로), iCloud·Apple 캘린더 겹쳐 보기, 빈 시간 자동 계산 |
| 할 일 | 빠른 추가, 중요도·걸리는 시간, **빈 시간 자동 배치**(원래 마감일 보존), 메일→할 일 |
| 역산 계획 | 시험일·마감일에서 거꾸로: 지필 출제(교사), 수행평가 운영(교사), 시험공부·수행 준비(학생) 템플릿, 단계 편집 |
| 평가 운영 | 수행·지필 평가, 공지 내용·**공지 사진**, 보고서 첨부, 준비 단계, **공지 보내기**(공유 시트·복사·카카오톡 나와의 채팅) |
| 성적 관리 | 반별 성적표, 평가 항목·반영 비율, **루브릭 채점**, 환산 점수, A–E / A–C / P/F 성취도와 기준 조정, 석차·평균·분포, 엑셀 붙여넣기, 명단 붙여넣기, 반 복제, CSV 내보내기 |
| 프로젝트 | 학교·개인·가족 분류(설정에서 변경), 날짜별 기록과 **코드 기록**, 진행률, 파일(STL 3D 미리보기·사진·PDF·코드), 연결 할 일·메모, 기록 PDF 저장(인쇄) |
| 아이디어 메모 | 글 + **그림**(Apple Pencil 필압, 형광펜·지우개, 모눈·줄 배경, 되돌리기), 색·고정, 그림을 PNG 파일로 저장 |
| 파일 | Supabase 비공개 저장소, 미리보기, 종류·프로젝트 연결, Google Drive 탐색·가져오기·자동 사본 |
| 메일 | Gmail(읽기 전용 OAuth), iCloud 메일(앱 전용 암호) |
| 학교 정보 | 학교 이름으로 검색해 연결, 학사일정(일정으로 추가), 급식, 반 시간표 (나이스 OpenAPI) |
| 기타 | ⌘K 전체 검색, 캘린더 구독 피드·.ics 가져오기/내보내기, 매일 카카오톡 요약, 다크 모드, 모바일 하단 탭 |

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

## 배포 (기존 구성 그대로: Netlify/Cloudflare + Render + Supabase)

1. **Render (API)**: 기존 서비스 그대로 사용. Build `npm ci --omit=dev`(또는 `npm install`), Start `npm start`. 환경 변수는 `render.yaml` 참고. `BASE_URL`과 `RP_ID`는 사람들이 여는 웹 주소(Netlify 도메인)여야 합니다. 첫 배포 때 v2 마이그레이션이 자동으로 적용되며 기존 데이터(할 일·프로젝트·성적·파일·패스키)는 그대로 이어집니다. 예전 성적은 성적표로 옮겨집니다.
2. **Netlify (웹)**: `netlify.toml`이 base `web`, publish `dist`로 바뀌었습니다. Render 주소가 `infotype-api.onrender.com`이 아니면 두 프록시 주소를 고쳐 주세요.
3. **Cloudflare Workers를 쓰는 경우**: `wrangler.jsonc`의 `BACKEND_ORIGIN`만 맞추면 됩니다.
4. 외부 연결 리디렉션 URI: `{BASE_URL}/api/integrations/google/callback`, `/gmail/callback`, `/kakao/callback`.

### 보안 메모

- 세션은 HTTP-only 쿠키 + PostgreSQL 저장, 쓰기 요청은 CSRF 토큰 필수.
- OAuth 토큰·앱 전용 암호·NEIS 키는 AES-256-GCM으로 암호화해 저장 (`TOKEN_ENCRYPTION_KEY`는 바꾸면 기존 연결을 다시 해야 합니다).
- 생년월일은 HMAC 해시만, 전화번호는 암호화해서 보관합니다.
- 첫 계정이 생기면 신규 가입은 닫힙니다(`ALLOW_ADDITIONAL_USERS=true`로 열 수 있음).
