# INFOtype 일정·할 일·숙제 시스템 V2 설계

- 상태: 설계 초안
- 기준 브랜치: main
- 원칙: 기존 계정과 기록 보존, 새 모델 병행 도입, 검증 후 전환
- 범위: 할 일, 시간표, 반복 일정, 숙제, 플래너, QR 스캔, 공부 기록 연동

## 0. 설계 목표

기존 기능을 테이블과 화면 단위로 계속 덧대는 방식에서 벗어나, 각 도메인의 책임을 분리한다. 시간표는 '언제 어떤 일정이 있는가', 숙제는 '무엇을 어디까지 해야 하는가', 할 일은 '실제로 수행할 작업과 시간'을 소유한다. 세 영역은 명시적인 ID 관계로 연결하되 한 영역의 조회나 수정이 다른 영역의 데이터를 암묵적으로 생성·삭제하지 않도록 한다.

핵심 불변 조건:

1. 모든 데이터는 user_id 소유권을 검증한다.
2. GET/조회는 데이터 생성·수정·삭제를 하지 않는다.
3. 자동 생성은 idempotency key와 unique constraint로 중복을 차단한다.
4. 사용자가 직접 만든 항목은 자동 생성기가 덮어쓰거나 삭제하지 않는다.
5. 반복 규칙 변경은 과거 occurrence를 소급 변경하지 않는다. 변경 적용일 이후에만 새 규칙을 적용한다.
6. 완료/취소/미루기/복원은 이력으로 남긴다.
7. Supabase의 users, passkeys, sessions, materials, 기존 tasks/timetable 및 공부 기록을 파괴적으로 변경하지 않는다.
8. V2 전환은 사용자별 검증 완료 후 단계적으로 진행하며 즉시 롤백할 수 있어야 한다.

## 1. 도메인 경계

### 1.1 시간표 (Schedule)

시간표의 원본은 반복 규칙과 단일 일정이다. 특정 날짜에 실제로 적용된 일정은 occurrence로 분리한다.

- 학교 정규 시간표(요일/교시/교과/교실)
- 학원·개인 일정의 반복 규칙
- 특정 날짜의 단일 일정
- 휴강, 보강, 일정 변경, 취소
- 외부 캘린더 및 NEIS 데이터는 외부 출처 데이터로 표시하고 원본과 구분

반복 규칙 수정은 '전체 적용'과 '이 날짜부터 적용'을 구분한다. 변경 전 날짜의 실제 일정과 기록은 보존한다. occurrence 상태는 scheduled, changed, cancelled, completed 중 하나로 관리한다.

### 1.2 숙제 (Homework)

숙제는 수행할 학습 범위를 나타내는 원본 데이터다. 책/프린트 자료함 항목은 선택적으로 연결한다.

- 학원/수업 연결
- 자료함 책·프린트 연결
- 페이지, 문제, 회차, 강, 단원 등 범위
- 시작 조건, 마감일, 완료 기준
- 반복 숙제 규칙 및 회차별 숙제
- 숙제 없음(명시적 상태)과 아직 입력되지 않음(미확정)을 구분

숙제 자체는 시간표의 날짜별 수업 occurrence에 연결할 수 있지만, 숙제 등록만으로 시간표 이벤트를 복제하지 않는다. 숙제에서 할 일을 만들 때는 명시적인 생성 관계를 저장한다.

### 1.3 할 일 (Task)

할 일은 실제 실행 단위다.

- 사용자가 직접 만든 할 일
- 숙제에서 생성된 할 일
- 반복 규칙에서 생성된 할 일
- 날짜/시작 시각/예상 소요 시간/고정 여부
- 우선순위, 선행 작업, 하위 작업
- 미완료, 완료, 미룸, 취소, 보류 상태

자동 생성 항목은 source_type과 source_id를 반드시 가진다. 사용자가 제목·시간·날짜를 수정하면 사용자 수정 필드를 기록하고 이후 자동 동기화가 해당 필드를 덮어쓰지 않는다.

## 2. 제안 데이터 모델

| 테이블 | 핵심 필드 | 책임 |
|---|---|---|
| schedule_rules | id, user_id, source, title, weekday, start_at, end_at, valid_from, valid_until, recurrence_json | 반복 일정 원본 |
| schedule_occurrences | id, rule_id, user_id, local_date, start_at, end_at, status, override_json | 날짜별 일정 실체 |
| schedule_exceptions | id, occurrence_id, action, reason, created_at | 휴강·보강·취소·변경 기록 |
| homework_assignments | id, user_id, schedule_occurrence_id, material_id, title, status, due_at | 숙제 묶음 |
| homework_items | id, assignment_id, unit, range_from, range_to, target_json, completed_at | 개별 숙제 범위 |
| task_items | id, user_id, title, status, due_at, planned_start_at, duration_min, source_type, source_id, generation_key, user_overrides | 실행 할 일 |
| task_dependencies | task_id, depends_on_task_id | 선행 작업 |
| recurrence_rules | id, user_id, domain, source_id, rule_json, valid_from, valid_until | 반복 규칙 |
| generation_runs | id, user_id, rule_id, target_date, generation_key, result | 자동 생성 이력 |
| task_events | id, task_id, event_type, before_json, after_json, occurred_at | 완료·미루기·복원 등 이력 |
| study_sessions | id, user_id, task_id, material_id, started_at, ended_at, duration_sec, source | 공부 시간 기록 |
| entity_links | id, user_id, from_type, from_id, to_type, to_id, relation | 도메인 간 명시적 연결 |

실제 적용 전에는 기존 스키마와 이름 충돌, 인덱스, 데이터 타입, 현재 쿼리 패턴을 확인해 최종 DDL을 확정한다. 이 표는 논리 모델이며 아직 DB에 적용한 스키마가 아니다.

## 3. 상태 모델

### Task 상태
- todo: 예정/미완료
- in_progress: 진행 중
- completed: 완료
- postponed: 날짜 또는 시간 변경으로 미룸
- cancelled: 사용자가 취소
- skipped: 반복 회차를 이번만 건너뜀

완료 여부를 단일 boolean으로만 표현하지 않는다. UI에서 필요한 완료 체크는 상태에서 파생한다.

### Homework 상태
- draft: 아직 범위 확정 전
- assigned: 범위가 확정됨
- in_progress: 수행 중
- completed: 정의된 완료 기준 충족
- cancelled: 숙제 취소
- no_homework: 해당 수업에 숙제가 없다고 명시됨

'숙제 미등록'과 '숙제 없음'을 같은 상태로 취급하지 않는다.

### Schedule occurrence 상태
- scheduled
- changed
- cancelled
- completed

휴강은 원래 수업 occurrence를 삭제하지 않고 취소 상태로 남긴다. 보강은 별도 occurrence로 연결한다.

## 4. 핵심 동작 규칙

### 반복 생성
- 반복 규칙은 발생 가능한 날짜를 계산한다.
- 생성기는 지정된 기간만 처리하고 generation_key를 만든다.
- generation_key는 DB unique constraint로 중복 생성 방지한다.
- 규칙 수정은 valid_from/valid_until 경계로 버전 관리한다.
- 조회 API는 생성기를 실행하지 않는다. 생성은 명시적 명령 또는 백그라운드 작업만 수행한다.

### 숙제 → 할 일
- 숙제 범위가 확정되면 해당 homework_item을 source로 하는 할 일을 생성할 수 있다.
- 같은 숙제 항목에서 생성되는 할 일은 하나만 허용한다.
- 숙제 범위가 바뀌면 기존 작업을 무조건 새로 만들지 않고 기존 task와 연결 상태를 조정한다.
- 사용자가 수정한 제목·시간·날짜는 user_overrides로 보호한다.
- 페이지 범위가 있는 숙제가 빈 책 자리표시 항목과 중복 표시되지 않게 한다.

### 미루기와 복원
- 미루기는 원본 task를 지우지 않고 event를 기록한 뒤 계획 날짜를 변경한다.
- 미루기 취소는 직전 유효 계획을 복원한다.
- 완료/미완료 전환도 event를 남긴다.
- 플래너 하이라이트와 체크 상태는 task의 단일 상태를 구독해 표시한다.

### 시간표와 일정 배치
- 일정 충돌은 조회 가능한 계산 결과로 제공한다.
- 자동 배치는 task의 계획 시각만 변경하고 시간표 원본을 변경하지 않는다.
- fixed=true 작업, 이미 진행 중인 세션, 과거 일정은 자동 배치 대상에서 제외한다.
- 학원명 등 일정 제목은 원문을 보존하고 UI에서만 공간에 맞춰 렌더링한다.

### QR 스캔
1. 스캔한 material을 식별한다.
2. 현재 날짜/수업 occurrence와 연결된 미완료 숙제를 조회한다.
3. 범위가 있으면 해당 범위를 보여주고 시작한다.
4. 숙제 범위가 미정이면 범위 입력을 요청한다.
5. 숙제 없음은 명시된 경우에만 '숙제 없음'으로 안내한다.
6. 시작/완료/다음 숙제 입력은 모두 이벤트로 기록한다.
7. 스캔 API의 재시도는 같은 idempotency key로 중복 세션을 만들지 않는다.

## 5. API 경계

- GET /api/v2/schedule : 조회만 수행
- POST /api/v2/schedule/rules : 반복 규칙 생성
- PATCH /api/v2/schedule/rules/:id : 규칙 수정/적용일 지정
- POST /api/v2/schedule/occurrences/:id/cancel : 특정 일정 취소
- POST /api/v2/schedule/occurrences/:id/makeup : 보강 생성
- GET /api/v2/homework : 숙제 조회
- POST /api/v2/homework : 숙제 등록
- PATCH /api/v2/homework/:id : 범위/상태 변경
- POST /api/v2/homework/:id/tasks : 숙제에서 할 일 생성
- GET /api/v2/tasks : 할 일 조회
- POST /api/v2/tasks : 직접 할 일 생성
- POST /api/v2/tasks/:id/complete : 완료
- POST /api/v2/tasks/:id/postpone : 미루기
- POST /api/v2/tasks/:id/restore : 미루기/취소 복원
- POST /api/v2/generation/run : 권한이 있는 내부 작업만 호출하는 반복 생성 명령

쓰기 API는 트랜잭션, 소유권 검사, 입력 검증, idempotency key를 적용한다. 프런트엔드는 도메인별 API를 사용하고 기존 API는 전환 기간 동안 호환 계층으로 유지한다.

## 6. 마이그레이션과 안전한 전환

1. 기존 테이블·컬럼·인덱스·트리거·실제 데이터 관계를 목록화한다.
2. V2 테이블을 추가한다. 기존 테이블은 삭제·초기화하지 않는다.
3. 기존 데이터를 읽기 전용으로 매핑하는 변환기를 작성한다.
4. 실제 사용자 데이터 복사 전 dry-run 보고서(건수, 누락, 중복, 연결 실패)를 만든다.
5. 샘플 사용자 데이터로 변환을 검증한다.
6. V2 API와 기존 API를 병행 운영한다.
7. 읽기 결과를 비교하고 불일치가 없을 때 사용자별 feature flag로 전환한다.
8. 오류 발생 시 flag를 끄고 기존 API로 되돌린다.
9. 충분한 안정화 기간이 지나기 전 기존 테이블과 호환 코드를 삭제하지 않는다.

금지 사항: DROP TABLE, TRUNCATE, 계정 재생성, 기존 UUID 교체, 과거 공부 기록 덮어쓰기.

## 7. 테스트 기준

- 동일한 반복 생성 요청을 2회 실행해도 데이터는 1개만 생성된다.
- 반복 규칙 변경 전 과거 일정은 유지된다.
- 특정 회차만 취소해도 다음 회차는 유지된다.
- 숙제 범위가 등록되면 빈 책 placeholder와 실제 범위가 동시에 남지 않는다.
- 숙제 → 할 일 연결에서 중복 task가 생기지 않는다.
- 사용자가 수정한 task의 날짜/시간/제목은 자동 생성기가 덮어쓰지 않는다.
- 미루기 후 취소하면 원래 날짜/시간/강조 표시가 복구된다.
- QR 스캔을 반복 전송해도 공부 세션이 중복 생성되지 않는다.
- 타임존은 Asia/Seoul 기준이며 자정 전후 날짜가 일관된다.
- iPhone, iPad, 데스크톱에서 동일한 데이터 상태가 표시된다.
- 기존 계정, 자료함, 공부 기록, 패스키 인증은 전환 전후 동일하게 유지된다.

## 8. 구현 순서

1. 현재 DB 전체 구조와 런타임 쿼리 의존성 인벤토리
2. 기존 데이터 매핑 표 및 변환 dry-run
3. V2 migration + repository/service 계층
4. 시간표 도메인 API 및 테스트
5. 숙제 도메인 API 및 테스트
6. 할 일 도메인 API 및 테스트
7. 반복 생성·중복 방지 작업
8. 플래너/QR/공부 기록 연동
9. 새 프런트엔드 화면과 상호작용
10. shadow comparison → 사용자별 전환 → 전체 배포

## 9. 아직 확정이 필요한 정책

- 숙제 범위 입력의 기본 단위와 복수 범위 처리
- 숙제의 기본 마감 시점(수업 시작 전/수업 당일/사용자 지정)
- 숙제에서 생성되는 할 일의 기본 시간 배정 정책
- 반복 숙제의 회차 생성 시점과 미완료 이월 정책
- 시간표 변경 시 이미 만들어진 숙제의 적용 범위

위 정책은 기존 사용 흐름과 사용자가 확정한 요구사항을 기준으로 정하며, 구현 전에 결정 로그에 기록한다.


## Implementation progress (2026-12-02)

### Added in the isolated V2 branch
- Additive migration `118_planning_v2_core.sql`: schedule rules/occurrences/exceptions, homework assignments/items, task items/dependencies, entity links, event history, and idempotent generation runs.
- Authenticated API namespace `/api/planning-v2`:
  - `GET /overview?from=YYYY-MM-DD&to=YYYY-MM-DD` — read-only snapshot; no recurrence generation side effects.
  - `POST /tasks` and `PATCH /tasks/:id/status` — create task and append status history.
  - `POST /homework` — create assignment and its ordered page/question/round items in one transaction.
  - `POST /schedule/rules` and `POST /schedule/occurrences` — create recurrence rule and idempotent dated occurrence.
- Integration tests cover create/read flows, multi-range homework items, duplicate occurrence keys, user isolation, and invalid time ranges.

### Not yet done
- No production database migration has been applied.
- No legacy data backfill or frontend cutover has occurred.
- The API is a foundation, not yet the replacement for existing Planner/Schedule/Tasks screens.
- Automated server test/typecheck execution is still required before merging; a successful Netlify preview status alone does not prove those checks passed.

### Legacy data audit utility
- Added `npm run audit:planning-v2` / `server/db/planning-v2-audit.js`.
- It performs SELECT-only inventory of legacy task, timetable, academy recurrence, homework, planner, material, and study tables. It reports table existence, row counts, distinct user counts where available, and columns.
- This command is deliberately separate from `npm run migrate`; it does not apply schema changes or alter records. It has not yet been run against the production Supabase database.

### Retry and duplicate protection
- Added `planning_idempotency_v2` with a user-scoped unique request key.
- V2 task writes and scan-origin homework writes accept the `Idempotency-Key` header and serialize same-key requests with a transaction-scoped advisory lock.
- Repeated requests return the existing entity instead of creating a duplicate. Scan-origin homework and homework-generated tasks are rejected if the client omits the key.
- Dated schedule occurrences already use a unique `(user_id, occurrence_key)`; duplicate keys return the original occurrence without overwriting it.


## User scheduling policy (2026-12-02)

These are hard constraints for the assignment engine. They take precedence over any learned preference or statistical optimization.

### Study-cafe periods and admission windows
- Operating window: 09:00–24:00 KST.
- Each hourly block has a focus interval from :00 through :50 and a break interval from :50 to the next hour :00.
- Entry/exit is blocked during focus intervals and allowed during break intervals. A task may continue through the break when needed; the scheduler must not force a stop at :50.
- Listening is a special fixed slot from 08:30–09:00, outside the regular operating window.
- **Period-count discrepancy to resolve before final timetable cutover:** 09:00–24:00 contains 15 hourly blocks, not 13. The engine should store actual local time intervals as the source of truth, not hard-code a 13-period array. UI labels can be configured after confirming which two blocks are excluded from the user's "13교시" count.

### Homework deadline window
- For homework entered on calendar date D, the earliest valid completion date is D+1.
- If linked to an academy class on date A, the latest valid completion date is A-1.
- Therefore the valid window is [D+1, A-1], inclusive. If the window is empty or no linked academy occurrence exists, do not invent a deadline; mark the assignment as needing a link/clarification and do not silently schedule it outside the window.
- Deadline computation uses Asia/Seoul calendar dates, not UTC date truncation.

### Hard subject/type placement constraints
- A 50-minute task is assigned to the earliest available eligible focus period before later eligible periods.
- Listening must be assigned to 08:30–09:00.
- Vocabulary must be assigned to the final study period of that day.
- 매3비 must be assigned to the study period immediately preceding vocabulary.
- If fixed slots conflict with another fixed commitment or the valid homework window, report the conflict; never silently violate the rule or duplicate a task.
- A task may extend into the :50–:00 break when the user allows it. Entry/exit restrictions are separate from task duration.

### Recurring homework without weekday selection
- Recurring homework creation must not require weekday selection.
- Support recurrence patterns based on intervals, completion/scan events, next academy occurrence, or manual "next run" generation. Weekday recurrence remains optional, not mandatory.
- Generated occurrences must be idempotent and must not overwrite manually adjusted dates/ranges.

### Adaptive placement and duration estimation
- Maintain per-user and per-subject/type estimates from observed actual study sessions: median/robust duration, completion ratio, lateness, interruption frequency, and time-of-day focus.
- Update estimates only from valid completed sessions; ignore accidental/duplicate scans and cancelled sessions.
- Use estimates to adjust duration and choose among eligible slots, preferring historically stronger focus windows for cognitively demanding work.
- Hard constraints above always win over statistical optimization. Adaptation may reorder only otherwise-valid slots and may never move listening, vocabulary, or 매3비 away from their fixed windows.
- Keep a transparent reason/explanation for automatic assignments (e.g. "50분 과제라 가장 빠른 빈 교시에 배치", "최근 이 과목의 저녁 집중도가 높아 배치").

### Required scheduler stages and conflict cases
1. Resolve homework-to-academy link and its next dated academy occurrence.
2. Compute the allowed date window [input date + 1, academy date - 1].
3. Estimate task duration from explicit user setting first, then reliable personal history, then conservative subject/type default.
4. Reserve immutable fixed slots (listening, vocabulary, 매3비, existing fixed appointments).
5. Fill remaining tasks by earliest eligible period, then optimize within equivalent choices using focus and completion statistics.
6. Permit continuation into break only if it does not violate a fixed admission/exit or another reservation.
7. Emit a conflict instead of forcing an invalid schedule when no legal slot remains.

Minimum conflict cases to test:
- Listening window overlaps an existing fixed appointment.
- Vocabulary's final-period reservation is occupied.
- 매3비's preceding period is occupied or unavailable.
- 50-minute tasks exceed available early periods.
- Homework entered on the day before its linked academy class (empty valid window).
- Homework has no linked academy class or multiple candidate academy links.
- Repeating homework has no weekday rule and is generated from next academy/completion event.
- Two tasks compete for the same subject-specific fixed slot.
- User manually moves a task after automatic assignment; future recalculation must preserve that override unless explicitly reset.


### Recurrence model refinement
- Added a separate `homework_rules_v2` + `homework_rule_items_v2` model. A repeating academy homework rule can contain several books/worksheets, each with its own duration, weekday time overrides, page/question/round target, and optional material link.
- Added `task_recurrence_rules_v2` for repeating personal tasks. These are not stored as homework and do not mutate the academy timetable.
- Homework instances remain dated `homework_assignments_v2` rows; generated instances can be deduplicated by `(user_id, homework_rule_id, rule_occurrence_key)`.
- Added authenticated creation endpoints for both rule types and included them in the read-only overview.

### Material and academy linkage refinement
- Added migration `120_homework_material_links_v2.sql` so each dated homework item can retain its own material/book/printout link, each assignment can point to the exact academy occurrence, and each generated task can point back to its homework item.
- The homework create API now validates ownership for every item-level material link and persists the link per item. This supports one academy assignment containing multiple distinct books/worksheets without flattening their ranges.


### Adaptive study history implementation
- Added `study_sessions_v2` as an additive source of completed-session facts: subject/type, planned and actual minutes, KST start time, completion/interruption outcome, focus rating, and interruption count.
- Added `estimatePlanningDuration`: explicit user duration wins; otherwise use the median of at least three recent completed/interrupted sessions for the same subject/type; otherwise use a conservative default.
- Added `planningFocusByHour`: summarizes recent completed-session focus ratings by KST hour.
- These statistics may optimize flexible slots only. Fixed listening/vocabulary/매3비 slots and homework deadline windows remain hard constraints.
- No historical study rows are rewritten; legacy study history remains available for audited mapping.


## Learning assistant behavior and universal homework representation

### One homework can contain many materials and many separate ranges
- An assignment is the single obligation; its ordered items represent individual books, printouts, subjects, rounds or named subtasks.
- Each item supports multiple independent `ranges[]` segments. A segment has a type (`pages`, `questions`, `rounds`, `custom`), optional from/to, unit, label, explicit values and metadata.
- Examples: pages 12–20 plus 31–38; English questions 1–8 and 15–22; mock exam 3회; math 4단원 2·5·7번; worksheet sections A and C. Do not flatten disjoint ranges into a false continuous range.
- A material link is optional for generic tasks but required before changing a book/printout's progress. A QR code resolves to the material first, then the matching homework item and academy occurrence.
- Completion is tracked per segment and item, with assignment-level completion derived from all required items. Repeated scans and repeated completion submissions remain idempotent.
- `no_homework` is an explicit decision, never inferred from a missing registration. Missing or ambiguous information stays in draft and asks only for the missing fact.

### Planning is constraint-first, then adaptive
- Hard constraints: academy-linked deadline window; cafe operating hours; fixed listening/vocabulary/매3비 slots; fixed user events; dependencies; already-started or completed work.
- Soft optimization: earliest-first 50-minute tasks, focus-by-hour/subject, recent actual duration, completion/interruption patterns, task switching cost and remaining workload.
- If no valid schedule exists, show the conflicting constraints and options; never silently violate a fixed slot or homework deadline.
- Replan only affected future work after a new homework entry, academy change/cancellation, completed task, missed task, or changed availability. Preserve completed/history and manual overrides.
- Estimates include sample count and confidence. Explicit user-entered duration always wins; sparse history falls back to a conservative default.

### The assistant is proactive, not just a calendar
- Daily overview: what is due, what must be done today, what can be moved, and why.
- Now/next/upcoming guidance with a clear action, expected duration, material/range and deadline.
- Notifications are event-driven (new homework, approaching deadline, schedule change, next task) and deduplicated; no noisy repeated reminders.
- After a task is completed or delayed, update remaining workload and re-evaluate only the future schedule.
- Kiosk mode stays a lightweight, isolated client. It must not download the full app's page bundles or trigger planner prefetch; camera, barcode, seat tracking and timer APIs remain separate from planner internals.


### User-defined study-cafe allocation policy
- Operating window: 09:00–24:00 KST, represented by 13 configured study periods. Period definitions are configurable rather than inferred from the number of clock hours.
- Each period's focus block is :00–:50. The following :50–:00 is a break; tasks may continue through a break only when continuation is allowed/needed.
- Listening is fixed at 08:30–09:00, before opening.
- A 50-minute task gets the earliest available period before flexible-duration tasks.
- Vocabulary is fixed to the final configured period; 매3비 is fixed to the immediately preceding period.
- Homework availability starts the day after the homework is entered and ends on the day before the linked academy occurrence. Invalid or impossible windows are rejected rather than silently rescheduled outside the window.
- Repeating homework and repeating tasks do not require weekday selection; they can be driven by interval or linked academy occurrences.
- Historical duration/focus statistics may adjust only flexible assignments. They cannot override fixed time slots or homework deadlines.
- The 13 configured period starts currently follow the schedule's explicit period configuration; deployments should preserve the user's period map instead of deriving 15 hourly periods from the 09:00–24:00 operating window.
