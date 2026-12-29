"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 통화 연결 담당. 마이크를 켜고 OpenAI와 직접 음성을 주고받으며, '고객이 말하는 중' 표시와 실시간 자막을
 *     처리합니다.
 *     수강생 말은 '실시간' 방식입니다: 통화가 연결되면 마이크가 바로 켜지고, 말을 멈추면 고객이 알아서 답합니다
 *     (자동 말 끝 감지: api/sessions/[id]/voice/route.ts). 고객이 말하는 도중에 말하면 고객이 말을 멈춥니다(끼어들기).
 *     (2026-12-24) OpenAI 실시간: "네", "아 그러시군요" 같은 맞장구에는 고객이 멈추지 않습니다(OpenAI 자동 멈춤은 꺼 둠).
 *     ① 마이크 소리 크기를 직접 재서, 상담원 목소리가 계속 이어질 때만 고객 목소리를 멈춥니다(OpenAI가 재는 말한 시간은
 *        말 뒤 조용한 시간까지 포함해 "네"도 1.6초로 잡혀서 쓰지 않음). ② 그 전에 말이 끝났어도 글자가 맞장구가 아니면 그때 멈춥니다.
 *     ③ 길게 늘인 맞장구("아 네네~")에 고객 목소리가 멈춰 버렸으면, 글자가 맞장구로 나올 때 고객이 하던 말을 이어 가게 합니다.
 *     대답할지는 상시 서버가 글자를 보고 정합니다(맞장구면 대답 안 함).
 *     [음소거]를 누르면 내 마이크만 꺼져서, 옆 사람과 이야기하거나 설명할 때 고객이 듣지 않습니다.
 *     시나리오 발화 모델이 GPT-Live·Gemini Live 면 liveVoiceClient.ts 로 연결하고, 확정된 말을 서버(voice-turn)로
 *     보내 저장·감정 판단을 합니다(기존 OpenAI 실시간은 상시 서버가 이 일을 함).
 * 언제: 음성 모드 대화 화면에 들어오면 자동으로 연결합니다.
 * 리뷰 포인트: 마이크 권한 거부, 연결 끊김 때의 안내 문구를 확인하세요. 주변 소리에도 고객이 답할 수 있으니
 *         시연·실습 때는 이어폰 마이크와 조용한 곳을 권합니다. 기술적인 부분은 개발자 리뷰 대상입니다.
 * =====================
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { BACKCHANNEL_MAX_MS, backchannelResumeNoteFor, interruptedDirectiveFor, isBackchannel } from "@inhub/shared";
import { connectGemini, connectGptLive, type LiveConnection, type LiveHandlers } from "./liveVoiceClient";

type CallState = "idle" | "connecting" | "connected" | "failed" | "closed";

/**
 * OpenAI Realtime WebRTC 통화.
 * 브라우저 ↔ OpenAI 가 직접 음성을 주고받고(지연 최소), 연결 협상(SDP)만 우리 서버를 거친다.
 * 확정된 발화는 서버(사이드밴드)가 DB에 저장하고 실시간 구독으로 화면에 들어온다.
 * 여기서는 말하는 중 표시, 실시간 자막(미확정), 음소거만 처리한다.
 */
export function useVoiceCall(
  sessionId: string,
  enabled: boolean,
  opts?: {
    /** (2026-12-28) 녹음용: 내 마이크 소리와 AI 고객 소리가 준비되면 알려 줌 */
    onAudio?(streams: { mic: MediaStream; remote: MediaStream }): void;
    /** 시나리오 분야 (리더십이면 AI 구성원에게 보내는 말 끊김·맞장구 안내가 리더십용으로 바뀜, 2026-12-29) */
    domain?: string;
  },
) {
  // 쉬운 설명: 맞장구 때문에 AI 목소리가 잠깐 멈췄을 때 이어서 말하게 하는 안내, 말 끊김 안내 (분야별 문구, prompt.ts)
  const BACKCHANNEL_RESUME_NOTE = backchannelResumeNoteFor(opts?.domain);
  const INTERRUPTED_NOTE = interruptedDirectiveFor(opts?.domain);
  const onAudioRef = useRef(opts?.onAudio);
  onAudioRef.current = opts?.onAudio;
  const [state, setState] = useState<CallState>("idle");
  const [error, setError] = useState<string | null>(null);
  /** 내 마이크를 꺼 둔 상태인지 (음소거) */
  const [muted, setMuted] = useState(false);
  const [customerSpeaking, setCustomerSpeaking] = useState(false);
  /** 수강생이 말하고 있다고 OpenAI가 알아챈 상태 */
  const [learnerSpeaking, setLearnerSpeaking] = useState(false);
  const [liveCustomer, setLiveCustomer] = useState("");
  const [liveLearner, setLiveLearner] = useState("");
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** 새 발화 모델(GPT-Live·Gemini Live) 연결. 기존 OpenAI 실시간이면 null */
  const liveRef = useRef<LiveConnection | null>(null);
  /** 확정된 말을 서버에 한 개씩 차례로 보내기 위한 줄 (순서 보장) */
  const turnChainRef = useRef<Promise<void>>(Promise.resolve());

  /** 연결을 끊을 때마다 1씩 올림. 연결하는 도중에 끊겼는지 알아보는 용도 */
  const genRef = useRef(0);
  /** 마이크 소리 크기를 재는 장치 (OpenAI 실시간 · 맞장구 구분용). 끊을 때 닫음 */
  const levelRef = useRef<{ ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null>(null);

  const disconnect = useCallback(() => {
    genRef.current++;
    liveRef.current?.close();
    liveRef.current = null;
    pcRef.current?.getSenders().forEach((s) => s.track?.stop());
    pcRef.current?.close();
    pcRef.current = null;
    micRef.current?.getTracks().forEach((t) => t.stop());
    micRef.current = null;
    if (levelRef.current) {
      clearInterval(levelRef.current.timer);
      void levelRef.current.ctx.close().catch(() => {});
      levelRef.current = null;
    }
    if (audioRef.current) audioRef.current.srcObject = null;
    setMuted(false);
    setCustomerSpeaking(false);
    setLearnerSpeaking(false);
    setLiveCustomer("");
    setLiveLearner("");
  }, []);

  /**
   * 쉬운 설명: 새 발화 모델 연결. 확정된 말은 서버(voice-turn)로 보내 저장·감정 판단을 하고,
   *   서버가 돌려준 진행 안내(감정 변화·마무리)를 통화 중인 AI 고객에게 전달합니다.
   */
  const connectLive = useCallback(
    async (cfg: { provider: "gpt-live" | "gemini"; gemini?: { url: string; model: string } }) => {
      // 쉬운 설명: 끼어들기 상태. pending = 고객 말 도중에 수강생이 끼어듦(수강생 말 확정 전),
      //   learnerDone = 그 수강생 말이 확정됨 → 다음 고객 말을 서버에 보낼 때 '끼어든 뒤'라고 알려 감정 판단에 반영.
      let interrupt: "none" | "pending" | "learnerDone" = "none";
      // 쉬운 설명: 이번 연결에서 AI 고객에게 마지막으로 건넨(또는 건넬 필요 없던) 피드백 글. 같은 글을 되풀이해 보내지 않으려고 기억합니다.
      let lastFeedback: string | null = null;
      // 쉬운 설명: (GPT-Live) 상시 서버가 옆에 붙어 기록·피드백을 맡으면 true. 이때 브라우저는 말 보내기·쪽지 전달을 하지 않습니다(두 번 저장 방지).
      let serverRecords = false;
      const handlers: LiveHandlers = {
        onServerRecording: (v) => {
          serverRecords = v;
          console.info(v ? "[GPT-Live] 상시 서버가 기록·피드백 담당 (사이드밴드)" : "[GPT-Live] 브라우저 방식으로 기록");
        },
        onInterrupted: () => {
          if (serverRecords || interrupt !== "none") return;
          interrupt = "pending";
          // AI 고객에게 바로 알림 → 다음 답변 첫마디에서 말이 끊긴 것에 반응 (짧은 맞장구면 무시하라고 안내에 있음)
          liveRef.current?.inject(INTERRUPTED_NOTE);
        },
        onAudio: (st) => onAudioRef.current?.(st),
        onConnected: () => setState("connected"),
        onFailed: (msg) => {
          setState("failed");
          setError(msg);
        },
        onClosed: () => setState("closed"),
        onLearnerSpeaking: setLearnerSpeaking,
        onCustomerSpeaking: setCustomerSpeaking,
        onLearnerLive: setLiveLearner,
        onCustomerLive: setLiveCustomer,
        onFinal: (role, content) => {
          if (serverRecords) return;
          if (role === "learner" && interrupt === "pending") interrupt = "learnerDone";
          const afterInterruption = role === "customer" && interrupt === "learnerDone";
          if (afterInterruption) interrupt = "none";
          turnChainRef.current = turnChainRef.current.then(async () => {
            try {
              const res = await fetch(`/api/sessions/${sessionId}/voice-turn`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ role, content, afterInterruption }),
              });
              const j = (await res.json().catch(() => ({}))) as {
                feedback?: string[];
                shouldSend?: boolean;
                turnNote?: string;
                behaviors?: string[];
                emotion?: number;
                reason?: string;
                error?: string;
              };
              if (!res.ok) return console.warn("voice-turn failed", j.error);
              if (!j.feedback) return;
              // 쉬운 설명: 시험 확인용 기록 (개발자 도구 Console). 판단 AI가 본 감정·잘한 행동·근거.
              console.info("[AI 고객 피드백] 감정", j.emotion, "잘한 행동", j.behaviors, "근거", j.reason);
              // 쉬운 설명: 지난번에 보낸 피드백과 글이 달라졌을 때만 보냅니다(첫 판단은 서버의 shouldSend 를 따름).
              //   좋은 응대 안내가 빠진 경우도 '달라짐'이라 다시 보내서, 지난 '방금 사과했어요' 안내가 남지 않게 합니다.
              const key = j.feedback.join("\n\n");
              const changed = lastFeedback === null ? Boolean(j.shouldSend) : key !== lastFeedback;
              lastFeedback = key;
              if (changed) for (const d of j.feedback) liveRef.current?.inject(d);
              // 쉬운 설명: 다음 대답 한 번에만 해당하는 쪽지(끊기 전 경고·끊는 말·상담원의 좋은 응대)는 있으면 매번, 맨 마지막에 보냅니다.
              //   AI 고객은 가까이 있는 안내를 더 잘 따르므로 대답 바로 앞에 놓이게 합니다.
              if (j.turnNote) liveRef.current?.inject(j.turnNote);
            } catch (e) {
              console.warn("voice-turn error", e);
            }
          });
        },
      };
      const gen = genRef.current;
      let conn: LiveConnection;
      if (cfg.provider === "gemini") {
        if (!cfg.gemini) throw new Error("Gemini Live 연결 정보를 받지 못했습니다.");
        conn = await connectGemini(cfg.gemini, handlers);
      } else {
        conn = await connectGptLive(sessionId, handlers);
      }
      // 쉬운 설명: 연결하는 사이에 화면을 떠났거나 다시 연결을 눌렀으면, 방금 만든 연결은 바로 닫습니다.
      if (gen !== genRef.current) return conn.close();
      liveRef.current = conn;
    },
    [sessionId],
  );

  const connect = useCallback(async () => {
    disconnect();
    setError(null);
    setState("connecting");
    try {
      // 쉬운 설명: 먼저 이 시나리오의 발화 모델 연결 방식을 서버에 묻습니다.
      //   서버가 이 기능을 모르는 옛 버전이면(405 등) 기존 OpenAI 방식으로 연결합니다.
      const r = await fetch(`/api/sessions/${sessionId}/voice`);
      let cfg: { provider: string; gemini?: { url: string; model: string } } = { provider: "openai" };
      if (r.ok) cfg = await r.json();
      else if (r.status !== 404 && r.status !== 405) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? "음성 연결 준비에 실패했습니다.");
      }
      if (cfg.provider === "gpt-live" || cfg.provider === "gemini") {
        await connectLive({ provider: cfg.provider, gemini: cfg.gemini });
        return;
      }

      // ───── 기존 OpenAI 실시간 방식 (아래는 바뀌지 않음) ─────
      // 쉬운 설명: 마이크를 켭니다. 메아리·잡음 제거를 켜 둡니다. 연결되면 바로 말할 수 있습니다.
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micRef.current = mic;

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      if (!audioRef.current) {
        audioRef.current = document.createElement("audio");
        audioRef.current.autoplay = true;
      }
      pc.ontrack = (e) => {
        if (audioRef.current) audioRef.current.srcObject = e.streams[0];
        onAudioRef.current?.({ mic, remote: e.streams[0] });
      };
      mic.getTracks().forEach((t) => pc.addTrack(t, mic));

      // 쉬운 설명: OpenAI가 보내는 신호(누가 말하는 중인지, 실시간 자막)를 받는 통로입니다.
      const dc = pc.createDataChannel("oai-events");
      // 쉬운 설명: 맞장구 구분용. 고객 목소리가 나오는 중/대답을 만드는 중인지, 상담원 목소리가 계속 이어지는지 봅니다.
      let customerAudio = false;
      let customerResponding = false;
      /** 고객 말 도중에 시작된 상담원 말(OpenAI 항목 번호). 글자가 나오면 맞장구인지 확인 */
      const overlapItems = new Set<string>();
      /** 고객 목소리를 멈추게 만든 상담원 말(항목 번호). 글자가 맞장구로 나오면 고객이 하던 말을 이어 가게 함 */
      const cutItems = new Set<string>();
      const cutCustomer = (itemId?: string) => {
        if (dc.readyState !== "open" || !(customerAudio || customerResponding)) return;
        dc.send(JSON.stringify({ type: "response.cancel" }));
        dc.send(JSON.stringify({ type: "output_audio_buffer.clear" }));
        if (itemId) cutItems.add(itemId);
      };
      // 쉬운 설명: 마이크 소리 크기 재기. 50ms마다 재서, 조용할 때의 소리로 '잡음 수준'을 익히고 그보다 확실히 크면 '말하는 중'.
      //   소리 장치를 못 쓰면(브라우저가 막음) 예전처럼 시간으로만 판단합니다.
      let level = 0;
      let noiseFloor = 0.003;
      let watching: { voicedMs: number; silentMs: number; itemId?: string } | null = null;
      try {
        const ctx = new AudioContext();
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(mic).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const timer = setInterval(() => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          level = Math.sqrt(sum / buf.length);
          const voiced = level > Math.max(0.01, noiseFloor * 3);
          if (!watching) {
            if (!voiced) noiseFloor = noiseFloor * 0.95 + level * 0.05;
            return;
          }
          // 상담원 목소리가 BACKCHANNEL_MAX_MS 넘게 이어지면 진짜 끼어들기 → 고객 목소리를 멈춤.
          //   0.3초 넘게 조용하면 짧은 말(맞장구)로 보고 그만 잼(대답할지는 글자를 보고 상시 서버가 정함).
          if (voiced) {
            watching.voicedMs += 50;
            watching.silentMs = 0;
          } else watching.silentMs += 50;
          if (watching.voicedMs >= BACKCHANNEL_MAX_MS) {
            const itemId = watching.itemId;
            watching = null;
            cutCustomer(itemId);
          } else if (watching.silentMs >= 300) watching = null;
        }, 50);
        levelRef.current = { ctx, timer };
      } catch {
        levelRef.current = null;
      }
      let cutTimer: ReturnType<typeof setTimeout> | null = null;
      const stopCutTimer = () => {
        if (cutTimer) clearTimeout(cutTimer);
        cutTimer = null;
      };
      dc.onmessage = (e) => {
        let ev: { type: string; delta?: string };
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }
        switch (ev.type) {
          case "input_audio_buffer.speech_started": {
            setLearnerSpeaking(true);
            setLiveLearner("");
            // 쉬운 설명: 고객이 말하는 중에 상담원이 말을 시작했으면, 상담원 목소리가 계속 이어질 때만 고객 목소리를 멈춥니다.
            //   금방 그치면 맞장구로 보고 고객은 하던 말을 계속합니다.
            stopCutTimer();
            const itemId = (ev as { item_id?: string }).item_id;
            if (customerAudio || customerResponding) {
              if (itemId) overlapItems.add(itemId);
              if (levelRef.current?.ctx.state === "running") {
                watching = { voicedMs: 0, silentMs: 0, itemId };
              } else {
                // 소리 크기를 못 재면 시간으로: 말이 끝났다는 신호 없이 1.5초가 지나면 멈춤
                cutTimer = setTimeout(() => {
                  cutTimer = null;
                  cutCustomer(itemId);
                }, 1500);
              }
            }
            break;
          }
          case "input_audio_buffer.speech_stopped":
            setLearnerSpeaking(false);
            stopCutTimer();
            watching = null;
            break;
          case "response.created":
            customerResponding = true;
            break;
          case "conversation.item.input_audio_transcription.delta":
            setLiveLearner((t) => t + (ev.delta ?? ""));
            break;
          case "conversation.item.input_audio_transcription.completed": {
            setLiveLearner("");
            // 쉬운 설명: 고객 말 도중의 짧은 말이 글자로 나왔는데 맞장구가 아니면(예: "잠시만요") 그때 고객 목소리를 멈춥니다.
            const c = ev as { item_id?: string; transcript?: string };
            const wasCut = !!c.item_id && cutItems.delete(c.item_id);
            if (c.item_id && overlapItems.delete(c.item_id) && c.transcript?.trim()) {
              if (!isBackchannel(c.transcript)) cutCustomer();
              else if (wasCut && dc.readyState === "open") {
                // 쉬운 설명: 길게 늘인 맞장구("아 네네~")에 고객 목소리가 멈춰 버렸으면, 고객이 하던 말을 이어 가게 합니다
                //   (12/24 시험: 멈춘 채 조용해져서 상담원이 다음 말을 해야 했음). 상시 서버는 맞장구에는 대답 신호를 안 보내므로 여기서 보냄.
                dc.send(JSON.stringify({
                  type: "conversation.item.create",
                  item: { type: "message", role: "system", content: [{ type: "input_text", text: BACKCHANNEL_RESUME_NOTE }] },
                }));
                dc.send(JSON.stringify({ type: "response.create" }));
              }
            }
            break;
          }
          case "output_audio_buffer.started":
            customerAudio = true;
            setCustomerSpeaking(true);
            break;
          case "output_audio_buffer.stopped":
          case "output_audio_buffer.cleared":
            customerAudio = false;
            setCustomerSpeaking(false);
            break;
          case "response.output_audio_transcript.delta":
          case "response.audio_transcript.delta":
            setLiveCustomer((t) => t + (ev.delta ?? ""));
            break;
          case "response.output_audio_transcript.done":
          case "response.audio_transcript.done":
            setLiveCustomer("");
            break;
          case "response.done":
            customerResponding = false;
            setLiveCustomer("");
            break;
          case "error":
            console.warn("realtime error", ev);
            break;
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") setState("connected");
        if (pc.connectionState === "failed") {
          setState("failed");
          setError("음성 연결이 끊겼습니다. 다시 연결해 주세요.");
        }
        if (pc.connectionState === "closed" || pc.connectionState === "disconnected") setState("closed");
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      // 쉬운 설명: 연결 요청서를 우리 서버에 보내면, 서버가 OpenAI와 연결해 답장을 돌려줍니다.
      const res = await fetch(`/api/sessions/${sessionId}/voice`, {
        method: "POST",
        headers: { "Content-Type": "application/sdp" },
        body: offer.sdp,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? "음성 연결에 실패했습니다.");
      }
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    } catch (err) {
      disconnect();
      setState("failed");
      setError(
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "마이크 권한이 필요합니다. 주소창의 마이크 아이콘에서 허용해 주세요."
          : err instanceof Error
            ? err.message
            : "음성 연결에 실패했습니다.",
      );
    }
  }, [disconnect, sessionId, connectLive]);

  // 쉬운 설명: [음소거] / [음소거 해제]. 내 마이크만 끄고 켭니다. 고객 목소리는 계속 들립니다.
  const toggleMute = useCallback(() => {
    const next = !muted;
    micRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    liveRef.current?.setMuted(next);
    setMuted(next);
    if (next) setLearnerSpeaking(false);
  }, [muted]);

  // 페이지 진입 시 자동 연결, 떠날 때 정리
  useEffect(() => {
    if (!enabled) return;
    void connect();
    return () => disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return {
    state,
    error,
    muted,
    customerSpeaking,
    learnerSpeaking,
    liveCustomer,
    liveLearner,
    connect,
    disconnect,
    toggleMute,
  };
}
