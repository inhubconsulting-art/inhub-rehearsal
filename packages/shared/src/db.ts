/**
 * ===== 쉬운 설명 =====
 * 무엇: DB 표(테이블)마다 어떤 칸이 있는지를 코드가 알 수 있게 적어 둔 목록입니다.
 * 언제: 웹앱·상시 서버가 DB에서 읽은 값을 다룰 때 오타를 막기 위해.
 * 리뷰 포인트: supabase/migrations 의 표 구조와 같은 내용입니다. 건너뛰어도 됩니다.
 * =====================
 */
/** DB 행 타입 (supabase/migrations 의 테이블과 1:1) */

export type Role = "learner" | "instructor" | "admin";
export type CohortStatus = "ready" | "running" | "paused" | "ended";
export type ConversationMode = "text" | "voice";
export type SessionStatus = "active" | "ended" | "evaluating" | "evaluated" | "failed";

export interface ProfileRow {
  id: string;
  name: string;
  organization: string | null;
  email: string | null;
  role: Role;
  created_at: string;
  /** 부서 (선택) */
  department: string | null;
  /** 업종 id (profile.ts 의 PROFILE_INDUSTRIES) */
  industry: string | null;
  /** 직무 대분류 id (JOB_CATEGORIES) */
  job_category: string | null;
  /** 세부 직무 id */
  job_id: string | null;
  /** '기타 (직접 입력)'일 때 직접 쓴 직무명 */
  job_custom: string | null;
  /** 경력 id (CAREER_BANDS) */
  career: string | null;
  /** 프로필 완성 시각. 비어 있으면 첫 로그인 후 '프로필 완성' 화면으로 안내 */
  profile_completed_at: string | null;
}

export interface ScenarioRow {
  id: string;
  title: string;
  industry: string;
  type: string;
  difficulty: string;
  status: "draft" | "published" | "archived";
  current_version: number;
  created_at: string;
  updated_at: string;
  /** '연습하기'(개인 연습)에 보여줄지 (마이그레이션 전에는 없음) */
  practice_public?: boolean;
  /** 분야 cs/leadership, 고객사·부서 id (20261228 마이그레이션 전에는 없음, 비어 있으면 미분류) */
  category?: string;
  client_id?: string | null;
  department_id?: string | null;
}

/** 고객사 (시나리오 분류용, 관리자 '고객사·부서' 화면) */
export interface ClientRow {
  id: string;
  name: string;
  sort: number;
  hidden: boolean;
  created_at: string;
}

/** 고객사별 부서 */
export interface DepartmentRow {
  id: string;
  client_id: string;
  name: string;
  sort: number;
  hidden: boolean;
  created_at: string;
}

export interface ScenarioVersionRow {
  id: string;
  scenario_id: string;
  version: number;
  content: unknown; // ScenarioContent (zod 로 검증 후 사용)
  created_by: string | null;
  created_at: string;
}

export interface CohortRow {
  id: string;
  title: string;
  course_name: string | null;
  client_name: string | null;
  starts_at: string | null;
  instructor_id: string | null;
  join_code: string;
  status: CohortStatus;
  allowed_modes: ConversationMode[];
  time_limit_sec: number | null;
  sequential: boolean;
  announcement: string | null;
  budget_usd: number | null;
  created_at: string;
  /** 보관한 시각. 값이 있으면 목록에서 '보관됨'으로 분류 */
  archived_at: string | null;
}

export interface CohortScenarioRow {
  cohort_id: string;
  scenario_id: string;
  scenario_version: number;
  position: number;
  required: boolean;
}

export interface EnrollmentRow {
  id: string;
  cohort_id: string;
  user_id: string;
  joined_at: string;
  last_seen_at: string | null;
  consent_at: string;
  /** 입장 당시 프로필 사본 (ProfileSnapshot). 이 기능 전에 입장한 경우 비어 있음 */
  profile_snapshot: unknown | null;
  /** 어떻게 들어왔는지: qr / link / code (이 기능 전에 입장한 경우 비어 있음) */
  entry_source: "qr" | "link" | "code" | null;
}

export interface SessionRow {
  id: string;
  cohort_id: string;
  enrollment_id: string;
  user_id: string;
  scenario_id: string;
  scenario_version: number;
  mode: ConversationMode;
  status: SessionStatus;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  turn_count: number;
  current_emotion: number | null;
  peak_emotion: number | null;
  openai_call_id: string | null;
  last_activity_at: string;
  usage: Record<string, number>;
  /** 고객 용건에 모두 답이 나왔다고 판단한 시각 (마무리 신호·자동 종료 기준). 마이그레이션 전에는 없음 */
  resolved_at?: string | null;
  /** 연결·이관 기록 (마이그레이션 전에는 없음) */
  handoff?: SessionHandoff | null;
  /** 리포트 전에 '내 멘트 고쳐 보기'를 거쳐야 하는지 (연습하기·관리자 테스트, 20261228010000 마이그레이션 전에는 없음) */
  rewrite_required?: boolean;
  /** 이 상담을 녹음하는지 (녹음 스위치, 20261228020000 마이그레이션 전에는 없음) */
  record_audio?: boolean;
  /** 녹음 정보: 브라우저 녹음 시작 시각(ms)·형식·평소 목소리 3문장 여부 */
  recording?: { startedAt?: number; mimeType?: string; ext?: string; baseline?: boolean } | null;
}

/** 상담사가 '내 멘트 고쳐 보기'에서 고친 말 (원래 대화는 messages 에 그대로) */
export interface SessionRewriteRow {
  id: string;
  session_id: string;
  message_id: string;
  seq: number;
  original: string;
  rewritten: string;
  created_at: string;
}

export interface SessionHandoff {
  /** pending: 고객이 연결을 받아들이고 기다리는 중 / done: 수강생이 연결·이관을 마침 */
  status: "pending" | "done";
  target?: string;
  memo?: string;
  at?: string;
}

export interface MessageRow {
  id: string;
  session_id: string;
  seq: number;
  role: "learner" | "customer";
  content: string;
  emotion: number | null;
  created_at: string;
}

export interface EvaluationRow {
  id: string;
  session_id: string;
  grade: string;
  total_score: number;
  result: unknown; // EvaluationResult
  model: string;
  prompt_version: string;
  created_at: string;
}

export interface InstructorNoteRow {
  id: string;
  evaluation_id: string;
  /** 작성자가 탈퇴하면 비어 있을 수 있음 */
  author_id: string | null;
  comment: string | null;
  score_override: number | null;
  created_at: string;
  updated_at: string | null;
}

export interface JobPayload {
  kind: "evaluate_session" | "summarize_cohort";
  sessionId?: string;
  cohortId?: string;
}
