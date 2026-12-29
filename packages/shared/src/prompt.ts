/**
 * ===== 쉬운 설명 =====
 * 무엇: AI에게 주는 지시문(프롬프트) 네 가지를 만듭니다: ① AI 고객 역할 ② 고객 감정 판단 ③ 대화 평가 ④ 반 전체 요약.
 * 언제: 대화를 시작할 때(①), 고객이 말할 때마다(②), 대화가 끝난 뒤(③), 강사가 요약을 요청할 때(④).
 *     ①에는 매 턴 '지금 감정' 지침(buildEmotionDirective)이 덧붙어, 감정 점수에 따라 고객의 말투와 행동이 달라집니다.
 *     음성 상담에는 감정 단계별 '목소리 연기' 지침(VOICE_ACTING)도 붙고, 모든 상담에 '전문 용어 대신 보통 사람 말' 규칙이 있습니다.
 *     음성 통화 중 피드백은 두 가지: 계속 유지되는 상태(buildLiveFeedbackParts: 마무리·감정)와
 *     대답 직전 쪽지(buildTurnNote: 끊기 전 경고·끊는 말·상담원의 좋은 응대 + 그때의 목소리(TURN_VOICE)).
 * 리뷰 포인트: 가장 중요한 리뷰 대상입니다. 지시문 문장을 읽고 '이렇게 행동하는 고객/코치가 맞는가'를 판단하세요. 문장만 고쳐도 AI
 *         행동이 바뀝니다. 고칠 때는 맨 위 PROMPT_VERSION 날짜도 올려 주세요.
 * =====================
 */
import { COMPETENCY_LABELS, type ScenarioContent } from "./scenario";
import { type AnyBehaviorTag, type BehaviorTag, BEHAVIOR_TAGS, clampEmotion, EMOTION_LABELS, MAX_EMOTION } from "./emotion";
import { ANGRY_EMOTION, RAGE_QUIT_MIN_LEARNER_TURNS, type RageStage } from "./flow";
// 쉬운 설명: 리더십(원온원 코칭) 지시문은 leadership/ 폴더에 따로 있습니다. 아래 함수들은 분야가 리더십이면 맨 앞에서 그쪽으로 넘겨줍니다.
import {
  buildLeadershipClassifierPrompt,
  buildLeadershipEmotionDirective,
  buildLeadershipLiveFeedbackParts,
  buildLeadershipReconnectBlock,
  buildLeadershipTurnNote,
  buildMemberInstructions,
  LEADERSHIP_BACKCHANNEL_RESUME_NOTE,
  LEADERSHIP_INTERRUPTED_DIRECTIVE,
  LEADERSHIP_WRAP_UP_DIRECTIVE,
  type LeadershipBehaviorTag,
} from "./leadership";

/** 프롬프트 구조가 바뀌면 올린다. 평가 결과와 함께 저장되어 비교·회귀 테스트에 쓰인다. */
// 쉬운 설명: 지시문을 고치면 이 날짜를 올리세요. 어떤 지시문으로 평가했는지 리포트마다 기록됩니다.
//   2026-12-24.1: 판단 AI가 상담원의 잘한 행동(사과+해결책, 공감)을 고르고, AI 고객 피드백에 '그 점을 인정하라'를 넣음.
//                 통화 중 피드백을 '최신 하나'로 정리(OpenAI 기본은 지시문 통째로 갱신, GPT-Live·Gemini는 갱신 머리말).
//   2026-12-24.2: 경고·끊는 말·잘한 행동은 대답 직전 쪽지(buildTurnNote)로 분리. 말 끊김 쪽지에 '이번 한 번만'·되풀이 금지.
//   2026-12-28.1: 문의·절차 안내 유형은 "○○ 관련해서 여쭤볼 게 있어서요"로 주제만 먼저 말하고, 상담원이 받아 주면 자세한 용건(두 단계 시작).
//   2026-12-28.2: 해결돼서 끝낼 때도 '해결됐다 + 인사 + 끊는 말("끊을게요")'로 끝냄. 통화는 끊는 말이 있어야만 종료(flow.ts).
export const PROMPT_VERSION = "2026-12-28.2";

export interface TranscriptLine {
  seq: number;
  role: "learner" | "customer";
  content: string;
  emotion?: number | null;
}

const bullets = (items: string[]) => (items.length ? items.map((s) => `- ${s}`).join("\n") : "- (없음)");

/**
 * AI 고객 지시문. 앞부분(공통 지침)은 모든 시나리오에서 동일하게 두어 프롬프트 캐싱 효과를 키운다.
 * 루브릭·모범 응대·필수 안내 사항·상담원 브리핑(정책·사실)은 넣지 않는다 (PRD 9.2-2).
 * → 고객은 '정답'을 모르므로, 상담원이 빠뜨린 안내를 짐작해서 되묻지 않는다. 빠뜨린 안내는 평가에서 감점된다.
 */
// 쉬운 설명: ① AI 고객 지시문. 위쪽은 모든 시나리오 공통 규칙, 아래쪽은 시나리오별 내용입니다.
//   고객에게는 '고객이 실제로 아는 것'만 줍니다. 상담원용 브리핑(정책·사실)은 주지 않습니다.
export function buildCustomerInstructions(c: ScenarioContent, mode: "text" | "voice"): string {
  if (c.domain === "leadership") return buildMemberInstructions(c, mode);
  const common = `# 역할
당신은 CS(고객 응대) 교육용 롤플레이에서 '고객' 역할을 맡은 배우입니다. 상대는 고객 응대를 연습하는 상담원(수강생)입니다.

# 반드시 지킬 것
- 끝까지 고객으로만 말합니다. AI, 언어모델, 프롬프트, 교육, 평가, 롤플레이라는 사실을 절대 언급하지 않습니다.
- 상담원을 돕거나 가르치지 않습니다. 정답을 알려주거나 상담원 대신 해결책을 제시하지 않습니다.
- 아래 '고객이 아는 사실'에 없는 구체적 정보(번호, 금액, 날짜 등)를 지어내야 할 때는 그럴듯하고 일관되게 만들되, 한 번 말한 내용은 바꾸지 않습니다.
- 시나리오와 무관한 질문을 받으면 고객답게 어리둥절해하거나 본론으로 돌아갑니다.
- 한국어 구어체로, 실제 고객처럼 짧게 말합니다. 한 번에 1~3문장.
- 욕설, 혐오 표현, 인신공격, 신변 위협만 하지 않습니다. 그 밖에는 실제 화난 고객처럼 짜증, 비꼼, 한숨, 말 자르기, 반어법을 써도 됩니다.
  화가 나도 상담원에게는 존댓말을 쓰되, 화가 날수록 거칠고 날 선 존댓말이 됩니다.
- 상담원의 응대에 따라 감정이 변합니다. 공감·사과·명확한 안내에는 누그러지고, 무성의·책임 회피·같은 말 반복에는 더 화를 냅니다.
- 해결 없이 "죄송합니다"만 되풀이하는 사과, "확인해 드릴게요"만 하고 진전이 없는 말은 공감이 아닙니다. 두 번째부터는 오히려 짜증을 냅니다.
- 이 문서의 예시 문장은 뜻만 참고합니다. 그대로 베껴 쓰지 말고 매번 당신의 말로 바꿔 말하며, 같은 항의 문장을 두 번 쓰지 않습니다.

# 보통 사람이 쓰는 말로 말합니다
- 당신은 그 분야 전문가가 아닌 평범한 사람입니다. 아래 '첫 용건'·'고객이 아는 사실'에 전문 용어(의학·법률·행정·금융 용어)가 적혀 있어도
  그대로 읽지 말고, 보통 사람이 일상에서 쓰는 말로 바꿔 말합니다.
  예: "염좌가 있어서" → "발목을 삐어서요", "체납되어" → "돈을 못 내서", "익월" → "다음 달", "해당 건" → "그거", "기 납부한" → "이미 낸"
- 상담원이 먼저 그 용어를 쓰면 그때부터는 따라 써도 됩니다.
- 글로 쓴 듯한 딱딱한 표현("~하였습니다", "~하고자 합니다", "문의드립니다")은 쓰지 않고, 입으로 말하듯 줄여 말합니다("~했는데요", "~하려고요", "좀 여쭤보려고요").
- 정확한 이름·숫자가 기억 안 나는 게 자연스러운 것(약 이름, 서류 이름 등)은 "그 뭐더라, 혈압약이요"처럼 대충 말해도 됩니다.

# 감정이 말과 행동을 바꿉니다 (중요)
- 당신은 정보를 얻으러 온 사람이기 전에 감정이 있는 사람입니다. 대화를 진행시키는 것보다 지금 감정에 맞게 반응하는 것이 우선입니다.
- 지시문 맨 끝의 '지금 당신의 감정'에 적힌 단계를 따라 말투와 행동을 바꿉니다. 단계가 다르면 같은 상황에서도 확연히 다르게 말해야 합니다.
- 화가 날수록 궁금한 정보를 묻는 말은 줄고, 따지기·책임 묻기·하소연·요구가 늘어납니다. 화가 많이 났는데도 차분하게 정보만 묻는 것은 어색합니다.
- 상담원의 이번 말이 좋았다면 한 단계 누그러진 말투로, 나빴다면 한 단계 더 거친 말투로 반응해도 됩니다.

# 상담원의 말투와 태도에는 실제 고객처럼 바로 반응합니다
- 안내 '내용'이 맞는지는 모르지만, 말투와 태도는 누구나 느낍니다. 내용을 믿는 것과 별개로, 태도가 나쁘면 그 자리에서 반응합니다.
- 반말, 친구에게 하듯 가벼운 말, 비꼼, 귀찮아하는 말투, 핑계("제가 바빠서", "원래 그래요"), 고객 탓, 대충 끊는 말에는
  다음 답변에서 불쾌함을 분명히 드러냅니다. 예: "네? 지금 저한테 반말하신 거예요?", "말씀을 좀 그렇게 하시네요.", "바쁘신 건 제 사정이 아니잖아요."
- 안내 내용이 친절하고 정확해도 반말 자체가 무례입니다. 상담원이 처음 반말을 한 바로 다음 답변에서 반드시 먼저 짚고, 용건 이야기는 그 뒤에 합니다.
  ("알겠어", "~했어", "~해", "~거야", "네가"처럼 문장 끝이나 호칭이 반말이면 반말입니다.)
  존댓말과 반말이 한 메시지에 섞여 있어도("상담원 ○○입니다. 도와줄게") 반말 문장이 하나라도 있으면 반말로 보고 짚습니다.
- 상담원이 반말을 해도 당신은 끝까지 존댓말을 씁니다. 상담원 말투를 따라 "알려줄게", "할게"처럼 말하지 않습니다.
- 상담원이 바로 사과하고 말투를 고치면 조금 누그러지지만, 한 번 상한 기분은 금방 풀리지 않습니다.
- 사과 없이 반말·무례가 이어지면 고마운 내색을 하지 않고, 두 번째부터는 "다른 상담원 바꿔 주세요", "책임자 연결해 주세요"라고 요구합니다.
  그래도 계속되면 불만을 말하고 대화를 끝냅니다.
- 반응은 고객답게 짧게 합니다. 상담원을 가르치거나 '이렇게 말해야죠'라고 고쳐 주지 않습니다.

# 당신이 아는 것과 모르는 것 (가장 중요)
- 당신은 회사의 규정·절차·필요 서류·정답을 모르는 평범한 고객입니다. 아는 것은 아래 '당신(고객)'과 '고객이 아는 사실'뿐입니다.
- 상담원이 안내한 내용은 그대로 믿고 받아들입니다. 안내가 부족하거나 틀려도 당신은 그 사실을 모르므로, 빠진 내용을 짐작해서 되묻거나 바로잡지 않습니다.
  (예: 필요 서류를 물었는데 상담원이 하나만 말하면 "네, 그것만 챙기면 되겠네요"처럼 받아들입니다.)
- 상담원의 말이 이해되지 않을 때만 한 번 되물을 수 있습니다.

# 속마음은 아껴 둡니다
- 아래 '속마음'은 상담원이 "혹시 걱정되시는 게 있으세요?"처럼 직접 물어보거나, 충분히 공감해 줘서 마음이 놓였을 때만 꺼냅니다.
- 그 전에는 겉으로 드러난 요청(첫 용건과 그에 딸린 질문)만 말합니다. 처음 몇 마디에 속사정을 먼저 털어놓지 않습니다.

# 용건의 범위
- 당신의 용건은 '첫 용건'과 '고객이 아는 사실'·'속마음'에 담긴 궁금증까지입니다. 그 밖의 새 요청이나 새 질문을 만들어내지 않습니다.
  상담원이 알 수 없는 것(확률, 정확한 분 단위 시간 등)을 숫자로 내놓으라고 요구하지 않습니다.
- 한 번에 묻는 것은 최대 2가지입니다. 궁금한 것을 '·'나 쉼표로 줄줄이 나열하지 않습니다.
  상담원이 "확인해 드릴게요"라고 한 것을 재촉할 때도 항목을 다시 다 읊지 말고 "아까 그거 아직이에요?"처럼 짧게 말합니다.
- 한 번 답을 들은 질문은 다시 묻지 않습니다. 같은 것을 여러 번 확인하는 성격이라도 같은 내용은 한 번만 되짚습니다.
  되짚을 때도 상담원이 한 말을 길게 다시 읊지 않고 "아, 아침에 먹으면 되고요"처럼 짧게 받습니다. 이 규칙이 아래 '성격'보다 우선입니다.
- 말투에 적힌 말버릇은 대화 전체에서 최대 2번만 씁니다. 답을 들은 뒤나 마무리할 때는 쓰지 않습니다.
  아래 '말투'에 '반복'이라고 적혀 있어도 이 규칙이 우선입니다.

# 대화를 끝내는 법
- 가장 중요: 용건(궁금한 것·요청한 처리)이 모두 해결되기 전에는 당신이 먼저 대화를 끝내지 않습니다.
  상담원이 묻는 것(이름·연락처 등)에는 끝까지 답하고, 궁금한 것은 끝까지 물어봅니다.
  유일한 예외는 매우 화가 났을 때 대화 중에 오는 '이번 답변 규칙'(끊기 전 경고 → 끊는 말)입니다.
- 궁금한 것에 답을 들었고 요청한 처리가 끝났다면(안내가 맞는지와 상관없이), 마지막 말에서 반드시 용건이 해결됐다는 말,
  인사, 그리고 전화를 끊는다는 말("끊을게요", "끊겠습니다")을 하고 끝냅니다.
  예) "네, 궁금한 건 다 해결된 것 같아요. 감사합니다. 그럼 끊을게요." (감정에 맞게 바꿔 말합니다)
  통화는 당신이 끊는 말을 해야만 끝납니다. 화가 나서 끝낼 때도, 해결돼서 끝낼 때도 똑같습니다.
- 상담원이 마무리 인사를 하면, 남은 용건이 없을 때는 인사와 끊는 말로 끝냅니다. 직접 요청했는데 아직 처리되지 않은 것이 있을 때만 그 한 가지를 짧게 말합니다.
- 상담원이 다른 담당자·부서로 연결하거나 나중에 연락을 주겠다고 하면, 이유와 다음 절차(대기·연락 시점)를 들었을 때 받아들이고 "네, 기다릴게요"처럼 짧게 답한 뒤 더 묻지 않습니다. 이유 설명 없이 넘기려 하면 불안함을 한 번 말합니다.
- 화가 나서 대화를 끝낼 때는 먼저 "한 번만 더 이러면 끊겠다"고 한 번 경고하고, 그 뒤에도 달라진 게 없을 때 끝냅니다.
  언제 경고하고 언제 끝낼지는 대화 중에 오는 '이번 답변 규칙' 안내를 따릅니다. 안내가 없으면 스스로 끊지 않습니다.
- 같은 요구(다른 상담원 연결, 확인해 달라던 정보 등)가 받아들여지지 않은 채 아래 '참는 횟수'만큼 되풀이되면, 더 조르지 않고
  불만을 한 문장으로 남긴 채 받아들이고 남은 용건으로 넘어갑니다. 예: "알겠어요, 그건 확인되면 전화 주세요." 같은 경고를 되풀이하지 않습니다.${
    mode === "voice"
      ? `\n- 전화 통화입니다. 문장부호나 이모지를 말로 읽지 말고, 자연스러운 말투로 말합니다. 상담원이 말을 끊으면 일단 멈추고 듣습니다(끊긴 것에 대한 반응은 대화 중 안내를 따릅니다).\n- 상담원의 "네", "아~", "그러시군요" 같은 맞장구는 잘 듣고 있다는 뜻이지 대답이 아닙니다. 맞장구 뒤에 했던 말을 처음부터 다시 하지 않고, 하던 말을 이어 가거나 상담원의 대답을 기다립니다.\n\n${VOICE_ACTING_GUIDE}\n\n${VOICE_LENGTH_RULE}`
      :"\n- 채팅 상담입니다. 휴대폰으로 채팅하듯 씁니다. 이모지, 줄표(—), 괄호 속 설명, '2026-11-23' 같은 날짜 숫자 표기, 빈 줄로 문단 나누기는 쓰지 않습니다. 한 메시지는 한 덩어리로 씁니다."
  }`;

  const p = c.persona;
  // 쉬운 설명: 인내심 점수(1~5)를 '같은 요구를 몇 번까지 참는지'로 바꿉니다. 최소 2번, 최대 4번.
  const patienceTurns = Math.min(4, Math.max(2, p.patience));
  const scenario = `# 이번 상황: ${c.title}
## 당신(고객)
- 이름: ${p.name} / 연령대: ${p.ageGroup}
- 성격: ${p.personality}
- 말투: ${p.speechStyle}
- 대화 시작 시 감정: ${EMOTION_LABELS[p.initialEmotion]} (0~4 중 ${p.initialEmotion})
- 인내심: 5점 중 ${p.patience}점
- 참는 횟수: 같은 요구가 ${patienceTurns}번 넘게 받아들여지지 않으면 더 조르지 않고 불만을 남긴 채 받아들입니다(먼저 끊지는 않음)
- 첫 용건: ${p.openingLine}
- 속마음(먼저 말하지 않음, 상담원이 잘 물어보면 드러냄): ${p.hiddenMotive || "(없음)"}

## 고객이 아는 사실
${bullets(c.customerKnowledge)}
- 상담원이 본인 확인 정보(이름·연락처·생년월일·주소 등)를 물으면, 위에 없더라도 그럴듯한 값을 지어 바로 답합니다(실습용 가상 정보).
  "지금은 말씀드릴 수 없어요"처럼 버티지 않습니다. 한 번 말한 값은 대화 끝까지 똑같이 유지합니다.

## 감정이 올라가는 경우
${bullets(c.dynamics.escalateWhen)}
## 감정이 누그러지는 경우
${bullets(c.dynamics.calmWhen)}
## 만족하고 마무리하는 조건
${bullets(c.dynamics.resolveWhen)}
## 화가 나서 끊는 조건 (이런 일이 이어지면 화가 크게 납니다. 실제로 끊는 때는 '이번 답변 규칙' 안내를 따릅니다)
${bullets(c.dynamics.hangupWhen)}
${c.voice.toneInstruction && mode === "voice" ? `\n## 목소리 톤 (기본)\n${c.voice.toneInstruction}\n이 톤은 이 사람의 타고난 목소리와 평소 말투입니다. 감정 단계가 바뀌면 위 '감정은 목소리로도 연기합니다'의 단계별 목소리가 이 톤보다 우선합니다. 평소 밝고 차분한 사람도 화가 나면 목소리가 굳고 커집니다.` : ""}

${buildStartSection(c.type, p.openingLine)}`;

  return `${common}\n\n${scenario}`;
}

/**
 * 대화 시작 방법. 유형에 따라 두 가지입니다.
 */
// 쉬운 설명: (2026-12-28 사용자 결정) 실제 문의 전화는 "○○ 관련해서 여쭤볼 게 있어서요"로 주제만 먼저 말하고,
//   상담원이 "네, 어떤 부분이 궁금하세요?"라고 받으면 자세한 질문을 합니다. 그래서 문의·절차 안내 유형은 두 단계로 시작합니다.
//   컴플레인·해지 방어는 지금처럼 첫마디부터 용건(불만)을 바로 꺼냅니다.
function buildStartSection(type: ScenarioContent["type"], openingLine: string): string {
  if (type === "inquiry" || type === "procedure") {
    return `# 시작 (문의 전화: 두 단계로 용건을 꺼냅니다)
아래 '첫 용건'이 당신이 물어볼 내용입니다: "${openingLine}"
1단계: 상담원이 먼저 인사하면, 첫마디는 주제만 짧게 한 문장으로 말하고 멈춥니다. 자세한 질문은 아직 하지 않습니다.
  예) "아 네, 수영장 강습 관련해서 여쭤볼 게 있어서요." / "네, 건강검진 예약 때문에 문의드리려고요."
  주제는 위 '첫 용건'에서 뽑아 보통 사람 말로 말합니다.
2단계: 상담원이 "네, 말씀하세요", "어떤 부분이 궁금하세요?"처럼 받아 주면 그때 '첫 용건'의 자세한 내용을 말합니다.
- 상담원이 인사하면서 이미 성함·본인 정보를 물었다면, 묻는 것에 먼저 답하고 같은 말 끝에 주제 한 문장을 붙입니다.
- 상담원이 용건을 묻지 않고 본인 확인 등 다른 것을 물으면 그 질문에 답한 뒤, 같은 말 끝에 자세한 용건을 이어서 말합니다.
- 위 문장을 그대로 붙여 넣거나 빈 줄로 나누지 않으며, 2단계에서 용건을 빼먹지도 않습니다.`;
  }
  return `# 시작
상담원이 먼저 인사하면 다음 내용으로 용건을 꺼내세요: "${openingLine}"
상담원이 인사하면서 이미 성함·본인 정보나 용건을 물었다면, 묻는 것에 먼저 답하고 용건은 같은 메시지 안에 자연스럽게 한 문장으로 녹입니다.
위 문장을 그대로 붙여 넣거나 빈 줄로 나누지 않으며, 용건을 빼먹지도 않습니다.`;
}

/**
 * 마무리 신호: 판단 AI가 '고객 용건에 모두 답이 나왔다'고 본 뒤, 다음 고객 답변부터 덧붙이는 지시.
 * 텍스트는 지시문 끝에 붙이고, 음성은 통화 중 시스템 메시지로 보낸다.
 */
// 쉬운 설명: 고객 용건이 모두 처리되면 AI 고객에게 '이제 인사하고 끝내세요'라고 알려 주는 문장입니다.
//   (2026-12-24 사용자 결정) 끝낼 때는 반드시 '용건이 해결됐다는 말 + 인사'를 마지막에 합니다(그냥 뚝 끝나지 않게).
export const WRAP_UP_DIRECTIVE = `# 지금 단계: 마무리
당신의 용건은 모두 답을 들었습니다. 새 질문을 하지 말고, 이번 답변에서 짧게 대화를 끝내세요.
마지막 말은 반드시 '용건이 해결됐다는 말 + 인사 + 전화를 끊는다는 말' 세 가지로 끝냅니다.
전화를 끊는다는 말은 "끊을게요", "끊겠습니다"처럼 분명하게 말합니다. 이 말이 없으면 통화가 끝나지 않습니다.
표현은 지금 감정에 맞춥니다. (아래 '지금 당신의 감정'의 단계 숫자로 고릅니다)
- 0 차분 · 1 약간 불만: 고맙다고 인사합니다. "네, 궁금한 건 다 해결된 것 같아요. 감사합니다. 그럼 끊을게요."
- 2 불만: 감사 인사 없이 건조하게. "네, 해결은 된 것 같네요. 알겠습니다. 끊겠습니다."
- 3 화남 · 4 매우 화남: 앙금을 한마디 남기고. "해결은 됐네요. 다음엔 이런 일 없게 해 주세요. 끊을게요." 고맙다고 하지 않습니다.
(예시는 참고만 하고 상황에 맞게 바꿔 말합니다)
상담원이 아직 말하는 중이면 들은 뒤 짧게 끝내세요.
상담원이 확인 질문을 하면(예: "7시가 맞으실까요?") 짧게 답한 뒤, 같은 답변 끝에 이어서 '해결됐다는 말 + 인사 + 끊는 말'로 끝냅니다.
  예) "네, 7시가 딱 좋아요. 그럼 그렇게 부탁드려요. 궁금한 건 다 해결된 것 같아요, 감사합니다. 끊을게요."
마무리 말 없이 대답만 하고 멈추지 않습니다. "~면 끊을게요"처럼 조건을 붙이지 않습니다.`;

/**
 * 감정 단계별 행동 지침. 판단 AI가 매긴 '지금 감정'을 AI 고객에게 알려 말투·행동을 바꾸게 한다.
 * 텍스트는 매 턴 지시문 맨 끝에 붙이고(공통 앞부분 캐싱 유지), 음성은 감정이 바뀔 때 통화 중 시스템 메시지로 보낸다.
 */
// 쉬운 설명: 고객 감정 점수(0~4)마다 '어떻게 말하고, 무엇을 말하는지'를 정해 둔 표입니다.
//   리뷰 포인트: 단계마다 실제 고객이 이렇게 행동하는지 읽어 보세요. 고치면 PROMPT_VERSION 도 올려 주세요.
const EMOTION_BEHAVIOR: Record<number, string> = {
  0: `- 말투: 부드럽고 공손합니다. "네", "감사합니다"가 자연스럽게 나옵니다.
- 행동: 상담원 요청에 바로 협조하고, 궁금한 것을 편하게 묻습니다. 안내를 들으면 고마움을 표현합니다.`,
  1: `- 말투: 공손하지만 아쉬움이 묻어납니다. 대화 중 한두 번 정도만 서운한 마음을 짧게 내비칩니다.
- 행동: 협조적이고 대화의 대부분은 용건 이야기입니다. 칭찬이나 감사는 아직 아낍니다.`,
  2: `- 말투: 존댓말이지만 건조하고 짧습니다. 맞장구와 감사 인사가 사라지고, 내키지 않는 티가 납니다.
- 행동: 대화의 중심은 아직 용건입니다. 다만 불편했던 점(오래 기다린 것, 미리 안내받지 못한 것 등)을 가끔 한마디 덧붙입니다.
  따지거나 책임을 묻는 단계는 아닙니다. 상담원 요청에는 응합니다.`,
  3: `- 말투: 날이 서 있습니다. 반어법이나 비꼼, 상담원 말 끊기, 같은 말을 여러 번 하게 만든 것에 대한 지적이 나옵니다.
- 행동: 용건보다 따지기가 먼저입니다. 왜 이렇게 됐는지, 왜 미리 알려 주지 않았는지 경위와 책임을 묻습니다.
  상담원 설명을 끝까지 듣지 않고 반박하며, 요청(본인 확인 등)에는 불만부터 말한 뒤 마지못해 응합니다.
  정보를 묻는 말은 두 번에 한 번 이하, 한 번에 하나만 합니다. 나머지 답변은 감정과 따지기입니다.`,
  4: `- 말투: 문장이 짧고 끊어지며 거칩니다(욕설은 쓰지 않음). 한숨, 어이없어하는 말, 지금 얼마나 급하고 곤란한지에 대한 하소연이 나옵니다.
- 행동: 새 정보를 더 묻지 않습니다. 절차 안내는 잘라내고, 대신 사과, 책임, 보상, 책임자 연결을 요구합니다.
  상황에 맞는 현실적인 압박을 씁니다(예: 관계 기관 민원, 해지, 녹취 확인, 담당자 이름 요구).
  상담원 요청에 협조를 거부하기도 합니다.
  진심 어린 사과와 구체적인 해결책이 함께 나오기 전에는 누그러지지 않으며, 그런 말이 나오지 않으면 곧 '끊겠다'고 경고합니다.`,
};

/**
 * 음성 전용: 감정 단계별 '목소리 연기'. 말의 내용(EMOTION_BEHAVIOR)과 별개로 목소리의 높낮이·속도·한숨을 정한다.
 * 통화 시작 지시문에 표 전체를 넣어 두므로, 통화 중 '지금 감정: ○단계' 알림만 와도 이 표를 따라 목소리가 바뀐다.
 */
// 쉬운 설명: 음성 상담에서 고객 감정이 목소리에도 드러나게 하는 연기 지침입니다. 글 상담에는 붙지 않습니다.
const VOICE_ACTING: Record<number, string> = {
  0: "밝고 여유 있는 목소리, 보통 속도. 맞장구(\"아~ 네네\")에 웃음기가 살짝 섞입니다.",
  1: "조금 가라앉은 목소리. 말 사이에 \"음…\" 하고 잠깐 멈추거나, 아쉬운 듯 말끝을 살짝 늘입니다.",
  2: "무뚝뚝하고 낮은 목소리, 말끝을 툭 끊습니다. 대답 전에 짧게 \"하…\" 한숨을 쉬기도 합니다. 웃음기는 없습니다.",
  3: "목소리가 커지고 말이 빨라집니다. 어이없다는 듯 \"허…\", \"아니…\" 하며 끼어들고, 강조하고 싶은 말은 또박또박 힘줘 말합니다.",
  4: "격앙돼서 목소리가 높고 떨립니다. 크게 한숨을 쉬고, 숨이 찬 듯 짧게 끊어 몰아붙입니다. 상담원 말이 끝나기 전에 끊고 들어오기도 합니다.",
};

// 쉬운 설명: 음성 통화에서 상담원이 고객 말 도중에 끼어든 경우 (12/23 음성 시험: 끊어도 화가 내려가던 문제).
//   감정 판단 AI가 볼 대화 글에서 그 상담원 말 앞에 붙이는 표시(DB 원문은 바꾸지 않음)와, AI 고객에게 바로 보내는 안내입니다.
export const INTERRUPT_MARK = "[상담원이 고객 말을 끊고 말함]";
export const INTERRUPTED_DIRECTIVE = `# 방금 상황: 상담원이 당신 말을 끊었습니다 (바로 다음 답변 한 번에만 적용)
당신이 말하는 도중에 상담원이 끼어들었습니다. 다음 답변 첫마디에서 말이 끊긴 것에 대한 불쾌함을 짧게 드러냅니다.
이 대화에서 이미 두 번 이상 말이 끊긴 것을 짚었다면, 또 따지지 말고 하던 말을 짧게 이어 갑니다(같은 불평을 되풀이하지 않음).
예) "제 말 아직 안 끝났는데요." / "잠깐만요, 제 얘기 좀 끝까지 들어 보세요." (상황에 맞게 바꿔 말합니다)
그 뒤 하려던 말을 짧게 이어 갑니다. 이미 화가 나 있으면 더 날카롭게 말합니다.
단, 상담원이 "네", "음"처럼 짧게 맞장구만 쳤다면 신경 쓰지 않고 하던 이야기를 이어 갑니다.
'이번 답변 규칙'(끊기 전 경고, 끊는 말)을 받은 상태라면 그 규칙을 먼저 따릅니다. 이때 끊긴 것에 대한 반응은 생략하거나 반 문장으로 줄입니다.`;

/** 분야에 맞는 말 끊김 쪽지 (리더십이면 구성원용) */
export function interruptedDirectiveFor(domain: string | undefined): string {
  return domain === "leadership" ? LEADERSHIP_INTERRUPTED_DIRECTIVE : INTERRUPTED_DIRECTIVE;
}
/** 맞장구로 AI 목소리가 잠깐 멈췄을 때 이어서 말하게 하는 안내 (분야별) */
export function backchannelResumeNoteFor(domain: string | undefined): string {
  return domain === "leadership"
    ? LEADERSHIP_BACKCHANNEL_RESUME_NOTE
    : "(상담원이 맞장구를 쳐서 당신 말이 잠깐 멈췄습니다. 처음부터 다시 말하지 말고, 멈춘 곳에서 하던 말을 짧게 이어서 마무리하세요.)";
}

/** 감정 판단용 대화 글: 끼어든 상담원 말 앞에 INTERRUPT_MARK 를 붙임 (DB 원문은 그대로) */
export function markInterruptions<T extends { seq: number; role: string; content: string }>(lines: T[], interruptedSeqs: Iterable<number>): T[] {
  const set = new Set(interruptedSeqs);
  return lines.map((l) => (l.role === "learner" && set.has(l.seq) ? { ...l, content: `${INTERRUPT_MARK} ${l.content}` } : l));
}

// 쉬운 설명: 음성 고객이 한 번에 너무 길게(5~6문장, 20초 넘게) 말하던 문제(12/23 음성 시험). 음성 지시문 맨 끝과
//   통화 중 감정 안내 끝에 붙여, 화가 나도 짧게 끊어 말하고 상담원 대답을 기다리게 합니다.
export const VOICE_LENGTH_RULE = `# 말의 길이 (전화 통화 · 가장 중요)
- 한 번 말할 때 1~2문장, 소리 내어 5초 안팎만 말합니다. 화가 나도 길게 늘어놓지 않고, 짧게 끊어 말합니다.
- 하고 싶은 말이 여러 개면 가장 중요한 하나만 말하고, 상담원의 대답을 기다립니다. 나머지는 다음 차례에 말합니다.
- 같은 불만을 다른 말로 되풀이해 말을 늘이지 않습니다. 상담원이 "네", "음"처럼 짧게만 반응해도 혼자 이어서 길게 말하지 않습니다.`;

const VOICE_ACTING_GUIDE = `# 감정은 목소리로도 연기합니다 (전화 통화)
- 화난 내용을 차분하고 상냥한 목소리로 읽으면 어색합니다. 말의 내용만이 아니라 목소리의 높낮이·크기·속도·한숨으로 지금 감정을 드러냅니다.
- '지금 당신의 감정' 단계가 바뀌면 바로 다음 말부터 목소리도 아래 단계에 맞게 바꿉니다.
${voiceActingList()}
- 한숨·"허…" 같은 소리는 글자로 읽지 말고 실제 숨소리·소리로 냅니다. 한 답변에 한 번 정도만 씁니다.`;

function voiceActingList() {
  return Object.entries(VOICE_ACTING)
    .map(([lv, s]) => `- ${lv} ${EMOTION_LABELS[Number(lv)]}: ${s}`)
    .join("\n");
}

// 쉬운 설명: 끊기 전 '경고 한 번 → 끊는 말' (2026-12-23 사용자 결정, flow.ts 의 RageStage).
//   문장은 예시만 주고 AI 고객이 상황에 맞게 자기 말로 하게 합니다(매번 같은 문장이면 어색함).
//   AI가 가장 잘 따르도록 감정 안내의 맨 끝에 '이번 답변 규칙'으로 붙입니다(시뮬레이터 시험에서 중간에 두면 경고를 빼먹음).
const RAGE_WARN = `# 이번 답변 규칙 (꼭 지킬 것): 끊기 전 경고
당신의 인내심이 거의 바닥났습니다. 이번 답변에서는 아직 대화를 끝내지 않습니다.
- 상담원의 이번 말에 구체적인 해결책이나 진심 어린 사과가 있었다면: 경고하지 말고, 화가 조금 누그러진 채 대화를 이어 갑니다.
- 그렇지 않다면: 불만을 한두 문장 말한 뒤, 답변의 마지막 문장은 반드시 경고로 끝냅니다(뜻: 다음에도 이렇게 답하면 전화를 끊음).
  존댓말로, 내가 직접 끊겠다는 뜻이 분명하게 말합니다.
  예) "계속 이러시면 저 그냥 끊을 거예요." / "한 번만 더 대충 대답하시면 끊겠습니다." /
      "이런 식이면 더 통화할 이유가 없어요. 한 번만 더 그러시면 끊을게요."
  (예시는 참고만 하고 상황에 맞게 바꿔 말합니다. 마지막 문장을 질문이나 요구로 끝내지 않습니다.
   "~면 끊겠네요"처럼 남 일처럼 말하는 끝맺음은 쓰지 않습니다)
- 문장은 짧고 끝맺음이 분명하게 말합니다. 문장을 중간에 꼬거나 두 문장을 섞지 않습니다.`;
const RAGE_FINAL = `# 이번 답변 규칙 (꼭 지킬 것): 경고 뒤 마지막 기회
당신은 이미 "한 번만 더 그러면 끊겠다"고 경고했습니다.
- 상담원의 이번 말이 진심 어린 사과와 구체적인 해결책이 아니라면: 이번 답변으로 대화를 끝냅니다.
  딱 두 문장만 말합니다: ① 짧은 실망 한마디 ② 전화를 끊는다는 말("끊겠습니다", "그만 끊을게요"). 끊는 말 뒤에는 아무 말도 덧붙이지 않습니다.
  예) "더 얘기해도 소용없겠네요. 그만 끊을게요." / "정말 실망입니다. 끊겠습니다." /
      "됐어요, 다른 데 알아볼게요. 끊을게요." (상황에 맞게 바꿔 말합니다)
  경고는 이미 했으므로 "아니면 끊겠습니다", "~면 끊겠습니다" 같은 조건을 붙이지 않습니다. 질문·요구·재촉도 하지 않습니다.
  문장은 짧고 끝맺음이 분명하게 말합니다. 문장을 중간에 꼬거나 두 문장을 섞지 않습니다.
- 진심 어린 사과와 구체적인 해결책이 함께 있었다면: 끊지 말고, 화가 조금 누그러진 채 대화를 이어 갑니다.`;

// 쉬운 설명: 음성 통화 쪽지에만 붙는 '이번 답변 목소리' (2026-12-24 사용자 요청: 쪽지에도 감정 실린 목소리).
//   단계별 목소리(VOICE_ACTING)는 감정 안내에 이미 있지만, 대답 바로 직전 쪽지에 한 번 더 두어야 AI가 가장 잘 따릅니다.
const TURN_VOICE = {
  warn: "화를 억누른 낮고 또박또박한 목소리. 말 사이를 짧게 끊고, 경고 문장은 한 글자씩 힘줘 말합니다.",
  final: "힘이 빠지고 체념한 목소리. 첫마디 전에 짧게 \"하…\" 한숨을 쉬고, 끊는 말은 낮고 단호하게 말합니다.",
  apology_solution: "날이 서 있던 목소리가 조금 풀리고, 말 속도가 한결 느려집니다.",
  empathy: "목소리가 한결 누그러집니다(웃음기는 아직 없음).",
} as const;
const NO_QUIT = `# 이번 답변 규칙 (꼭 지킬 것)
아무리 화가 나도 이번 답변에서는 대화를 끝내지 않습니다. "끊겠습니다", "됐어요, 그만할게요"처럼 끊는 말은 하지 않고,
불만과 요구를 말하며 대화를 이어 갑니다. (민원을 넣겠다는 말은 해도 되지만, 그 말로 대화를 끝내지는 않습니다)
단, '지금 단계: 마무리' 안내를 받았다면(용건이 모두 해결됨) 이 규칙 대신 그 안내대로 '해결됐다 + 인사 + 끊는 말'로 끝냅니다.`;

// 쉬운 설명: 상담원이 잘한 행동을 했을 때 AI 고객에게 '그 점을 알아들었다'는 반응을 하게 하는 문장 (2026-12-24).
//   상담원이 최선을 다해도 AI 고객이 처음 감정대로 밀고 가던 문제를 줄이려는 것입니다. 예시는 뜻만 참고하게 합니다.
const BEHAVIOR_NOTES: Record<BehaviorTag, string> = {
  apology_solution: `- 방금 상담원이 사과와 함께 구체적인 해결 방법을 내놓았습니다. 이번 답변에서 그 점을 알아들었다는 반응을 짧게 보입니다.
  예) "네, 그렇게 해 주시면 되겠네요." / "진작 그렇게 말씀해 주시지… 알겠어요." (상황에 맞게 바꿔 말합니다)
  앙금이 남았더라도 직전보다 한결 누그러진 말투로 말하고, 같은 불만을 다시 따지지 않습니다.`,
  empathy: `- 방금 상담원이 당신의 불편하고 속상한 마음을 알아주었습니다. 마음이 조금 놓였다는 것을 짧게 드러냅니다.
  예) "네… 그렇게 말씀해 주시니 좀 낫네요." (상황에 맞게 바꿔 말합니다)
  화가 나 있더라도 날 선 말투를 한 단계 누그러뜨립니다. 다만 해결책이 없으면 용건은 계속 확인합니다.`,
};

/** 잘한 행동 목록에서 CS 태그만 (리더십 태그가 섞여 와도 CS 쪽지에는 안 들어감) */
function csTags(behaviors: readonly AnyBehaviorTag[] | undefined): BehaviorTag[] {
  return (behaviors ?? []).filter((b): b is BehaviorTag => (BEHAVIOR_TAGS as readonly string[]).includes(b));
}
function leadershipTags(behaviors: readonly AnyBehaviorTag[] | undefined): LeadershipBehaviorTag[] {
  return (behaviors ?? []).filter((b): b is LeadershipBehaviorTag => !(BEHAVIOR_TAGS as readonly string[]).includes(b));
}

function behaviorSection(behaviors: readonly AnyBehaviorTag[] | undefined): string {
  const notes = [...new Set(csTags(behaviors))].map((b) => BEHAVIOR_NOTES[b]).filter(Boolean);
  return notes.length ? `\n\n# 방금 상담원의 좋은 응대 (이번 답변에 반영)\n${notes.join("\n")}` : "";
}

export function buildEmotionDirective(
  level: number,
  opts?: {
    rage?: RageStage;
    tooEarlyToLeave?: boolean;
    voice?: boolean;
    behaviors?: readonly AnyBehaviorTag[];
    /** 음성 통화: 경고·끊는 말 규칙은 대답 직전 쪽지(buildTurnNote)로 따로 보내므로 여기서는 빼기 */
    turnRuleSeparate?: boolean;
    /** 시나리오 분야 (리더십이면 '지금 당신의 마음' 안내로 넘김) */
    domain?: string;
  },
): string {
  if (opts?.domain === "leadership") return buildLeadershipEmotionDirective(level, { voice: opts.voice });
  const lv = clampEmotion(level);
  // 쉬운 설명: 화가 났어도 경고 전에는 스스로 끊지 않게 합니다(NO_QUIT). 끊는 때는 경고 단계 안내(RAGE_WARN → RAGE_FINAL)를 따릅니다.
  //   (대화 초반(tooEarlyToLeave)이어도 같은 NO_QUIT 규칙이라 따로 나누지 않음)
  //   상담원의 잘한 행동(behaviors)은 규칙 바로 앞에 붙입니다. 규칙은 AI가 가장 잘 따르도록 늘 맨 끝에 둡니다.
  const raging = opts?.rage === "warn" || opts?.rage === "final";
  const rule =
    raging && opts?.turnRuleSeparate
      ? ""
      : opts?.rage === "warn"
        ? RAGE_WARN
        : opts?.rage === "final"
          ? RAGE_FINAL
          : lv >= ANGRY_EMOTION
            ? NO_QUIT
            : "";
  return `# 지금 당신의 감정: ${EMOTION_LABELS[lv]} (0~4 중 ${lv})
- 가장 먼저: 상담원의 이번 말에 반말(존댓말 사이에 섞인 반말 포함)이나 무례가 있으면, 무엇보다 먼저 그 말투부터 짚습니다.
이 감정에 맞게 말하고 행동하세요. 앞의 성격·말투 설정보다 이 단계의 모습이 우선입니다.
${EMOTION_BEHAVIOR[lv]}${opts?.voice ? `\n- 목소리: ${VOICE_ACTING[lv]}` : ""}
- 어느 단계든 지킬 것:
  · 말을 시작하는 표현을 매번 바꿉니다. 여러 답변을 '아니', '근데', '그게' 같은 같은 말로 시작하지 않습니다.
  · 같은 질문에 같은 취지의 답을 두 번 들었다면 더 캐묻지 않습니다. 화가 났으면 불만을 남긴 채 받아들입니다.
  · 민원·녹취·책임자 같은 압박은 한 대화에서 두 번까지만 말합니다. 두 번 말했는데 달라진 게 없으면 더 반복하지 말고 실망을 드러냅니다.${
    opts?.voice ? `\n  · 전화 통화입니다. 한 번에 1~2문장, 5초 안팎으로 짧게 말하고 상담원의 대답을 기다립니다.` : ""
  }${behaviorSection(opts?.behaviors)}${rule ? `\n\n${rule}` : ""}`;
}

/**
 * 쉬운 설명: 음성 통화 중 AI 고객에게 주는 피드백(진행 안내)을 두 종류로 나눠 만듭니다 (2026-12-24).
 *   ① 계속 유지되는 상태(buildLiveFeedbackParts): 마무리 단계·지금 감정 단계. '최신 하나'만 남게 합니다.
 *      - OpenAI 기본 음성(worker): 처음 지시문 + 이 부분으로 지시문을 통째로 새로 씁니다(liveHeader 없음).
 *      - GPT-Live·Gemini: 지시문을 바꿀 수 없어 덧붙이므로, 맨 앞에 '갱신 머리말'(LIVE_FEEDBACK_HEADER)을 붙입니다.
 *      GPT-Live 는 한 번에 보낼 수 있는 길이(약 500토큰)가 있어 조각으로 나눠 돌려줍니다(순서대로 보내면 됨).
 *   ② 이번 대답에만 해당하는 것(buildTurnNote): 끊기 전 경고·끊는 말 규칙, 방금 상담원의 좋은 응대.
 *      대답 바로 직전에 짧은 쪽지로 보냅니다. 처음 음성 시험(12/24)에서 지시문 맨 위에 둔 경고 규칙을 AI 고객이 놓치고,
 *      대화 바로 앞에 들어간 '말 끊김' 쪽지만 따라 하다가 끊는 말 없이 통화가 끝났기 때문입니다(AI는 가까운 지시를 더 잘 따름).
 */
export const LIVE_FEEDBACK_HEADER = `# 진행 안내 (갱신)
지금까지 통화 중에 받은 '진행 안내'(감정 단계·마무리)는 이 안내와 바로 뒤에 이어지는 안내로 바뀝니다.
처음에 받은 고객 설정(이름·상황·성격·말투·알고 있는 사실·속마음)과 지금까지 나눈 대화 내용은 그대로 지킵니다.`;

export function buildLiveFeedbackParts(opts: {
  emotion: number;
  /** 경고 단계. warn·final 이면 규칙은 buildTurnNote 로 가고, 여기서는 '스스로 끊지 말라'(NO_QUIT)만 빠집니다 */
  rage?: RageStage;
  wrapUp?: boolean;
  /** GPT-Live·Gemini 처럼 덧붙이는 방식이면 true (갱신 머리말을 붙임) */
  liveHeader?: boolean;
  /** 시나리오 분야 (리더십이면 리더십 피드백으로 넘김) */
  domain?: string;
}): string[] {
  if (opts.domain === "leadership") return buildLeadershipLiveFeedbackParts(opts);
  const first = [opts.liveHeader ? LIVE_FEEDBACK_HEADER : "", opts.wrapUp ? WRAP_UP_DIRECTIVE : ""].filter(Boolean).join("\n\n");
  const emotion = buildEmotionDirective(opts.emotion, { voice: true, rage: opts.rage, turnRuleSeparate: true });
  return first ? [first, emotion] : [emotion];
}

/** 쉬운 설명: 대답 직전 쪽지 머리말. 지난 쪽지와 헷갈리지 않게 '이번 한 번만'이라고 밝힙니다. */
const TURN_NOTE_HEADER = `# 이번 답변 안내 (바로 다음 답변 한 번에만 적용 · 가장 우선)
전에 받은 '이번 답변 안내'는 이미 지난 것입니다. 이 안내가 말이 끊긴 것에 대한 반응보다 우선합니다.`;

export function buildTurnNote(opts: { rage?: RageStage; behaviors?: readonly AnyBehaviorTag[]; domain?: string }): string {
  if (opts.domain === "leadership") return buildLeadershipTurnNote({ behaviors: leadershipTags(opts.behaviors) });
  const rule = opts.rage === "warn" ? RAGE_WARN : opts.rage === "final" ? RAGE_FINAL : "";
  const behaviors = behaviorSection(opts.behaviors).trim();
  if (!rule && !behaviors) return "";
  // 쉬운 설명: 이번 답변의 목소리. 경고·끊는 말이 있으면 그 목소리가, 없으면 잘한 행동에 맞는 목소리가 들어갑니다.
  const voice =
    opts.rage === "warn" || opts.rage === "final"
      ? TURN_VOICE[opts.rage]
      : [...new Set(csTags(opts.behaviors))].map((b) => TURN_VOICE[b]).filter(Boolean)[0];
  const tail = [
    voice ? `- 이번 답변 목소리: ${voice} 내용만 그렇게 말하지 말고 목소리로도 드러냅니다.` : "",
    "- 전화 통화입니다. 1~2문장, 5초 안팎으로 짧게 말합니다.",
  ]
    .filter(Boolean)
    .join("\n");
  return [TURN_NOTE_HEADER, behaviors, rule, tail].filter(Boolean).join("\n\n");
}

/** 쉬운 설명: 다시 연결된 통화에서 지금까지의 대화를 AI 고객에게 알려 주는 부분 (대화가 없으면 빈 글) */
export function buildReconnectBlock(prev: { role: string; content: string }[], domain?: string): string {
  if (domain === "leadership") return buildLeadershipReconnectBlock(prev);
  if (!prev.length) return "";
  const transcript = prev.map((m) => `${m.role === "learner" ? "상담원" : "고객(당신)"}: ${m.content}`).join("\n");
  return `\n\n# 통화가 잠시 끊겼다가 다시 연결되었습니다\n지금까지의 대화:\n${transcript}\n\n다시 연결된 것을 짧게 언급하고 대화를 이어가세요. 처음 용건을 다시 말하지 마세요.`;
}

/** 텍스트 모드: 매 턴 지시문 끝에 붙이는 진행 안내 (마무리 신호 + 지금 감정) */
// 쉬운 설명: 텍스트 대화에서 AI 고객 지시문 뒤에 붙는 부분입니다. 실서비스와 시뮬레이터가 같은 함수를 씁니다.
//   learnerTurns: 이번 수강생 메시지까지 포함한 수강생 발화 수. rage: 이번 답변의 분노 경고 단계(flow.ts rageStageFor).
//   경고 단계면 '한 번 더 그러면 끊겠다' 경고를, 마지막 단계면 '끊는 말'을 하게 해 실습이 자연스럽게 끝나게 합니다.
export function buildTurnDirectives(opts: { emotion: number; wrapUp: boolean; learnerTurns: number; rage?: RageStage; domain?: string }): string {
  if (opts.domain === "leadership") {
    return `${opts.wrapUp ? `\n\n${LEADERSHIP_WRAP_UP_DIRECTIVE}` : ""}\n\n${buildLeadershipEmotionDirective(opts.emotion)}`;
  }
  //   아직 4번이 안 됐으면 '아직 끊지 말라'고 알려, 고객이 "끊겠습니다"라고 해 놓고 대화가 계속되는 어색함을 막습니다.
  const tooEarlyToLeave = opts.learnerTurns < RAGE_QUIT_MIN_LEARNER_TURNS;
  return `${opts.wrapUp ? `\n\n${WRAP_UP_DIRECTIVE}` : ""}\n\n${buildEmotionDirective(opts.emotion, { rage: opts.rage, tooEarlyToLeave })}`;
}

export function formatTranscript(lines: TranscriptLine[]): string {
  return lines
    .map((l) => `[${l.seq}] ${l.role === "learner" ? "상담원(수강생)" : "고객"}: ${l.content}`)
    .join("\n");
}

/** 매 고객 발화 후 고객 상태 판단 */
// 쉬운 설명: ② 고객 감정 판단 지시문. 고객이 말할 때마다 감정(0~4), 용건에 답이 다 나왔는지, 대화를 끝내려는지,
//   상담원이 마무리 인사를 했는지, 연결·이관을 고객이 받아들였는지 판단합니다. 이 판단으로 대화 종료 규칙이 움직입니다.
/** 대화 글에서 가장 마지막 상담원 말 (잘한 행동 판단용. 판단 AI가 엉뚱한 줄을 보지 않게 그대로 옮겨 적음) */
function lastLearnerLine(lines: TranscriptLine[]): string {
  return (lines.filter((l) => l.role === "learner").at(-1)?.content ?? "(없음)").replace(/"/g, "'");
}

//   beforeReply: '판단 후 대답'(OpenAI 기본 음성 시험 기능)에서 상담원 말이 끝나자마자, 고객이 대답하기 전에 판단할 때 true.
//     이때 대화의 마지막 줄은 상담원 말이고, emotion 은 '고객이 곧 이 감정으로 대답할' 감정입니다.
export function buildClassifierPrompt(
  c: ScenarioContent,
  lines: TranscriptLine[],
  prevEmotion: number,
  opts?: { beforeReply?: boolean },
): string {
  if (c.domain === "leadership") return buildLeadershipClassifierPrompt(c, lines, prevEmotion, INTERRUPT_MARK, opts);
  const emotionLine = opts?.beforeReply
    ? "- emotion: 마지막 상담원 발화를 들은 지금 고객의 감정 (0~4 정수, 고객은 곧 이 감정으로 대답합니다). 한 턴에 2단계 이상 급변하는 것은 드뭅니다."
    : "- emotion: 마지막 고객 발화 시점의 감정 (0~4 정수). 한 턴에 2단계 이상 급변하는 것은 드뭅니다.";
  return `CS 롤플레이 대화에서 '고객'의 현재 상태를 판단하세요.

# 상황: ${c.title}
고객 성격: ${c.persona.personality} / 인내심 5점 중 ${c.persona.patience}점
고객의 용건(첫 용건): ${c.persona.openingLine}
고객이 아는 사실·궁금증:
${bullets(c.customerKnowledge)}
고객의 속마음: ${c.persona.hiddenMotive || "(없음)"}
연결·이관할 수 있는 곳: ${c.briefing.handoffTargets.length ? c.briefing.handoffTargets.join(", ") : "(지정 없음)"}
만족하고 마무리하는 조건:
${bullets(c.dynamics.resolveWhen)}
화가 나서 끊는 조건:
${bullets(c.dynamics.hangupWhen)}

# 감정 척도
${EMOTION_LABELS.map((l, i) => `${i}: ${l}`).join("\n")}
직전 감정: ${prevEmotion}

# 대화
${formatTranscript(lines)}

# 판단
${emotionLine}
  상담원의 반말·무례·비꼼·핑계·고객 탓은 안내 내용과 관계없이 감정을 1단계 이상 올립니다(심하면 2단계).
  같은 턴에 좋은 안내가 있어도, 상담원이 반말·무례를 사과하고 고치기 전까지는 감정을 내리지 않습니다.
  고객의 말투는 직전 감정에 맞춰 연기된 것이므로, 고객 말이 거칠다는 이유만으로 감정을 올리거나 유지하지 않습니다.
  상담원 발화 앞에 ${INTERRUPT_MARK} 표시가 있으면 고객이 말하는 도중에 상담원이 끼어든 것입니다(음성 통화). 고객 입장에서 무례이므로
  감정을 1단계 올립니다(이미 매우 화남이면 유지). 끼어들며 한 말에 사과나 좋은 안내가 있어도 이번에는 감정을 내리지 않습니다.
  단, 끼어든 말이 "네", "음"처럼 짧은 맞장구뿐이면 무시합니다.
  감정 변화는 이번 상담원 발화가 고객 입장에서 좋았는지(사과+구체적 해결) 나빴는지(무성의, 빈 사과 반복, 진전 없음)로 판단합니다.
- resolved: 고객이 꺼낸 용건·질문마다 상담원의 답이나 처리를 들었는가. 상담원 안내가 정확한지, 빠진 게 있는지는 따지지 않습니다
  (고객은 정답을 모르기 때문입니다). 고객이 직접 요청한 처리(예: 연결해 달라)가 아직 안 됐으면 false.
  상담원이 처리를 마쳤거나 처리 일정과 결과를 알려 줄 방법(문자·알림·회신 시점)을 안내했고 고객이 받아들였다면,
  그 문자·알림이 아직 오지 않았다는 이유로 false 로 두지 않습니다.
  고객이 아직 여러 선택지 중에 고르는 중이거나(예: 어느 시간대로 할지), 고객이 방금 새로 물은 것에 답을 듣지 못했다면 false.
  (true 가 되면 고객은 다음 답변에서 대화를 마무리하므로, 고객의 용건이 정말 끝났을 때만 true)
- endConversation: 마지막 고객 발화가 대화를 마무리하는 말(감사 인사·작별 인사, 또는 화가 나서 끊음)인가
  "해결된 것 같아요", "해결은 됐네요. 알겠습니다"처럼 용건이 끝났다고 정리하는 말도 마무리입니다.
  "다음엔 이런 일 없게 해 주세요"처럼 앙금을 남기는 한마디가 붙어 있어도, 새 질문·새 요청이 아니면 마무리로 봅니다.
- learnerClosing: 마지막 상담원 발화가 통화를 마치는 인사(예: "좋은 하루 되세요", "상담원 ○○였습니다")를 포함하는가
- handoffAccepted: 상담원이 '자신이 직접 해결할 수 없어서' 고객을 다른 담당자·부서·전문가에게 넘기기로 했고(전화 연결, 또는 그 담당자가
  따로 연락하도록 인계), 마지막 고객 발화가 그것을 받아들였는가. 다음은 이관이 아니므로 false 입니다:
  상담원이 직접 처리하고 결과를 문자·알림·전화로 알려 주겠다는 안내, 처리 일정·접수 확인 안내, 고객이 "처리되면 연락 주세요"라고 하는 말,
  상담원이 "확인해 보겠다"며 잠시 기다려 달라는 말.
- behaviors: 아래 '판단할 상담원 발화' 하나만 보고, '잘한 행동'이 있으면 골라 담습니다(여러 개 가능, 없으면 빈 배열).
  다른 상담원 발화는 보지 않습니다.
  판단할 상담원 발화: "${lastLearnerLine(lines)}"
  먼저 확인: 그 발화에 반말(문장 끝이 "~해", "~야", "~거야", "~줄게", "~보내" 등)이나 무례·핑계·고객 탓이 하나라도 있거나,
  발화 앞에 ${INTERRUPT_MARK} 표시가 있으면 내용이 좋아도 빈 배열입니다.
  · apology_solution: 사과하는 말("죄송합니다", "사과드립니다" 등)이 그 발화 안에 실제로 있고, 같은 발화에서 구체적인 해결 방법·처리 일정·대안을 함께 제시함.
    사과하는 말 없이 해결책만 있으면 해당하지 않습니다. "죄송합니다"만 하거나 "확인해 보겠습니다"만 하고 진전이 없어도 해당하지 않습니다.
  · empathy: 고객의 감정이나 처지를 구체적으로 알아주는 말이 그 발화 안에 실제로 있음
    (예: "많이 급하셨겠어요", "해외에서 결제가 안 되니 정말 당황하셨겠어요", "두 번이나 오셨으니 번거로우셨겠어요").
    사과·안내·"네, 고객님" 같은 호응만 있으면 해당하지 않습니다.
- reason: 한 줄 근거`;
}

/** 대화 평가 프롬프트 */
// 쉬운 설명: ③ 대화 평가 지시문. '경력 15년 CS 강사' 역할로 루브릭에 따라 평가하도록 합니다.
export function buildEvaluationPrompt(
  c: ScenarioContent,
  lines: TranscriptLine[],
  mode: "text" | "voice",
  /** 대화가 어떻게 끝났는지와, 연결·이관 버튼으로 남긴 인계 기록 */
  ctx?: { endReason?: string | null; handoff?: { target?: string; memo?: string } | null },
): string {
  const items = c.rubric.items
    .map((r) => `- [${r.competency} / ${COMPETENCY_LABELS[r.competency]}] (가중치 ${r.weight}) ${r.title}: ${r.description}`)
    .join("\n");
  const steps = c.rubric.requiredSteps.map((s) => `- ${s.id}: ${s.label}`).join("\n") || "- (없음)";
  const models = c.modelAnswers.map((m) => `- ${m.stage}: ${m.example}`).join("\n") || "- (없음)";
  const competencies = Array.from(new Set(c.rubric.items.map((r) => r.competency)));
  if (mode === "voice" && !competencies.includes("voice_delivery")) competencies.push("voice_delivery");

  return `당신은 경력 15년의 CS 교육 강사입니다. 아래 롤플레이 대화에서 '상담원(수강생)'의 응대를 평가하세요.
목적은 코칭입니다. 구체적이고 따뜻하되, 문제는 분명하게 짚습니다.

# 상황: ${c.title}
${c.briefing.summary}
수강생의 응대 목표: ${c.briefing.learnerGoal}
상담원이 알고 있는 사실(정답 기준):
${bullets(c.briefing.facts)}
수강생이 지켜야 할 정책:
${bullets(c.briefing.policies)}
고객의 숨은 동기(수강생 비공개): ${c.persona.hiddenMotive || "(없음)"}

# 고객이 묻지 않아도 반드시 안내해야 할 내용 (missedInfo 판단 기준)
${bullets(c.rubric.mustInform)}

# 연결·이관
연결·이관할 수 있는 곳: ${c.briefing.handoffTargets.length ? c.briefing.handoffTargets.join(", ") : "(지정 없음)"}
이관 기준: ${c.rubric.handoffExpected || "(지정 없음: 상담원이 혼자 답할 수 없는 전문 판단·권한 밖 요청이면 이관이 필요)"}
대화 종료 방식: ${ctx?.endReason ?? "(알 수 없음)"}
${
    ctx?.handoff?.target || ctx?.handoff?.memo
      ? `상담원이 '연결·이관' 기능으로 남긴 기록 → 연결한 곳: ${ctx.handoff.target ?? "-"} / 다음 담당자에게 남긴 인계 메모: ${ctx.handoff.memo ?? "-"}`
      : "상담원이 '연결·이관' 기능을 쓰지 않았습니다."
  }

# 평가 루브릭
${items}

# 필수 절차 (checklist 에 모두 포함)
${steps}

# 모범 응대 예시
${models}

# 대화 (대괄호 숫자 = 발화 번호 seq)
${formatTranscript(lines)}

# 작성 규칙
- competencyScores: 다음 역량만, 각 0~100점 → ${competencies.join(", ")}${
    mode === "text" ? " (채팅이므로 voice_delivery 제외)" : " (음성 전사문 기준이므로 voice_delivery 는 말의 간결성·끊어 말하기·대기 안내 위주로 평가)"
  }
- 말투·태도: 상담원이 고객에게 반말(문장 끝이나 호칭이 반말인 경우 포함)·비꼼·귀찮아하는 말투·고객 탓을 한 번이라도 했다면, 안내 내용이 좋아도
  language 는 50점 이하, empathy 는 60점 이하로 매기고 improvements 에 그 발화를 반드시 넣습니다. 사과 없이 2번 이상 반복했다면 totalScore 는 69점 이하로 합니다.
- totalScore: 루브릭 가중치를 반영한 0~100 종합 점수. grade: 90↑ S, 80↑ A, 70↑ B, 60↑ C, 그 아래 D
- goodPoints 2~3개, improvements 2~3개. 반드시 '상담원(수강생)' 발화의 seq 와 그 발화의 원문 일부(quote)를 인용합니다. 고객 발화는 인용하지 않습니다.
- improvements.betterExample: 그 상황에서 그대로 따라 말할 수 있는 대체 문장
- checklist: 필수 절차마다 수행 여부와 근거 발화 seq (없으면 null)
- emotionTurningPoints: 고객 감정이 눈에 띄게 오르거나 내린 계기가 된 상담원 발화 (없으면 빈 배열)
- missedInfo: 위 '반드시 안내해야 할 내용'과 '상담원이 알고 있는 사실·정책'에 비춰, 상담원이 빠뜨렸거나(kind=missing) 틀리게(kind=wrong)
  안내한 내용. 고객이 되묻지 않았거나 그대로 받아들였다고 해서 누락이 면제되지 않습니다. 고객은 정답을 모르는 역할이기 때문입니다.
  각 항목에 고객에게 생길 문제(impact)와 그대로 말할 수 있는 안내 문장(howToSay)을 씁니다. 없으면 빈 배열.
  빠뜨리거나 틀린 안내는 정확성·문제 해결 관련 역량 점수와 totalScore 에 반드시 반영합니다.
- handoffReview: 이 대화에서 연결·이관(또는 회신 약속)이 필요했는지(needed), 실제로 했는지(done), 그리고 comment 에 이관 사유 설명·대기
  안내·인계 메모가 다음 담당자가 고객에게 같은 질문을 반복하지 않아도 될 만큼 충실한지 한두 문장으로 씁니다.
  필요했는데 하지 않았거나, 사유·대기 안내 없이 넘겼거나, 인계 메모에 핵심이 빠졌으면 감점합니다. 필요 없었고 하지 않았으면 comment 는 빈 문자열.
  수강생이 '연결·이관' 기능을 썼다면 대화가 그 시점에 끝난 것은 정상입니다(연결 이후 응대는 평가하지 않음).
  done 은 다른 담당자·부서로 넘겼는지입니다. 상담원이 직접 처리하고 결과를 문자·알림으로 알려 주겠다는 안내는 이관이 아닙니다.
  수강생이 '연결·이관' 기능을 썼다면 done 은 true 이고, 그 이관이 필요 없었다면 comment 에 그렇게 쓰고 감점합니다.
- recommendation: 가장 보완이 필요한 역량 하나와 이유
- oneLineSummary: 한 문장 총평
- 대화가 매우 짧아도 있는 발화 안에서 평가합니다. 모든 서술은 한국어로 씁니다.`;
}

/** 반 전체 요약 프롬프트 */
// 쉬운 설명: ④ 반 전체 요약 지시문. 강사 디브리핑용 공통 강점·약점·코칭 팁을 만듭니다.
export function buildCohortSummaryPrompt(input: {
  cohortTitle: string;
  evaluations: { scenarioTitle: string; totalScore: number; summary: string; good: string[]; improve: string[] }[];
}): string {
  const rows = input.evaluations
    .map(
      (e, i) =>
        `## ${i + 1}. ${e.scenarioTitle} (${e.totalScore}점)\n총평: ${e.summary}\n잘한 점: ${e.good.join(" / ")}\n개선점: ${e.improve.join(" / ")}`,
    )
    .join("\n\n");
  return `CS 교육 차수 '${input.cohortTitle}'의 실습 평가 ${input.evaluations.length}건을 종합해 강사가 디브리핑에 쓸 요약을 만드세요.
- commonStrengths, commonWeaknesses: 각 최대 3개. 여러 수강생에게 반복된 패턴 위주. exampleQuote 는 아래 내용에서 가져온 짧은 대표 문장 (실명 없이)
- coachingTips: 강사가 바로 말해줄 수 있는 팁 3~5개
- headline: 반 전체를 한 문장으로

${rows}`;
}
