"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 새 발화 모델 두 가지(OpenAI GPT-Live, Google Gemini Live)와 브라우저가 직접 음성을 주고받는 부분.
 *     - GPT-Live: 기존 OpenAI 실시간과 같은 WebRTC 연결이지만, 주고받는 신호 이름이 다릅니다.
 *     - Gemini Live: 웹소켓으로 연결하고, 마이크 소리를 직접 잘라 보내고, 받은 소리를 직접 재생합니다.
 *     두 모델 모두 '한 사람의 말이 끝났다'는 신호가 따로 없어서, 말하는 사람이 바뀌는 순간(또는 잠시 조용해진 순간)을
 *     말 한 마디의 끝으로 봅니다. 끝난 말은 useVoiceCall 이 서버(voice-turn)로 보내 저장·감정 판단을 합니다.
 * 언제: 시나리오의 발화 모델이 GPT-Live 또는 Gemini Live 인 음성 대화에서. (기존 OpenAI 실시간은 이 파일을 안 씀)
 * 리뷰 포인트: 말 끝을 정하는 기준 시간(조용해진 뒤 몇 초)과, AI 고객에게 진행 안내를 전하는 방식을 확인하세요.
 *         Gemini 는 스피커 소리가 마이크로 다시 들어가면 고객이 자기 말에 끊길 수 있어 이어폰을 권합니다.
 * =====================
 */

export interface LiveHandlers {
  onConnected(): void;
  onFailed(message: string): void;
  onClosed(): void;
  onLearnerSpeaking(v: boolean): void;
  onCustomerSpeaking(v: boolean): void;
  /** 지금까지 들린 수강생 말(미확정 자막) */
  onLearnerLive(text: string): void;
  /** 지금까지 들린 고객 말(미확정 자막) */
  onCustomerLive(text: string): void;
  /** 확정된 말 한 마디 */
  onFinal(role: "learner" | "customer", text: string): void;
  /** 고객이 말하는 도중에 수강생이 끼어듦 (감정 판단·AI 고객 반응에 씀) */
  onInterrupted(): void;
}

export interface LiveConnection {
  close(): void;
  setMuted(muted: boolean): void;
  /** 통화 중인 AI 고객에게 진행 안내(감정 변화·마무리)를 전달. 고객이 소리 내어 읽지 않음 */
  inject(text: string): void;
}

/**
 * 말 한 마디씩 모으는 도우미.
 * 쉬운 설명: 고객이 말하기 시작하면 수강생 말이 끝난 것으로 봅니다. 다만 수강생 자막이 조금 늦게 도착할 수 있어서
 *   0.8초 동안은 늦게 온 자막도 수강생 말에 붙인 뒤 확정합니다. 그 뒤에 수강생 자막이 오면 '끼어들기'로 보고
 *   고객 말을 거기서 끊어 확정합니다. 저장 순서는 항상 수강생 → 고객 순서가 되게 맞춥니다.
 */
const LATE_LEARNER_MS = 800;
function createTurnBuffer(h: LiveHandlers, customerIdleMs: number) {
  let learner = "";
  let customer = "";
  let speakingTimer: ReturnType<typeof setTimeout> | null = null;
  let learnerFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let customerTimer: ReturnType<typeof setTimeout> | null = null;
  const flushLearner = () => {
    if (learnerFlushTimer) clearTimeout(learnerFlushTimer);
    learnerFlushTimer = null;
    const t = learner.trim();
    learner = "";
    h.onLearnerLive("");
    h.onLearnerSpeaking(false);
    if (t) h.onFinal("learner", t);
  };
  const flushCustomer = () => {
    if (learnerFlushTimer) flushLearner(); // 순서 맞춤: 수강생 말을 먼저 확정
    if (customerTimer) clearTimeout(customerTimer);
    customerTimer = null;
    const t = customer.trim();
    customer = "";
    h.onCustomerLive("");
    if (t) h.onFinal("customer", t);
  };
  /** 고객이 말하기 시작함 → 잠시 뒤 수강생 말 확정 */
  const customerStarted = () => {
    if (learner.trim() && !learnerFlushTimer) learnerFlushTimer = setTimeout(flushLearner, LATE_LEARNER_MS);
  };
  return {
    learnerDelta(d: string) {
      // 늦게 도착한 자막이 아니라면, 고객이 말하는 중에 수강생이 말한 것 = 끼어들기 → 알리고, 고객 말을 여기서 확정
      if (!learnerFlushTimer && customer.trim()) {
        h.onInterrupted();
        flushCustomer();
      }
      learner += d;
      h.onLearnerLive(learner);
      h.onLearnerSpeaking(true);
      if (speakingTimer) clearTimeout(speakingTimer);
      speakingTimer = setTimeout(() => h.onLearnerSpeaking(false), 1000);
    },
    customerDelta(d: string) {
      customerStarted();
      customer += d;
      h.onCustomerLive(customer);
      if (customerTimer) clearTimeout(customerTimer);
      if (customerIdleMs > 0) customerTimer = setTimeout(flushCustomer, customerIdleMs);
    },
    customerStarted,
    flushCustomer,
    flushAll() {
      if (speakingTimer) clearTimeout(speakingTimer);
      if (learner.trim() && customer.trim() && !learnerFlushTimer) {
        // 고객 말이 끊긴 뒤 수강생이 말하던 중 → 고객 먼저
        flushCustomer();
        flushLearner();
      } else {
        flushLearner();
        flushCustomer();
      }
    },
  };
}

// ───────────────────────── OpenAI GPT-Live (WebRTC) ─────────────────────────

export async function connectGptLive(sessionId: string, h: LiveHandlers): Promise<LiveConnection> {
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const pc = new RTCPeerConnection();
  const audio = document.createElement("audio");
  audio.autoplay = true;
  pc.ontrack = (e) => {
    audio.srcObject = e.streams[0];
  };
  mic.getTracks().forEach((t) => pc.addTrack(t, mic));

  // 쉬운 설명: GPT-Live 자막에는 '말 끝' 신호가 없어서, 고객 자막이 1.5초 동안 안 오면 고객 말이 끝난 것으로 봅니다.
  const buf = createTurnBuffer(h, 1500);
  let customerQuiet: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const dc = pc.createDataChannel("oai-events");
  dc.onmessage = (e) => {
    let ev: { type: string; delta?: string; error?: unknown };
    try {
      ev = JSON.parse(e.data);
    } catch {
      return;
    }
    switch (ev.type) {
      case "session.input_transcript.delta":
        buf.learnerDelta(ev.delta ?? "");
        break;
      case "session.output_transcript.delta":
        buf.customerDelta(ev.delta ?? "");
        h.onCustomerSpeaking(true);
        if (customerQuiet) clearTimeout(customerQuiet);
        customerQuiet = setTimeout(() => h.onCustomerSpeaking(false), 1500);
        break;
      case "session.closed":
        buf.flushAll();
        if (!closed) h.onClosed();
        break;
      case "error":
        console.warn("gpt-live error", ev);
        break;
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") h.onConnected();
    if (pc.connectionState === "failed") h.onFailed("음성 연결이 끊겼습니다. 다시 연결해 주세요.");
    if ((pc.connectionState === "closed" || pc.connectionState === "disconnected") && !closed) h.onClosed();
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const res = await fetch(`/api/sessions/${sessionId}/voice`, {
    method: "POST",
    headers: { "Content-Type": "application/sdp" },
    body: offer.sdp,
  });
  if (!res.ok) {
    pc.close();
    mic.getTracks().forEach((t) => t.stop());
    const j = await res.json().catch(() => ({}));
    throw new Error(j.error ?? "음성 연결에 실패했습니다.");
  }
  await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });

  return {
    close() {
      if (closed) return;
      closed = true;
      buf.flushAll();
      try {
        if (dc.readyState === "open") dc.send(JSON.stringify({ type: "session.close" }));
      } catch {}
      // 끝내기 신호가 전달될 시간을 잠깐 준 뒤 연결을 닫습니다.
      setTimeout(() => {
        pc.getSenders().forEach((s) => s.track?.stop());
        pc.close();
      }, 300);
      mic.getTracks().forEach((t) => t.stop());
      audio.srcObject = null;
    },
    setMuted(m) {
      mic.getAudioTracks().forEach((t) => (t.enabled = !m));
    },
    inject(text) {
      if (dc.readyState !== "open") return;
      dc.send(JSON.stringify({ type: "session.instructions.append", content: text }));
    },
  };
}

// ───────────────────────── Google Gemini Live (WebSocket) ─────────────────────────

/** 마이크 소리를 잘라서 넘겨 주는 작은 오디오 처리기 (브라우저 안에서 실행) */
const MIC_WORKLET = `
class MicTap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("mic-tap", MicTap);
`;

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function connectGemini(
  cfg: { url: string; model: string },
  h: LiveHandlers,
): Promise<LiveConnection> {
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  // 쉬운 설명: Gemini 는 16kHz 소리를 받고 24kHz 소리를 보냅니다. 각각 맞는 오디오 장치를 만듭니다.
  const inCtx = new AudioContext({ sampleRate: 16000 });
  const outCtx = new AudioContext({ sampleRate: 24000 });
  // 자동 재생이 막혀 있으면 화면을 한 번 누를 때 소리가 나오게 합니다.
  const resume = () => {
    void inCtx.resume();
    void outCtx.resume();
  };
  resume();
  document.addEventListener("pointerdown", resume);

  const workletUrl = URL.createObjectURL(new Blob([MIC_WORKLET], { type: "application/javascript" }));
  await inCtx.audioWorklet.addModule(workletUrl);
  URL.revokeObjectURL(workletUrl);
  const src = inCtx.createMediaStreamSource(mic);
  const tap = new AudioWorkletNode(inCtx, "mic-tap");
  src.connect(tap);

  const ws = new WebSocket(cfg.url);
  const send = (o: unknown) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o));
  };

  // 쉬운 설명: Gemini 는 '고객 말 끝(turnComplete)' 신호가 있어서 시간으로 자르지 않습니다.
  const buf = createTurnBuffer(h, 0);
  let muted = false;
  let ready = false;
  let closed = false;

  // 마이크 소리: 0.1초(1600개)씩 모아 16비트로 바꿔 보냄. 음소거 중에는 무음을 보내 연결이 끊기지 않게 함
  let pending = new Int16Array(1600);
  let filled = 0;
  tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (!ready) return;
    const f = e.data;
    for (let i = 0; i < f.length; i++) {
      const v = muted ? 0 : Math.max(-1, Math.min(1, f[i]));
      pending[filled++] = v < 0 ? v * 0x8000 : v * 0x7fff;
      if (filled === pending.length) {
        send({ realtimeInput: { audio: { data: toBase64(new Uint8Array(pending.buffer)), mimeType: "audio/pcm;rate=16000" } } });
        pending = new Int16Array(1600);
        filled = 0;
      }
    }
  };

  // 고객 목소리 재생: 받은 조각을 이어 붙여 차례로 재생, 수강생이 끼어들면(interrupted) 바로 멈춤
  let playAt = 0;
  const playing = new Set<AudioBufferSourceNode>();
  const stopPlayback = () => {
    playing.forEach((s) => {
      try {
        s.stop();
      } catch {}
    });
    playing.clear();
    playAt = 0;
    h.onCustomerSpeaking(false);
  };
  const playChunk = (b64: string) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
    const ab = outCtx.createBuffer(1, pcm.length, 24000);
    const ch = ab.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
    const node = outCtx.createBufferSource();
    node.buffer = ab;
    node.connect(outCtx.destination);
    const at = Math.max(playAt, outCtx.currentTime + 0.02);
    node.start(at);
    playAt = at + ab.duration;
    playing.add(node);
    h.onCustomerSpeaking(true);
    node.onended = () => {
      playing.delete(node);
      if (playing.size === 0) h.onCustomerSpeaking(false);
    };
  };

  const opened = new Promise<void>((resolve, reject) => {
    ws.onopen = () => send({ setup: { model: cfg.model } });
    ws.onerror = () => reject(new Error("Gemini Live 연결에 실패했습니다."));
    ws.onmessage = async (e) => {
      const raw = typeof e.data === "string" ? e.data : await (e.data as Blob).text();
      let m: {
        setupComplete?: unknown;
        serverContent?: {
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] };
          turnComplete?: boolean;
          interrupted?: boolean;
        };
      };
      try {
        m = JSON.parse(raw);
      } catch {
        return;
      }
      if (m.setupComplete) {
        ready = true;
        h.onConnected();
        resolve();
        return;
      }
      const sc = m.serverContent;
      if (!sc) return;
      if (sc.inputTranscription?.text) buf.learnerDelta(sc.inputTranscription.text);
      if (sc.interrupted) {
        h.onInterrupted();
        stopPlayback();
        buf.flushCustomer();
      }
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && p.inlineData.mimeType?.startsWith("audio/")) {
          buf.customerStarted();
          playChunk(p.inlineData.data);
        }
      }
      if (sc.outputTranscription?.text) buf.customerDelta(sc.outputTranscription.text);
      if (sc.turnComplete) buf.flushCustomer();
    };
    ws.onclose = (e) => {
      buf.flushAll();
      if (closed) return;
      if (!ready) reject(new Error(`Gemini Live 연결이 거절되었습니다 (${e.code} ${e.reason || ""}).`));
      else if (e.code === 1000) h.onClosed();
      // 1011 = Google 쪽이 붐빔 (12/14 시험에서도 있었음)
      else h.onFailed(e.code === 1011 ? "Gemini 서버가 붐벼 연결이 끊겼습니다. 다시 연결해 주세요." : `음성 연결이 끊겼습니다 (${e.code}). 다시 연결해 주세요.`);
    };
  });

  const cleanup = () => {
    closed = true;
    document.removeEventListener("pointerdown", resume);
    stopPlayback();
    tap.port.onmessage = null;
    src.disconnect();
    mic.getTracks().forEach((t) => t.stop());
    void inCtx.close();
    void outCtx.close();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000);
  };

  try {
    await opened;
  } catch (err) {
    cleanup();
    throw err;
  }

  return {
    close() {
      if (closed) return;
      buf.flushAll();
      cleanup();
    },
    setMuted(v) {
      muted = v;
    },
    inject(text) {
      // 쉬운 설명: '상담원 말이 아닌 진행 안내'라고 표시해 대화 기록에 끼워 넣습니다. 대답을 새로 시키지는 않습니다.
      send({
        clientContent: {
          turns: [{ role: "user", parts: [{ text: `[진행 안내 — 상담원의 말이 아닙니다. 소리 내어 읽지 말고 다음 대답부터 반영하세요]\n${text}` }] }],
          turnComplete: false,
        },
      });
    },
  };
}
