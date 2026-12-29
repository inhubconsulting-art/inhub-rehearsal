/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 한 개가 반드시 가져야 할 항목(양식)을 정의합니다. 업종·유형·난이도 목록과 한글 이름, 평가 역량 7가지도 여기
 *     있습니다.
 * 언제: 관리자가 시나리오를 저장할 때 빠진 항목이 없는지 검사하고, AI 지시문을 만들 때 재료로 쓰입니다.
 * 리뷰 포인트: PRD 5.1 시나리오 템플릿 표와 항목이 맞는지, 역량 7가지(PRD 6.1)와 한글 이름이 맞는지 확인하세요.
 *         toLearnerView 는 수강생에게 보여줘도 되는 정보만 골라내는 함수입니다 — 페르소나의 숨은 동기·루브릭이 빠져 있는지
 *         보세요.
 * =====================
 */
import { z } from "zod";

/** 평가 역량 (PRD 6.1) */
export const COMPETENCIES = [
  "greeting_procedure",
  "listening",
  "empathy",
  "problem_solving",
  "accuracy",
  "language",
  "voice_delivery",
] as const;
export type Competency = (typeof COMPETENCIES)[number];

export const COMPETENCY_LABELS: Record<Competency, string> = {
  greeting_procedure: "인사·표준 절차",
  listening: "경청·니즈 파악",
  empathy: "공감·감정 관리",
  problem_solving: "문제 해결·대안 제시",
  accuracy: "정확성·정책 준수",
  language: "언어 표현",
  voice_delivery: "음성 전달력",
};

export const INDUSTRIES = ["public", "medical", "finance", "insurance", "retail", "telecom", "etc"] as const;
export const INDUSTRY_LABELS: Record<(typeof INDUSTRIES)[number], string> = {
  public: "공공",
  medical: "의료",
  finance: "금융",
  insurance: "보험",
  retail: "유통",
  telecom: "통신",
  etc: "기타",
};

/**
 * 쉬운 설명: 음성 대화에서 AI 고객의 말을 만드는 '발화 모델'. 시나리오 편집기에서 시나리오마다 고릅니다.
 *   "" (기본) 이면 서버 환경변수 OPENAI_REALTIME_MODEL(없으면 gpt-realtime-2.1-mini)을 씁니다.
 *   provider(연결 방식)가 셋입니다.
 *   - openai: OpenAI 실시간(Realtime). 대화 기록·감정 판단을 상시 서버(worker)가 통화 옆에 붙어서 합니다.
 *   - gpt-live: OpenAI GPT-Live. 한국어 전용 목소리(노을·산들)가 있습니다.
 *   - gemini: Google Gemini Live.
 *   gpt-live·gemini 는 상시 서버 없이, 브라우저가 확정된 말을 웹 서버(/api/sessions/[id]/voice-turn)로 보내
 *   저장·감정 판단을 합니다. 그래서 상시 서버를 새로 배포하지 않아도 테스트 주소에서 바로 쓸 수 있습니다.
 *   목소리는 모델마다 쓸 수 있는 것이 다르므로 voices 에 함께 적어 둡니다.
 */
export type SpeechProvider = "openai" | "gpt-live" | "gemini";
const OPENAI_REALTIME_VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"];
export const SPEECH_MODELS: { id: string; label: string; provider: SpeechProvider; voices: string[] }[] = [
  { id: "", label: "기본 (서버 설정을 따름, 보통 OpenAI 실시간 2.1 mini)", provider: "openai", voices: OPENAI_REALTIME_VOICES },
  { id: "gpt-realtime-2.1-mini", label: "OpenAI 실시간 2.1 mini (빠르고 저렴)", provider: "openai", voices: OPENAI_REALTIME_VOICES },
  { id: "gpt-realtime-2.1", label: "OpenAI 실시간 2.1 (상위 모델, mini보다 몇 배 비쌈)", provider: "openai", voices: OPENAI_REALTIME_VOICES },
  // 쉬운 설명: GPT-Live 는 분당 요금(말하는 중 $0.05/분)입니다. noeul=노을(여성), sandeul=산들(남성).
  { id: "gpt-live-1.1", label: "OpenAI GPT-Live 1.1 (시험 중, 한국어 목소리 노을·산들)", provider: "gpt-live", voices: ["noeul", "sandeul"] },
  // 쉬운 설명: Gemini Live 는 OpenAI 실시간보다 첫 대답이 2~3배 느리지만 저렴합니다(12/14 시험). 붐빌 때 연결이 거절될 수 있습니다.
  { id: "gemini-4-live", label: "Google Gemini 4 Live (시험 중)", provider: "gemini", voices: ["Kore", "Aoede", "Zephyr"] },
];
/** 시나리오에 저장된 발화 모델이 목록에 있으면 그 모델, 아니면 null(서버 기본값 사용) */
export function speechModelFor(id: string | undefined): string | null {
  return id && SPEECH_MODELS.some((m) => m.id === id) ? id : null;
}
/** 발화 모델의 연결 방식. 목록에 없거나 비어 있으면 openai(기존 방식) */
export function speechProviderFor(id: string | undefined): SpeechProvider {
  return SPEECH_MODELS.find((m) => m.id === (id ?? ""))?.provider ?? "openai";
}
/** 발화 모델에서 쓸 수 있는 목소리 목록 */
export function voicesForModel(id: string | undefined): string[] {
  return (SPEECH_MODELS.find((m) => m.id === (id ?? "")) ?? SPEECH_MODELS[0]).voices;
}

/**
 * 쉬운 설명: 음성 대화에서 AI 고객이 '수강생 말이 끝났다'고 판단하는 방식.
 * OpenAI semantic_vad 를 씁니다. 침묵 길이만 보지 않고 '말이 끝난 문장인지'를 AI가 판단해서,
 * "음…", "그게…"처럼 말끝을 흐리면 더 기다려 줍니다. 최대 대기 시간은 느긋하게 8초, 보통 4초, 빠르게 2초입니다.
 */
export const WAIT_FOR_LEARNER = ["patient", "normal", "quick"] as const;
export type WaitForLearner = (typeof WAIT_FOR_LEARNER)[number];
export const WAIT_FOR_LEARNER_LABELS: Record<WaitForLearner, string> = {
  patient: "느긋하게 기다림 (머뭇거려도 기다려 줌, 추천)",
  normal: "보통",
  quick: "빠르게 반응 (성격 급한 고객)",
};
const WAIT_TO_EAGERNESS: Record<WaitForLearner, "low" | "medium" | "high"> = { patient: "low", normal: "medium", quick: "high" };

/**
 * 쉬운 설명: AI 고객이 언제 대답을 시작할지 (2026-12-24 시험 기능, OpenAI 기본 음성에서만 동작).
 *   - instant(바로 대답): 지금까지처럼 상담원 말이 끝나면 바로 대답합니다. 판단 AI의 감정 판단은 한 턴 늦게 반영됩니다.
 *   - afterJudge(판단 후 대답): 판단 AI가 상담원의 방금 말을 먼저 판단하고, 그 결과를 반영해 대답합니다.
 *     더 정확하지만 대답 전에 1~3초 멈칫합니다. 판단이 3초 넘게 걸리면 기다리지 않고 대답합니다.
 *   GPT-Live·Gemini 는 자동 대답을 끌 수 없어 늘 instant 로 동작합니다. 시험해 보고 남길지 정합니다.
 */
export const REPLY_TIMINGS = ["instant", "afterJudge"] as const;
export type ReplyTiming = (typeof REPLY_TIMINGS)[number];
export const REPLY_TIMING_LABELS: Record<ReplyTiming, string> = {
  instant: "바로 대답 (지금까지 방식)",
  afterJudge: "판단 후 대답 (시험 중 · OpenAI 실시간만, 대답 전 1~3초 멈춤)",
};

/**
 * 쉬운 설명: 고객 말 도중 상담원이 말을 시작했다고 OpenAI가 알아챈 뒤, 상담원 목소리(마이크 소리 크기)가 이 시간(밀리초)보다
 *   더 이어지면 진짜 끼어들기로 보고 고객 목소리를 멈춥니다(브라우저 useVoiceCall). 그 전에 그치면 맞장구로 보고 고객은 계속 말합니다
 *   (2026-12-24 사용자 요청). OpenAI가 알아채는 데 0.3초쯤 걸리므로 실제로는 1.5초쯤 넘게 말해야 멈춥니다
 *   ("아 그러시군요", 길게 늘인 "아 네네~"는 안 멈춤. 12/24 시험에서 0.7초로는 "아 네네~"에 고객이 멈춰서 1.2초로 늘림).
 *   대답할지는 글자를 보고 상시 서버가 정합니다(flow.ts isBackchannel).
 */
export const BACKCHANNEL_MAX_MS = 1200;

/** OpenAI 음성 통화의 turn_detection 설정값 */
export function turnDetectionFor(wait: WaitForLearner | undefined) {
  return {
    type: "semantic_vad" as const,
    eagerness: WAIT_TO_EAGERNESS[wait ?? "patient"],
    // 쉬운 설명: 자동 대답·자동 멈춤을 모두 끄고, 우리가 직접 정합니다 (2026-12-24, 맞장구에 고객 말이 끊기지 않게).
    //   - 대답: 상시 서버(worker)가 상담원 말이 끝나면 '대답하세요' 신호를 보냄(고객 말 도중의 맞장구면 안 보냄, '판단 후 대답'이면 판단 뒤에).
    //   - 멈춤: 브라우저가 상담원 목소리가 BACKCHANNEL_MAX_MS 넘게 이어지거나, 글자가 맞장구가 아닐 때만 고객 목소리를 멈춤.
    create_response: false,
    interrupt_response: false,
  };
}

/**
 * 쉬운 설명: 시나리오 '분야'. 시나리오 목록을 분야 → 고객사 → 부서 순서로 나눠 보여 줄 때 첫 단계입니다(2026-12-28).
 *   cs = 고객 응대(AI가 고객 역할), leadership = 리더십(AI가 구성원 역할, 원온원 코칭 면담).
 *   (2026-12-29) 시나리오 내용(content.domain)에도 같은 값을 저장해서, AI 지시문·종료 규칙·화면 말이 분야에 따라 갈라집니다.
 *   리더십 쪽 코드는 모두 leadership/ 폴더에 있습니다.
 *   고객사·부서는 DB 표(clients, departments)에서 관리합니다.
 */
export const SCENARIO_CATEGORIES = ["cs", "leadership"] as const;
export type ScenarioCategory = (typeof SCENARIO_CATEGORIES)[number];
export const SCENARIO_CATEGORY_LABELS: Record<ScenarioCategory, string> = {
  cs: "CS",
  leadership: "리더십",
};

export const SCENARIO_TYPES = ["inquiry", "complaint", "retention", "procedure"] as const;
/** 쉬운 설명: 리더십 시나리오 유형 (2026-12-29). CS 목록(SCENARIO_TYPES)에는 넣지 않아 CS 화면의 유형 고르기는 그대로입니다. */
export const LEADERSHIP_SCENARIO_TYPES = ["coaching"] as const;
export const ALL_SCENARIO_TYPES = [...SCENARIO_TYPES, ...LEADERSHIP_SCENARIO_TYPES] as const;
export type ScenarioType = (typeof ALL_SCENARIO_TYPES)[number];
export const SCENARIO_TYPE_LABELS: Record<ScenarioType, string> = {
  inquiry: "문의",
  complaint: "컴플레인",
  retention: "해지 방어",
  procedure: "절차 안내",
  coaching: "원온원 코칭",
};
/** 분야에 맞는 유형 목록 (편집기에서 고를 수 있는 것) */
export function scenarioTypesFor(domain: ScenarioCategory | undefined): readonly ScenarioType[] {
  return domain === "leadership" ? LEADERSHIP_SCENARIO_TYPES : SCENARIO_TYPES;
}

export const DIFFICULTIES = ["easy", "medium", "hard"] as const;
export const DIFFICULTY_LABELS: Record<(typeof DIFFICULTIES)[number], string> = {
  easy: "하",
  medium: "중",
  hard: "상",
};

export const RubricItemSchema = z.object({
  id: z.string().min(1),
  competency: z.enum(COMPETENCIES),
  title: z.string().min(1),
  description: z.string().min(1),
  /** 가중치 (합이 100일 필요는 없음, 비율로 환산) */
  weight: z.number().positive().default(1),
});

export const RequiredStepSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const ScenarioContentSchema = z.object({
  title: z.string().min(1),
  industry: z.enum(INDUSTRIES),
  type: z.enum(ALL_SCENARIO_TYPES),
  difficulty: z.enum(DIFFICULTIES),
  /** 분야 (cs: AI가 고객 / leadership: AI가 구성원). 예전 시나리오는 값이 없어서 자동으로 cs */
  domain: z.enum(SCENARIO_CATEGORIES).default("cs"),
  channel: z.enum(["phone", "chat"]).default("phone"),
  /** 대화 제한 시간(초) */
  timeLimitSec: z.number().int().min(60).max(3600).default(600),
  /** 최대 턴 수 (수강생 발화 기준) */
  maxTurns: z.number().int().min(2).max(100).default(30),
  /** 고객 감정을 수강생 화면에 보여줄지 */
  showEmotionToLearner: z.boolean().default(false),

  /** 수강생에게 공개되는 브리핑 */
  briefing: z.object({
    summary: z.string().min(1),
    learnerGoal: z.string().min(1),
    customerProfile: z.string().min(1),
    facts: z.array(z.string()).default([]),
    policies: z.array(z.string()).default([]),
    /** 이 상황에서 연결·이관할 수 있는 곳 (예: '간호사 상담실', '담당 부서 회신 예약'). 수강생에게 보임 */
    handoffTargets: z.array(z.string()).default([]),
  }),

  /** AI 고객 페르소나 (수강생 비공개) */
  persona: z.object({
    name: z.string().min(1),
    ageGroup: z.string().min(1),
    personality: z.string().min(1),
    speechStyle: z.string().min(1),
    /** 0(차분)~4(매우 화남) */
    initialEmotion: z.number().int().min(0).max(4).default(1),
    hiddenMotive: z.string().default(""),
    /** 1(참을성 없음)~5(매우 너그러움) */
    patience: z.number().int().min(1).max(5).default(3),
    openingLine: z.string().min(1),
  }),

  /** 고객이 알고 있는 사실 (수강생 비공개) */
  customerKnowledge: z.array(z.string()).default([]),

  /** 대화 전개 규칙 */
  dynamics: z.object({
    escalateWhen: z.array(z.string()).default([]),
    calmWhen: z.array(z.string()).default([]),
    resolveWhen: z.array(z.string()).default([]),
    hangupWhen: z.array(z.string()).default([]),
  }),

  /** 평가 루브릭 (평가 프롬프트에만 사용) */
  rubric: z.object({
    /** CS 는 1개 이상 필수(아래 superRefine). 리더십은 판도라가 엑셀 평가표로 채점하므로 비워도 됨 */
    items: z.array(RubricItemSchema).default([]),
    requiredSteps: z.array(RequiredStepSchema).default([]),
    /** 고객이 묻지 않아도 상담원이 반드시 안내해야 할 내용 (빠뜨리거나 틀리면 감점). 고객은 모름 */
    mustInform: z.array(z.string()).default([]),
    /** 연결·이관이 필요한 경우와 바른 이관 방법 (평가 기준, 비어 있으면 '필요 시 판단') */
    handoffExpected: z.string().default(""),
  }),

  /** 모범 응대 예시 (평가 프롬프트에만 사용) */
  modelAnswers: z
    .array(z.object({ stage: z.string(), example: z.string() }))
    .default([]),

  voice: z
    .object({
      voice: z.string().default("marin"),
      toneInstruction: z.string().default(""),
      /** 수강생이 말을 멈췄을 때 AI 고객이 얼마나 기다렸다가 대답할지 (음성 모드) */
      waitForLearner: z.enum(WAIT_FOR_LEARNER).default("patient"),
      /** 발화 모델 (SPEECH_MODELS 의 id). 비어 있으면 서버 기본값 */
      model: z.string().default(""),
      /** AI 고객이 언제 대답을 시작할지 (REPLY_TIMINGS, 시험 기능) */
      replyTiming: z.enum(REPLY_TIMINGS).default("instant"),
    })
    .default({ voice: "marin", toneInstruction: "", waitForLearner: "patient", model: "", replyTiming: "instant" }),
})
  // 쉬운 설명: CS 는 예전처럼 평가 루브릭 항목이 1개 이상 있어야 저장됩니다(리더십은 예외).
  .superRefine((c, ctx) => {
    if (c.domain === "cs" && c.rubric.items.length < 1) {
      ctx.addIssue({ code: z.ZodIssueCode.too_small, minimum: 1, type: "array", inclusive: true, path: ["rubric", "items"], message: "평가 항목을 1개 이상 넣어 주세요." });
    }
    if (c.domain === "cs" && c.type === "coaching") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["type"], message: "원온원 코칭 유형은 리더십 분야에서만 쓸 수 있어요." });
    }
  });

export type ScenarioContent = z.infer<typeof ScenarioContentSchema>;
export type RubricItem = z.infer<typeof RubricItemSchema>;

/** 수강생에게 내려도 되는 정보만 추출 */
export function toLearnerView(c: ScenarioContent) {
  return {
    title: c.title,
    industry: c.industry,
    type: c.type,
    difficulty: c.difficulty,
    channel: c.channel,
    domain: c.domain,
    timeLimitSec: c.timeLimitSec,
    maxTurns: c.maxTurns,
    showEmotionToLearner: c.showEmotionToLearner,
    briefing: c.briefing,
    persona: { name: c.persona.name, ageGroup: c.persona.ageGroup },
  };
}
export type LearnerScenarioView = ReturnType<typeof toLearnerView>;
