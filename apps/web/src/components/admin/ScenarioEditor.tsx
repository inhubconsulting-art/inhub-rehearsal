"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 편집기. 기본 정보 → 수강생 브리핑 → AI 고객 페르소나 → 대화 전개 규칙 → 평가 루브릭 → 모범 응대 순서의
 *     양식과, 아래쪽 저장·테스트·복제·공개 버튼.
 * 언제: 관리자가 시나리오를 만들거나 고칠 때.
 * 리뷰 포인트: 운영 관리자가 코드 없이 시나리오를 만들 수 있을 만큼 항목 이름과 설명이 이해하기 쉬운지 확인하세요(PRD 5장).
 *         (2026-12-28) 기본 정보에 분야·고객사·부서 드롭다운(ScenarioClassification)이 있고, 저장할 때 함께 보냅니다.
 *         '테스트' 버튼은 수강생과 같은 브리핑 화면(/admin/scenarios/[id]/test)으로 갑니다.
 *         (2026-12-29) 분야가 '리더십'이면 칸 이름이 구성원·면담 말로 바뀌고(고객→구성원, 감정→마음 열림),
 *         CS 전용 칸(연결·이관, 화나서 끊는 조건, 인내심, 평가 루브릭)은 숨깁니다. 리더십은 판도라가 엑셀 평가표로 채점합니다.
 *         저장할 때 분야를 시나리오 내용(domain)에도 넣어서 AI 지시문이 분야에 맞게 갈라집니다.
 * =====================
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  COMPETENCIES,
  COMPETENCY_LABELS,
  DIFFICULTIES,
  DIFFICULTY_LABELS,
  emotionLabelsFor,
  INDUSTRIES,
  INDUSTRY_LABELS,
  REPLY_TIMINGS,
  REPLY_TIMING_LABELS,
  type ReplyTiming,
  scenarioTypesFor,
  speechProviderFor,
  SCENARIO_TYPE_LABELS,
  type ScenarioContent,
  SPEECH_MODELS,
  voicesForModel,
  WAIT_FOR_LEARNER,
  WAIT_FOR_LEARNER_LABELS,
  type WaitForLearner,
} from "@inhub/shared";
import type { ClientRow, DepartmentRow } from "@inhub/shared";
import { Button, Card, CardTitle, ErrorText, Field, Input, Select, Textarea } from "@/components/ui";
import { ScenarioClassification, type ClassificationValue } from "@/components/admin/ScenarioClassification";

/** 시나리오 편집기 (PRD 5.1 템플릿, S-01 버전 저장, S-02 테스트 플레이) */
export function ScenarioEditor({
  initial,
  scenarioId,
  status,
  classification,
  taxonomy,
}: {
  initial: ScenarioContent;
  scenarioId?: string;
  status?: "draft" | "published" | "archived";
  /** 분야·고객사·부서 (처음 값) */
  classification?: ClassificationValue;
  /** 고객사·부서 목록. ok=false 면 DB 업데이트 전이라 분류 칸을 숨김 */
  taxonomy?: { ok: boolean; clients: ClientRow[]; departments: DepartmentRow[] };
}) {
  const router = useRouter();
  const [c, setC] = useState<ScenarioContent>(initial);
  const [cls, setCls] = useState<ClassificationValue>(classification ?? { category: "cs", clientId: null, departmentId: null });
  const [clients, setClients] = useState<ClientRow[]>(taxonomy?.clients ?? []);
  const [departments, setDepartments] = useState<DepartmentRow[]>(taxonomy?.departments ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 쉬운 설명: 분야(CS/리더십). 분류 칸이 있으면 그 선택을, 없으면 시나리오에 저장된 값을 따릅니다.
  const domain = taxonomy?.ok ? cls.category : c.domain;
  const lead = domain === "leadership";
  /** 칸 이름 (분야별) */
  const L = lead
    ? {
        emotionShow: "수강생 화면에 구성원 마음 상태 표시",
        goal: "면담 목표 (리더가 이번 면담에서 할 일)",
        profile: "구성원 프로필 (리더가 아는 정보)",
        factsHint: "확인된 정보·참고 사항은 리더(수강생)만 봅니다. AI 구성원은 이 내용을 모릅니다.",
        persona: "AI 구성원 페르소나 (수강생 비공개)",
        startEmotion: "시작 마음 상태",
        hidden: "속마음 (리더가 잘 묻거나 마음을 알아주면 드러냄)",
        opening: "첫마디 (리더가 부르면 하는 말)",
        knowledge: "구성원이 아는 사실·고민·생각해 둔 방법 (한 줄에 하나)",
        speech: "AI 구성원의 말과 목소리를 만드는 모델입니다. 상위 모델은 연기가 나을 수 있지만 비용이 더 듭니다.",
        reply: "AI 구성원 대답 방식 (음성 · 시험 중)",
        escalate: "마음이 닫히는 경우",
        calm: "마음이 열리는 경우",
        resolve: "면담이 잘 마무리되는 조건 (예: 첫 행동과 기한을 합의)",
        resolveWarn: "비어 있으면 판단 AI가 언제 합의가 끝났는지 판단하기 어려워요. 예) '첫 행동과 기한, 다음 점검일을 합의하면 마무리'",
      }
    : {
        emotionShow: "수강생 화면에 고객 감정 표시",
        goal: "응대 목표",
        profile: "고객 프로필 (수강생이 아는 정보)",
        factsHint: "확인된 정보·참고 정책은 수강생만 봅니다. AI 고객은 이 내용을 모르므로, 수강생이 빠뜨리거나 틀리게 안내해도 되묻지 않습니다(평가에서 감점).",
        persona: "AI 고객 페르소나 (수강생 비공개)",
        startEmotion: "시작 감정",
        hidden: "숨은 동기 (잘 물어보면 드러냄)",
        opening: "첫 용건 (고객의 첫마디)",
        knowledge: "고객이 아는 사실 (한 줄에 하나)",
        speech: "AI 고객의 말과 목소리를 만드는 모델입니다. 상위 모델은 연기가 나을 수 있지만 비용이 더 듭니다.",
        reply: "AI 고객 대답 방식 (음성 · 시험 중)",
        escalate: "감정이 올라가는 경우",
        calm: "감정이 누그러지는 경우",
        resolve: "만족하고 마무리하는 조건",
        resolveWarn: "",
      };

  const set = <K extends keyof ScenarioContent>(k: K, v: ScenarioContent[K]) => setC((p) => ({ ...p, [k]: v }));
  const setB = <K extends keyof ScenarioContent["briefing"]>(k: K, v: ScenarioContent["briefing"][K]) =>
    setC((p) => ({ ...p, briefing: { ...p.briefing, [k]: v } }));
  const setP = <K extends keyof ScenarioContent["persona"]>(k: K, v: ScenarioContent["persona"][K]) =>
    setC((p) => ({ ...p, persona: { ...p.persona, [k]: v } }));
  const setD = <K extends keyof ScenarioContent["dynamics"]>(k: K, v: string[]) =>
    setC((p) => ({ ...p, dynamics: { ...p.dynamics, [k]: v } }));

  function cleaned(): ScenarioContent {
    const nonEmpty = (a: string[]) => a.map((s) => s.trim()).filter(Boolean);
    return {
      ...c,
      domain,
      // 쉬운 설명: 리더십은 '원온원 코칭' 유형만, CS 는 CS 유형만 (분야를 바꿨을 때 맞춰 줌)
      type: lead ? "coaching" : c.type === "coaching" ? "complaint" : c.type,
      briefing: {
        ...c.briefing,
        facts: nonEmpty(c.briefing.facts),
        policies: nonEmpty(c.briefing.policies),
        handoffTargets: nonEmpty(c.briefing.handoffTargets ?? []),
      },
      customerKnowledge: nonEmpty(c.customerKnowledge),
      dynamics: {
        escalateWhen: nonEmpty(c.dynamics.escalateWhen),
        calmWhen: nonEmpty(c.dynamics.calmWhen),
        resolveWhen: nonEmpty(c.dynamics.resolveWhen),
        hangupWhen: nonEmpty(c.dynamics.hangupWhen),
      },
      rubric: {
        items: c.rubric.items.map((r, i) => ({ ...r, id: r.id || `r${i + 1}` })),
        requiredSteps: c.rubric.requiredSteps.filter((s) => s.label.trim()).map((s, i) => ({ id: `s${i + 1}`, label: s.label.trim() })),
        mustInform: nonEmpty(c.rubric.mustInform ?? []),
        handoffExpected: (c.rubric.handoffExpected ?? "").trim(),
      },
      modelAnswers: c.modelAnswers.filter((m) => m.example.trim()),
    };
  }

  async function save() {
    setBusy(true);
    setError(null);
    setSaved(null);
    const res = await fetch(scenarioId ? `/api/scenarios/${scenarioId}` : "/api/scenarios", {
      method: scenarioId ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(taxonomy?.ok ? { ...cleaned(), classification: cls } : cleaned()),
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) return setError(json.error);
    if (json.warning) setError(json.warning);
    if (!scenarioId) return router.push(`/admin/scenarios/${json.id}`);
    setSaved(`v${json.version} 으로 저장했습니다.`);
    router.refresh();
  }

  async function act(path: string, method: string, body?: unknown) {
    setBusy(true);
    setError(null);
    const res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) {
      setError(json.error);
      return null;
    }
    return json;
  }

  return (
    <div className="space-y-5 pb-24">
      <Card>
        <CardTitle>기본 정보</CardTitle>
        <div className="grid gap-4 md:grid-cols-2">
          {taxonomy?.ok && (
            <ScenarioClassification
              value={cls}
              onChange={setCls}
              clients={clients}
              departments={departments}
              onAddClient={(x) => setClients((p) => [...p, x])}
              onAddDepartment={(x) => setDepartments((p) => [...p, x])}
            />
          )}
          <Field label="제목">
            <Input value={c.title} onChange={(e) => set("title", e.target.value)} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field label="업종">
              <Select value={c.industry} onChange={(e) => set("industry", e.target.value as ScenarioContent["industry"])}>
                {INDUSTRIES.map((x) => (
                  <option key={x} value={x}>
                    {INDUSTRY_LABELS[x]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="유형">
              <Select value={lead ? "coaching" : c.type} onChange={(e) => set("type", e.target.value as ScenarioContent["type"])}>
                {scenarioTypesFor(domain).map((x) => (
                  <option key={x} value={x}>
                    {SCENARIO_TYPE_LABELS[x]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="난이도">
              <Select value={c.difficulty} onChange={(e) => set("difficulty", e.target.value as ScenarioContent["difficulty"])}>
                {DIFFICULTIES.map((x) => (
                  <option key={x} value={x}>
                    {DIFFICULTY_LABELS[x]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="채널">
              <Select value={c.channel} onChange={(e) => set("channel", e.target.value as "phone" | "chat")}>
                <option value="phone">전화</option>
                <option value="chat">채팅</option>
              </Select>
            </Field>
            <Field label="제한 시간(분)">
              <Input type="number" min={1} max={60} value={Math.round(c.timeLimitSec / 60)} onChange={(e) => set("timeLimitSec", Number(e.target.value) * 60)} />
            </Field>
            <Field label="최대 턴">
              <Input type="number" min={2} max={100} value={c.maxTurns} onChange={(e) => set("maxTurns", Number(e.target.value))} />
            </Field>
          </div>
          <label className="flex items-center gap-2 pt-6 text-sm">
            <input type="checkbox" checked={c.showEmotionToLearner} onChange={(e) => set("showEmotionToLearner", e.target.checked)} />
            {L.emotionShow}
          </label>
        </div>
      </Card>

      <Card>
        <CardTitle>수강생 브리핑 (수강생에게 공개)</CardTitle>
        <div className="space-y-4">
          <Field label="상황 설명">
            <Textarea value={c.briefing.summary} onChange={(e) => setB("summary", e.target.value)} rows={3} />
          </Field>
          <Field label={L.goal}>
            <Textarea value={c.briefing.learnerGoal} onChange={(e) => setB("learnerGoal", e.target.value)} rows={2} />
          </Field>
          <Field label={L.profile}>
            <Input value={c.briefing.customerProfile} onChange={(e) => setB("customerProfile", e.target.value)} />
          </Field>
          <div className="grid gap-4 md:grid-cols-2">
            <Lines label="확인된 정보 (한 줄에 하나)" value={c.briefing.facts} onChange={(v) => setB("facts", v)} />
            <Lines label="참고 정책 (한 줄에 하나)" value={c.briefing.policies} onChange={(v) => setB("policies", v)} />
          </div>
          {!lead && (
            <Lines
              label="연결·이관할 수 있는 곳 (한 줄에 하나, 예: 간호사 상담실 / 담당 부서 회신 예약)"
              value={c.briefing.handoffTargets ?? []}
              onChange={(v) => setB("handoffTargets", v)}
            />
          )}
          <p className="text-xs text-slate-500">{L.factsHint}</p>
        </div>
      </Card>

      <Card>
        <CardTitle>{L.persona}</CardTitle>
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="이름">
            <Input value={c.persona.name} onChange={(e) => setP("name", e.target.value)} />
          </Field>
          <Field label="연령대">
            <Input value={c.persona.ageGroup} onChange={(e) => setP("ageGroup", e.target.value)} placeholder="예) 40대" />
          </Field>
          <Field label="성격">
            <Textarea value={c.persona.personality} onChange={(e) => setP("personality", e.target.value)} rows={2} />
          </Field>
          <Field label="말투">
            <Textarea value={c.persona.speechStyle} onChange={(e) => setP("speechStyle", e.target.value)} rows={2} />
          </Field>
          <Field label={L.startEmotion}>
            <Select value={c.persona.initialEmotion} onChange={(e) => setP("initialEmotion", Number(e.target.value))}>
              {emotionLabelsFor(domain).map((l, i) => (
                <option key={i} value={i}>
                  {i} · {l}
                </option>
              ))}
            </Select>
          </Field>
          {!lead && (
            <Field label="인내심 (1 참을성 없음 ~ 5 매우 너그러움)">
              <Input type="number" min={1} max={5} value={c.persona.patience} onChange={(e) => setP("patience", Number(e.target.value))} />
            </Field>
          )}
          <Field label={L.hidden}>
            <Textarea value={c.persona.hiddenMotive} onChange={(e) => setP("hiddenMotive", e.target.value)} rows={2} />
          </Field>
          <Field label={L.opening}>
            <Textarea value={c.persona.openingLine} onChange={(e) => setP("openingLine", e.target.value)} rows={2} />
          </Field>
          <Lines label={L.knowledge} value={c.customerKnowledge} onChange={(v) => set("customerKnowledge", v)} />
          <Field label="발화 모델 (음성 모드)" hint={L.speech}>
            <Select
              value={c.voice.model ?? ""}
              onChange={(e) => {
                const model = e.target.value;
                const voices = voicesForModel(model);
                // 쉬운 설명: 고른 모델이 지금 목소리를 지원하지 않으면 그 모델의 첫 목소리로 바꿉니다.
                set("voice", { ...c.voice, model, voice: voices.includes(c.voice.voice) ? c.voice.voice : voices[0] });
              }}
            >
              {SPEECH_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="목소리">
              <Select value={c.voice.voice} onChange={(e) => set("voice", { ...c.voice, voice: e.target.value })}>
                {voicesForModel(c.voice.model).map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </Select>
            </Field>
            <Field label="목소리 톤">
              <Input value={c.voice.toneInstruction} onChange={(e) => set("voice", { ...c.voice, toneInstruction: e.target.value })} />
            </Field>
          </div>
          <Field label="수강생이 머뭇거릴 때 (음성 모드)" hint="'느긋하게'는 '음…', '그게…'처럼 말끝을 흐리면 최대 8초까지 기다려 줍니다.">
            <Select
              value={c.voice.waitForLearner ?? "patient"}
              onChange={(e) => set("voice", { ...c.voice, waitForLearner: e.target.value as WaitForLearner })}
            >
              {WAIT_FOR_LEARNER.map((w) => (
                <option key={w} value={w}>
                  {WAIT_FOR_LEARNER_LABELS[w]}
                </option>
              ))}
            </Select>
          </Field>
          {/* 쉬운 설명: 시험 기능(2026-12-24). '판단 후 대답'은 OpenAI 실시간 발화 모델에서만 동작합니다. */}
          <Field
            label={L.reply}
            hint={
              speechProviderFor(c.voice.model) === "openai"
                ? "'판단 후 대답'은 상담원 말을 먼저 판단하고 그 감정으로 대답합니다. 더 정확하지만 대답 전에 1~3초 멈춥니다."
                : "지금 고른 발화 모델(GPT-Live·Gemini)은 '바로 대답'으로만 동작합니다."
            }
          >
            <Select
              value={c.voice.replyTiming ?? "instant"}
              onChange={(e) => set("voice", { ...c.voice, replyTiming: e.target.value as ReplyTiming })}
            >
              {REPLY_TIMINGS.map((r) => (
                <option key={r} value={r}>
                  {REPLY_TIMING_LABELS[r]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <CardTitle>대화 전개 규칙</CardTitle>
        <div className="grid gap-4 md:grid-cols-2">
          <Lines label={L.escalate} value={c.dynamics.escalateWhen} onChange={(v) => setD("escalateWhen", v)} />
          <Lines label={L.calm} value={c.dynamics.calmWhen} onChange={(v) => setD("calmWhen", v)} />
          <div>
            <Lines label={L.resolve} value={c.dynamics.resolveWhen} onChange={(v) => setD("resolveWhen", v)} />
            {c.dynamics.resolveWhen.every((s) => !s.trim()) && (
              <p className="mt-1 text-xs text-amber-700">
                {lead ? (
                  <>⚠ {L.resolveWarn}</>
                ) : (
                  <>
                    ⚠ 비어 있으면 AI 고객이 언제 만족하고 끝낼지 판단하기 어려워 대화가 길어질 수 있어요. 고객 입장의 용건(예: &lsquo;변경 일정과 준비
                    사항을 들으면 만족&rsquo;)을 적어 주세요.
                  </>
                )}
              </p>
            )}
          </div>
          {!lead && <Lines label="화가 나서 끊는 조건" value={c.dynamics.hangupWhen} onChange={(v) => setD("hangupWhen", v)} />}
        </div>
      </Card>

      {lead && (
        <Card>
          <CardTitle>평가</CardTitle>
          <p className="text-sm text-slate-600">
            리더십 시나리오는 판도라가 리더십 엑셀 평가표(원온원 코칭 6영역 · 20항목)로 채점해요. 여기서 평가 항목을 따로 적지 않아도 됩니다.
          </p>
        </Card>
      )}

      {!lead && (
      <Card>
        <CardTitle
          right={
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                set("rubric", {
                  ...c.rubric,
                  items: [...c.rubric.items, { id: `r${c.rubric.items.length + 1}`, competency: "language", title: "", description: "", weight: 1 }],
                })
              }
            >
              항목 추가
            </Button>
          }
        >
          평가 루브릭
        </CardTitle>
        <div className="space-y-3">
          {c.rubric.items.map((r, i) => {
            const upd = (patch: Partial<typeof r>) =>
              set("rubric", { ...c.rubric, items: c.rubric.items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className="grid gap-2 rounded-lg border border-slate-200 p-3 md:grid-cols-[160px_1fr_80px_auto]">
                <Select value={r.competency} onChange={(e) => upd({ competency: e.target.value as typeof r.competency })}>
                  {COMPETENCIES.map((x) => (
                    <option key={x} value={x}>
                      {COMPETENCY_LABELS[x]}
                    </option>
                  ))}
                </Select>
                <div className="space-y-2">
                  <Input value={r.title} placeholder="항목명" onChange={(e) => upd({ title: e.target.value })} />
                  <Textarea value={r.description} placeholder="무엇을 보면 잘한 것인지" rows={2} onChange={(e) => upd({ description: e.target.value })} />
                </div>
                <Field label="가중치">
                  <Input type="number" step={0.5} min={0.5} value={r.weight} onChange={(e) => upd({ weight: Number(e.target.value) })} />
                </Field>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => set("rubric", { ...c.rubric, items: c.rubric.items.filter((_, j) => j !== i) })}
                >
                  삭제
                </Button>
              </div>
            );
          })}
        </div>
        <div className="mt-4">
          <Lines
            label="필수 절차 체크리스트 (한 줄에 하나)"
            value={c.rubric.requiredSteps.map((s) => s.label)}
            onChange={(v) => set("rubric", { ...c.rubric, requiredSteps: v.map((label, i) => ({ id: `s${i + 1}`, label })) })}
          />
        </div>
        <div className="mt-4">
          <Lines
            label="고객이 묻지 않아도 꼭 안내해야 할 내용 (한 줄에 하나, 빠뜨리거나 틀리면 감점, 고객은 모름)"
            value={c.rubric.mustInform ?? []}
            onChange={(v) => set("rubric", { ...c.rubric, mustInform: v })}
          />
        </div>
        <div className="mt-4">
          <Field label="연결·이관 기준 (언제 넘겨야 하고, 어떻게 넘기면 좋은지)">
            <Textarea
              value={c.rubric.handoffExpected ?? ""}
              onChange={(e) => set("rubric", { ...c.rubric, handoffExpected: e.target.value })}
              rows={2}
              placeholder="예) 약 복용 등 의학적 판단 질문은 간호사 상담실로 연결. 연결 이유와 대기 시간을 안내하고, 문의 내용을 인계 메모에 남김."
            />
          </Field>
        </div>
      </Card>
      )}

      <Card>
        <CardTitle
          right={
            <Button size="sm" variant="secondary" onClick={() => set("modelAnswers", [...c.modelAnswers, { stage: "", example: "" }])}>
              예시 추가
            </Button>
          }
        >
          모범 응대 예시 (평가에만 사용)
        </CardTitle>
        <div className="space-y-2">
          {c.modelAnswers.map((m, i) => (
            <div key={i} className="grid gap-2 md:grid-cols-[140px_1fr_auto]">
              <Input
                value={m.stage}
                placeholder="단계 (예: 공감)"
                onChange={(e) => set("modelAnswers", c.modelAnswers.map((x, j) => (j === i ? { ...x, stage: e.target.value } : x)))}
              />
              <Textarea
                value={m.example}
                rows={2}
                onChange={(e) => set("modelAnswers", c.modelAnswers.map((x, j) => (j === i ? { ...x, example: e.target.value } : x)))}
              />
              <Button size="sm" variant="ghost" onClick={() => set("modelAnswers", c.modelAnswers.filter((_, j) => j !== i))}>
                삭제
              </Button>
            </div>
          ))}
        </div>
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-2 px-4 py-3">
          <ErrorText>{error}</ErrorText>
          {saved && <span className="text-sm text-emerald-600">{saved}</span>}
          <div className="ml-auto flex flex-wrap gap-2">
            {scenarioId && (
              <>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => router.push(`/admin/scenarios/${scenarioId}/test?mode=text`)}
                >
                  테스트 (텍스트)
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => router.push(`/admin/scenarios/${scenarioId}/test?mode=voice`)}
                >
                  테스트 (음성)
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={async () => {
                    const j = await act(`/api/scenarios/${scenarioId}/duplicate`, "POST");
                    if (j) router.push(`/admin/scenarios/${j.id}`);
                  }}
                >
                  복제
                </Button>
                {status !== "published" ? (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      if (await act(`/api/scenarios/${scenarioId}`, "PATCH", { status: "published" })) router.refresh();
                    }}
                  >
                    공개하기
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={async () => {
                      if (await act(`/api/scenarios/${scenarioId}`, "PATCH", { status: "archived" })) router.refresh();
                    }}
                  >
                    보관하기
                  </Button>
                )}
              </>
            )}
            <Button onClick={save} disabled={busy}>
              {scenarioId ? "새 버전으로 저장" : "만들기"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Lines({ label, value, onChange }: { label: string; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <Field label={label}>
      <Textarea value={value.join("\n")} onChange={(e) => onChange(e.target.value.split("\n"))} rows={Math.max(3, value.length + 1)} />
    </Field>
  );
}
