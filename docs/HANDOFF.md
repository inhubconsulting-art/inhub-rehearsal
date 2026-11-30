<!--
===== 쉬운 설명 =====
무엇: 인허브 리허설 개발 인수인계 문서입니다. 서비스 구조, 개발·배포 방법, 핵심 로직, 진행 중인 작업, 남은 문제를 한곳에 모았습니다.
언제: 다른 개발자나 다른 Claude가 이 서비스 개발을 이어받을 때 가장 먼저 읽습니다.
리뷰 포인트: '7. 진행 중인 작업'이 실제 GitHub 상태와 맞는지 확인하세요. 큰 작업이 끝날 때마다 7·8장을 갱신합니다.
=====================
-->

# 인허브 리허설 · 개발 인수인계

마지막 갱신: 2026-11-30

**처음 읽는 분께:** 아래 순서대로 읽으면 됩니다.
1. 저장소 맨 위 [`CLAUDE.md`](../CLAUDE.md): 작업 규칙입니다. 꼭 지켜야 합니다.
2. 이 문서 1~6장: 서비스 구조와 동작 방식
3. 이 문서 7~8장: 지금 하던 일과 다음에 할 일

저장소 주인은 비개발자입니다. 설명과 주석, 커밋 메시지, PR 설명은 쉬운 한국어로 씁니다.

---

## 1. 서비스 한눈에

CS 교육 시간에 수강생 20~30명이 동시에 AI 고객과 텍스트나 음성으로 응대를 연습합니다. 대화가 끝나면 AI가 근거를 붙인 리포트를 만들어 줍니다.

| 사용자 | 하는 일 | 주요 화면 |
|---|---|---|
| 수강생 (`learner`) | QR·코드로 교육 입장 → 시나리오 브리핑 → AI 고객과 대화 → 리포트. 이용권으로 개인 연습 | `/learn`, `/practice`, `/home` |
| 강사 (`instructor`) | 교육 차수 운영, 실시간 모니터링, 대화 열람, 코멘트, 반 전체 분석·발표 화면 | `/instructor` |
| 관리자 (`admin`) | 시나리오 편집·버전 관리, 사용자·권한, 이용권, 표현 목록, 사용량·비용 | `/admin` |

- 실서비스: https://inhub-rehearsal.vercel.app
- 저장소: https://github.com/inhubconsulting-art/inhub-rehearsal
- 서비스 소개: [README.md](../README.md) / 설치·배포: [docs/SETUP.md](SETUP.md)

---

## 2. 구조

```
브라우저 ──(화면·API)── Vercel: apps/web (Next.js 15)
   │                        │
   │ WebRTC 음성 직결        ├── Supabase (Postgres·Auth·Realtime·Queues)
   └──── OpenAI Realtime    │
              ▲             └── Railway: apps/worker (Fastify 상시 서버)
              └── 사이드밴드 WebSocket ──┘
```

| 폴더 | 역할 | 배포 |
|---|---|---|
| `apps/web` | 모든 화면과 API(Route Handlers). 텍스트 대화 한 턴 처리 | Vercel. main은 실서비스, dev와 기타 브랜치는 Preview(테스트 주소) |
| `apps/worker` | 상시 서버. ① 음성 통화 사이드밴드(전사 저장, 감정 판단, 시간 제한) ② 평가 대기열 처리 ③ 1분마다 방치된 대화 정리 ④ 2분마다 밀린 대화 분석 | Railway. **main 기준으로만 배포**되며 dev에는 테스트 서버가 없습니다 |
| `packages/shared` | 웹과 worker가 함께 쓰는 규칙: AI 지시문, 감정 계산, 종료 규칙, 시나리오·평가 형식(Zod) | 두 앱에 함께 묶여 배포 |
| `supabase/migrations` | DB 구조와 접근 규칙(RLS). 자동 반영되지 않으므로 SQL Editor에서 직접 실행 | 수동 |
| `supabase/seed.sql` | 기본 시나리오 4개(여권, 건강검진, 해외결제, 보험금) | 수동 |
| `scripts/simulate` | 대화 시뮬레이터(`npm run sim`). 가상 수강생이 실습해 보고 리포트를 만듦 | 로컬 전용 |
| `docs/` | 문서. 아래 표 참고 | — |

**기술:** TypeScript 하나로 작성, npm workspaces 모노레포, Node 22 이상. Next.js 15와 React 19, Tailwind v4, Recharts, Fastify 5, Zod, OpenAI SDK(Responses API, Realtime)를 씁니다.

**문서 목록**
| 문서 | 내용 |
|---|---|
| [SETUP.md](SETUP.md) | 계정 가입, 환경변수, 배포, 첫 관리자 지정, 비용 추정 |
| [CONVERSATION_FLOW.md](CONVERSATION_FLOW.md) | AI 고객이 아는 것, 종료 규칙, 연결·이관. 감정 점수제 이전 내용이 일부 섞여 있으므로 4장을 우선으로 봅니다 |
| [ANALYTICS.md](ANALYTICS.md) | 학습 데이터 수집 표(`learner_events`, `session_analytics` 등) |
| [METABASE.md](METABASE.md) | 운영 분석 도구 Metabase 연결 (읽기 전용 계정) |
| [scripts/simulate/README.md](../scripts/simulate/README.md) | 시뮬레이터 사용법 |

---

## 3. 개발 · 배포 방법

### 내 컴퓨터에서 실행
```bash
npm install
npm run dev:web       # http://localhost:3000
npm run dev:worker    # 음성·리포트까지 확인할 때
npm run typecheck     # 커밋 전에 꼭 실행 (테스트 코드 대신 타입 검사 + 시뮬레이터로 확인)
```
- 환경변수는 `.env`에 넣습니다. 목록은 [`.env.example`](../.env.example)에 있습니다. `.env`는 절대 저장소에 올리지 않습니다.
- 주요 변수: Supabase 3종, `OPENAI_API_KEY`, 모델 이름(`OPENAI_CHAT_MODEL`, `OPENAI_CLASSIFIER_MODEL`, `OPENAI_EVAL_MODEL`은 모두 `gpt-5-mini`, `OPENAI_REALTIME_MODEL`은 `gpt-realtime-2.1-mini`), `OPENAI_REASONING_EFFORT=low`, `WORKER_URL`, `WORKER_SHARED_SECRET`.

### 브랜치와 배포 (CLAUDE.md 1장 요약)
1. dev에서 작업하거나, dev에서 `claude/...` 브랜치를 따서 작업합니다. **main에는 절대 직접 push하지 않습니다.**
2. dev에 push하면 Vercel이 테스트 주소를 만들어 줍니다. 다만 worker는 main 기준이라 음성 관련 변경은 테스트 주소에서 일부만 확인됩니다.
3. dev → main은 PR로만 합칩니다. PR 설명에 들어갈 것:
   - "Merge 전 테스트 주소에서 확인할 것" 체크리스트
   - "수업 중에는 Merge하지 마세요" 안내
4. **Merge는 사람이 합니다.** Claude는 Merge하지 않습니다.
5. DB를 바꾸면 `supabase/migrations/`에 새 SQL 파일을 추가합니다. 여러 번 실행해도 안전해야 하고(`if not exists`), 칸 추가 위주로 만들어 지금 운영 코드와도 호환되게 합니다. PR 설명 **맨 위**에 `⚠️ 배포 전에 Supabase SQL Editor에서 ○○.sql 먼저 실행`을 적습니다.

### 코드 규칙 (CLAUDE.md 4장 요약)
- 모든 파일 맨 위에 `===== 쉬운 설명 =====` 주석(무엇/언제/리뷰 포인트)을 답니다.
- 날짜는 `lib/format.ts`의 `fmtDate`와 `fmtDateTime`만 씁니다. 서버가 UTC라 한국 시간 지정이 필요합니다.
- 실시간 연결 이름은 `lib/realtime.ts`의 `uniqueTopic`, 알림은 `components/Toast.tsx`의 `useToast`를 씁니다.
- 커밋 메시지는 한국어로 씁니다.

### 도구·계정 메모
- 이 컴퓨터에는 `gh`가 설치되어 있고 `inhubconsulting-art` 계정으로 로그인되어 있습니다. 다른 컴퓨터에서는 `gh auth login`이 필요합니다.
- git 작성자 설정이 없어 Claude 커밋은 `git -c user.name=Claude -c user.email=noreply@anthropic.com commit ...`으로 만들었습니다.
- `apps/web/tsconfig.tsbuildinfo`, `simulations/`, `Claude outputs/`, `*.xlsx`는 커밋하지 않습니다. 앞의 하나는 빌드 임시 파일이고, 나머지 셋은 `.gitignore`에 들어 있습니다.
- 루트의 `_t.ts`는 예전 임시 확인용 파일입니다. 지워도 됩니다.

---

## 4. 핵심 동작: AI 고객 대화

서비스에서 가장 자주 손보는 부분입니다. 텍스트·음성·시뮬레이터가 모두 `packages/shared`의 같은 함수를 씁니다.

### 텍스트 한 턴의 순서 ([messages/route.ts](../apps/web/src/app/api/sessions/[id]/messages/route.ts))
1. 수강생 말을 저장합니다.
2. AI 고객 답을 만듭니다. 고객 지시문 뒤에 '진행 안내'(지금 감정에 맞는 말투·행동, 마무리 신호)를 붙여서 보냅니다.
3. 판단 AI(classifier)가 최근 대화를 보고 **이번 상담원 말에서 일어난 사건**을 고릅니다. 해결 여부, 고객이 끝내려는지, 이관 수락 여부도 함께 판단합니다.
4. 코드가 가중치 표로 감정 점수를 계산하고 저장합니다.
5. `decideTurnOutcome`으로 대화를 계속할지 끝낼지 정합니다.

음성은 브라우저가 OpenAI Realtime과 직접 통화합니다. worker의 [sideband.ts](../apps/worker/src/sideband.ts)가 같은 통화에 붙어서 3~5단계를 수행합니다. 감정 단계가 바뀌면 시스템 메시지로 고객 AI에게 알립니다.

### 파일별 역할
| 파일 | 내용 | 고칠 때 주의 |
|---|---|---|
| [prompt.ts](../packages/shared/src/prompt.ts) | 고객 지시문, 감정 단계별 말투·행동표(`EMOTION_BEHAVIOR`), 진행 안내(`buildTurnDirectives`), 판단 AI 지시문(`buildClassifierPrompt`), 평가 지시문 | 고치면 `PROMPT_VERSION`을 올립니다(시뮬레이션 비교용) |
| [mood.ts](../packages/shared/src/mood.ts) | 감정 사건 목록과 가중치(`MOOD_EVENTS`), 점수 계산(`applyMoodEvents`) | 숫자를 바꾸면 `PROMPT_VERSION`도 올립니다 |
| [emotion.ts](../packages/shared/src/emotion.ts) | 판단 AI 답안지 양식(`CustomerJudgmentSchema`), 종료 사유(`EndReason`) | |
| [flow.ts](../packages/shared/src/flow.ts) | 종료 규칙 한 곳 | |
| [scenario.ts](../packages/shared/src/scenario.ts) | 시나리오 형식(페르소나, 속마음, 감정이 오르는/누그러지는 경우, 연결 가능한 곳, 평가 기준) | |

### 감정 점수 (0~100)
진행 중인 브랜치에만 있고 아직 운영에는 없습니다(7장 참고). 운영 중인 main은 0~4 단계 방식입니다.
- 판단 AI는 사건만 고르고 점수는 코드가 매깁니다. AI에게 숫자를 직접 매기게 하면 들쭉날쭉해서 이 방식을 택했습니다.
- 대표 가중치(전체 목록은 `MOOD_EVENTS`):
  - 화가 나는 쪽: 반말·무례 반복 +25, 책임자 요구 거절 +20, 첫 반말·무례 +15, 고객 탓 +15, 규정만 반복 +10
  - 누그러지는 쪽: 공감 −5, 진심 어린 사과 −10, 구체적 해결책 −10, 처리 완료 −15
- 계산 규칙:
  - 화나는 쪽 점수에는 인내심 배율을 곱합니다(인내심 1 ×1.4 ~ 5 ×0.7).
  - 한 턴에 최대 +30점 오르고, 최대 −15점 내려갑니다.
  - 반말·무례를 사과하기 전에는 점수가 내려가지 않습니다.
- 점수 구간 → 단계: 0~19 차분 / 20~39 약간 불만 / 40~59 불만 / 60~79 화남 / 80~99 매우 화남 / 100 극한.

### 종료 규칙 (`flow.ts`, 위에서부터 먼저 걸리는 것)
1. 고객이 연결·이관을 받아들임 → 바로 끝내지 않고 '연결 대기' 상태가 됩니다. 수강생이 [연결·이관] 버튼으로 인계 메모를 쓰고 마치면 `transferred`로 끝납니다.
2. 고객이 끝내는 말을 함 → 해결됐거나 감정이 40점 미만이면 `resolved`, 그 밖에는 `customer_left`로 끝납니다. 단, 해결되지 않았고 상담원이 4번 말하기 전이면 끝내지 않습니다.
3. **분노 종료:** 100점이고 상담원이 4번 이상 말했으면 `customer_left`로 끝납니다. 단, 이번 턴이 고객의 첫 책임자 요구면 이관할 기회를 주기 위해 끝내지 않습니다.
4. 해결됐고 상담원이 마무리 인사를 함 → `resolved`
5. 해결된 뒤 수강생이 2번 더 말함 → `resolved`. 처음 해결되면 고객에게 마무리 신호를 보냅니다.
6. 최대 턴 수나 제한 시간 → `turn_limit` / `time_limit`

서버 판단으로 끝나면 대화 화면에 종료 이유 카드를 3.5초 보여 준 뒤 리포트로 이동합니다([Conversation.tsx](../apps/web/src/components/learner/Conversation.tsx)).

### 음성 모드
자동 '말 끝 감지'를 껐습니다(`turn_detection: null`). 수강생이 **[녹음 시작] [중단] [이어서 녹음] [다시 녹음] [보내기]** 버튼으로 말을 보냅니다([useVoiceCall.ts](../apps/web/src/components/learner/useVoiceCall.ts)). 실수로 녹음된 말에 고객이 답하지 않게 하려는 것입니다.
- 그 대신 음성 리포트의 '말한 시간·끼어들기' 분석이 기록되지 않습니다. 보완은 아직 하지 않았습니다(8장).

---

## 5. 핵심 동작: 평가 · 리포트

1. 대화가 끝나면 평가 작업이 대기열(Supabase Queues)에 들어갑니다.
2. worker의 [jobs.ts](../apps/worker/src/jobs.ts)가 평가 AI로 점수, 7대 역량, 필수 절차, 잘한 점, 개선할 점을 만듭니다.
3. 평가에 **인용한 수강생 발화가 실제 대화에 있는지** 검사합니다. 틀리면 한 번 다시 시키고, 그래도 틀린 인용은 버립니다.
4. `evaluations`에 저장한 뒤 대화 분석(응답 시간, 쿠션어 등)을 `session_analytics`와 `utterance_analytics`에 남깁니다.
5. 리포트 화면은 [ReportView.tsx](../apps/web/src/components/report/ReportView.tsx)입니다. 강사가 요청하면 반 전체 요약도 같은 대기열로 만듭니다.

---

## 6. 데이터 (Supabase)

| 표 | 내용 |
|---|---|
| `profiles` | 사용자, 역할(`learner`/`instructor`/`admin`), 프로필 속성 |
| `cohorts`, `cohort_scenarios`, `enrollments` | 교육 차수(`ready`/`running`/`paused`/`ended`), 차수별 시나리오, 수강 등록(입장 경로 포함) |
| `scenarios`, `scenario_versions` | 시나리오(`draft`/`published`/`archived`)와 버전. 수정할 때마다 새 버전이 생기고, 진행 중인 교육은 기존 버전을 유지합니다 |
| `sessions` | 실습 1회(`active` → `ended` → `evaluating` → `evaluated`/`failed`), 종료 사유, 현재 감정, 이관 정보 |
| `messages` | 발화 |
| `evaluations`, `instructor_notes`, `cohort_summaries` | 평가 결과, 강사 코멘트, 반 전체 요약 |
| `pass_ledger` | 개인 연습 이용권 |
| `learner_events`, `session_analytics`, `utterance_analytics`, `phrase_lexicon` | 학습 데이터 수집과 표현 목록([ANALYTICS.md](ANALYTICS.md)) |
| `audit_logs` | 관리 작업 기록 |

- **쓰기는 모두 서버(service_role)가 합니다.** 브라우저는 RLS로 허용된 행만 읽습니다. 수강생은 자기 기록만, 강사는 담당 차수만 볼 수 있습니다.
- 주요 DB 함수: `append_message`, `end_session`, `set_customer_emotion`, `set_customer_mood`(신규), `consume_pass`, 대기열(`enqueue_job`, `read_jobs` 등).
- 분석용으로 개인정보를 뺀 `analytics` 스키마와 읽기 전용 계정(`metabase_ro`)이 있습니다.

---

## 7. 진행 중인 작업

| 무엇 | 어디 | 상태 |
|---|---|---|
| 지시문 몰입감 개선, 감정 연동, 분노 종료, 종료 안내, 음성 녹음 버튼 (지시문 `2026-11-27.3`) | main | **PR #8로 운영 반영 완료** (2026-11-30) |
| **감정 점수 0~100 + 공단 시나리오 4개** (지시문 `2026-11-30.2`) | 브랜치 `claude/emotion-score-100` (최신 커밋 `fd5d74e`) | **검증 중.** dev에는 아직 합치지 않았습니다 |

### `claude/emotion-score-100`에 들어 있는 것
- 감정 점수제 (4장): `mood.ts` 신규, 판단 AI가 사건만 고르도록 변경, 점수를 DB에 저장
- 공단 시나리오 4개: 수영 강습 중도 환불, 거주자우선주차 재배정 탈락, 문화센터 대관 취소, 헬스장 기구 고장 부상
  - **draft** 상태로 들어갑니다. 기관명은 '○○구 시설관리공단'이고, 규정·금액은 교육용 예시입니다.
- 마이그레이션 2개 (아직 운영 DB에서 실행하지 않았습니다):
  - `20261130000000_customer_mood_score.sql`: 점수 칸 추가. 먼저 실행해도 서비스가 깨지지 않습니다.
  - `20261130010000_gongdan_scenarios.sql`: 공단 시나리오 4개
- 시뮬레이터 보완: 점수 기록, 이관이 정답인 시나리오에서는 `transferred`도 정상으로 판정, 공단 시나리오를 마이그레이션 파일에서 읽기

### 지난 시뮬레이션 결과 (지시문 `2026-11-30.1`)
- 기존 시나리오: 기대 결과 실패 24건 → 15건, 모범 응대 4건 모두 '문제 해결'
- 점수 구간별 고객 행동이 뚜렷하게 갈림: 80~99점에서 정보 질문 0%, 따지기·압박 100%
- 문제 4가지를 찾았고 `fd5d74e`(`2026-11-30.2`)에서 고쳤습니다:
  1. 화가 너무 빨리 풀림: 내려가는 폭을 한 턴 −15점으로 제한하고, 누그러짐 사건이 이중으로 세지지 않게 하고, 첫인사의 사과는 세지 않게 했습니다.
  2. 이관 과다: 고객은 80점 이상일 때만 먼저 책임자를 찾게 하고, 수영 시나리오의 연결 대상을 비웠습니다.
  3. 이관이 정답인 시나리오를 시뮬레이터가 실패로 셈: 시뮬레이터 기대값을 고쳤습니다.
  4. 기분 좋게 끝났는데 '고객이 끊음'으로 기록됨: 40점 미만이면 '문제 해결'로 처리하게 했습니다.

### ⚠️ 검증이 멈춘 상태
`2026-11-30.2` 검증 시뮬레이션이 **OpenAI 크레딧 부족(429 no credits)으로 2회만 돌고 멈췄습니다.** 정상으로 끝난 2회(수영 환불)에서는 한 턴 −15점 제한이 의도대로 작동했습니다. 크레딧을 충전한 뒤 다시 돌려야 합니다.

---

## 8. 다음에 할 일 (순서)

1. **OpenAI 크레딧 충전 확인.** platform.openai.com → Settings → Billing. 실서비스와 같은 조직이면 서비스도 멈춰 있을 수 있습니다. 자동 충전을 켜 두길 권합니다.
2. **검증 시뮬레이션 다시 돌리기.** 약 $3이 들고, 동시 8개로 돌리면 20~25분쯤 걸립니다.
   ```bash
   npm run sim -- --quick --source seed --scenarios 22222222 --repeat 2 --concurrency 8 --label 공단_수정   # 공단 64회 (중점)
   npm run sim -- --quick --source seed --scenarios 11111111 --concurrency 8 --label 기존_수정              # 기존 32회 (회귀)
   ```
   - 비교 대상은 `simulations/20261130-094732-공단_점수100`과 `simulations/20261130-101627-기존_점수100`입니다. `simulations/`는 git에 올라가지 않아 이 컴퓨터에만 있습니다.
   - 볼 것: 화난 고객이 풀리는 속도, 이관 비율(지난번 64회 중 35회), '고객이 끊음' 오기록, 기대 결과 실패 수
   - 결과 파일: `simulations/<실행ID>/report.html`과 `sessions.jsonl`(턴별 `events`·`mood` 포함)
   - 429 오류가 크레딧 문제가 아니라 한도 문제라면 `--concurrency`를 5로 낮춥니다.
3. **결과가 괜찮으면** `claude/emotion-score-100`을 dev에 합치고 dev → main PR을 만듭니다.
   - PR 설명 맨 위: `⚠️ 배포 전에 Supabase SQL Editor에서 20261130000000_customer_mood_score.sql, 20261130010000_gongdan_scenarios.sql 먼저 실행`
   - 공단 시나리오는 관리자 화면에서 규정·금액을 실제 공단 기준으로 고친 뒤 '공개'로 바꾸라고 안내합니다.
   - 공단 시나리오 SQL은 아직 어디에서도 실행하지 않았기 때문에, 새 파일을 만들지 않고 직접 고쳤습니다. 운영 DB에서 한 번이라도 실행한 뒤에는 새 파일로만 바꿉니다.
4. **사용자 확인이 필요한 것**
   - **반말 짚기를 코드로 처리할지:** 존댓말 사이에 섞인 반말을 고객이 잘 짚지 못합니다. 지시문만으로는 여러 번 시도해도 잡히지 않았습니다. 제안한 방식은 판단 AI가 `rude` 사건을 고르면, 다음 턴 고객 지시문에 "이번 답변에서 반드시 말투부터 짚으라"고 직접 넣는 것입니다.
   - 가중치 숫자 조정 여부
   - 음성 '말한 시간·끼어들기' 분석 보완 여부: 녹음 버튼을 누른 시각으로 기록하는 방식입니다.
5. **문서 정리:** 감정 점수제가 운영에 반영되면 [CONVERSATION_FLOW.md](CONVERSATION_FLOW.md)와 README의 감정 설명(5단계)을 점수제로 고칩니다.

### README 로드맵에 남은 기능
- 가입 시 6자리 코드 이메일 인증
- 관리자 회원 정보 수정
- 모바일 대화 화면 최적화
- 시나리오 이전 버전 보기·되돌리기

---

## 9. 작업하며 알게 된 점

**AI 지시문**
- 지시문에 넣은 예시 문장은 AI가 그대로 베낍니다. "아니 근데요"는 56회, "좀 오래 걸리네요"는 17회 나왔습니다. 행동을 묘사하고 따옴표 예시는 최소화합니다.
- '하지 마라' 규칙은 잘 지켜지지 않습니다. 꼭 지켜야 하는 것은 코드로 처리합니다(분노 종료, 점수 계산).
- 판단 AI는 '용건이 아직 안 풀림'을 '화남'과 섞기 쉽습니다. 그래서 "상담원이 실제로 한 말과 태도만 보고 사건을 고르라"고 지시합니다.

**사용자와 합의한 방향**
- 고객은 감정에 따라 말투와 **행동**이 확실히 달라져야 합니다. 화가 났는데 정보만 계속 묻는 것은 비현실적이라고 봤습니다.
- 욕설·혐오·인신공격·위협만 금지합니다. 짜증·비꼼·말 자르기는 허용합니다.
- 고객은 반말하지 않습니다. 교육 현장의 부담 때문에 보류했습니다.
- 화난 채로 끝나면 고객은 감사 인사를 하지 않습니다.
- 책임자 연결 요구에는 알겠다고 하고 [연결·이관] 버튼으로 넘기는 것이 정석입니다. 종료는 판단 AI의 판단으로 자연스럽게 정해지게 합니다.
- "확인 후 다시 안내드리겠습니다" 같은 미루기는 이 서비스에서 다루지 않습니다. 가상 수강생도 미루지 않게 했습니다.

**시뮬레이터**
- 각 조합을 1~2회만 돌리므로 결과에 우연이 섞입니다. 가상 수강생의 응대 품질도 결과에 크게 영향을 줍니다.
- 이미 동시 실행을 지원합니다(`--concurrency`, 기본 3). 실습 하나 안의 턴은 순서대로 진행할 수밖에 없습니다.
- `--mock`으로 가짜 AI를 써서 비용 없이 흐름만 점검할 수 있습니다. 커밋 전에 한 번 돌려 보면 좋습니다.
