"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 통화 연결 담당. 마이크를 켜고 OpenAI와 직접 음성을 주고받으며, '고객이 말하는 중' 표시와 실시간 자막을
 *     처리합니다.
 *     수강생 말은 '녹음 → 보내기' 방식입니다: [녹음 시작] 동안만 마이크가 켜지고, [보내기]를 눌러야 고객이 답합니다.
 *     [중단]으로 잠시 멈추고, [다시 녹음]으로 지금까지 녹음한 말을 버릴 수 있습니다(실수로 녹음된 말에 고객이 답하지 않도록).
 * 언제: 음성 모드 대화 화면에 들어오면 자동으로 연결합니다.
 * 리뷰 포인트: 마이크 권한 거부, 연결 끊김 때의 안내 문구를 확인하세요. 기술적인 부분은 개발자 리뷰 대상입니다.
 *         (자동 말 끝 감지는 서버 설정에서 꺼 두었습니다: api/sessions/[id]/voice/route.ts 의 turn_detection: null)
 * =====================
 */
import { useCallback, useEffect, useRef, useState } from "react";

type CallState = "idle" | "connecting" | "connected" | "failed" | "closed";
/** 녹음 상태: off(녹음한 말 없음) / recording(녹음 중) / held(녹음을 멈췄고 아직 안 보냄) */
export type RecState = "off" | "recording" | "held";

/** 이보다 짧게 녹음하면 보내지 않음 (실수로 누른 경우) */
const MIN_RECORD_MS = 400;
/** 녹음을 멈추거나 보낼 때, 마지막 말소리가 서버에 도착하도록 잠깐 더 마이크를 열어 두는 시간 */
const TAIL_MS = 300;

/**
 * OpenAI Realtime WebRTC 통화.
 * 브라우저 ↔ OpenAI 가 직접 음성을 주고받고(지연 최소), 연결 협상(SDP)만 우리 서버를 거친다.
 * 확정된 발화는 서버(사이드밴드)가 DB에 저장하고 실시간 구독으로 화면에 들어온다.
 * 여기서는 말하는 중 표시와 실시간 자막(미확정)만 처리한다.
 */
export function useVoiceCall(sessionId: string, enabled: boolean) {
  const [state, setState] = useState<CallState>("idle");
  const [error, setError] = useState<string | null>(null);
  /** 녹음 조작 안내(예: 너무 짧음). 연결 오류와 달리 '텍스트로 전환'을 띄우지 않음 */
  const [hint, setHint] = useState<string | null>(null);
  const [customerSpeaking, setCustomerSpeaking] = useState(false);
  const [liveCustomer, setLiveCustomer] = useState("");
  const [liveLearner, setLiveLearner] = useState("");
  const [rec, setRec] = useState<RecState>("off");
  /** 지금까지 녹음한 길이(ms). 녹음 중이면 화면에서 recStartedAt 기준으로 더해 보여 줌 */
  const [recordedMs, setRecordedMs] = useState(0);
  const [recStartedAt, setRecStartedAt] = useState<number | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** AI 고객이 답을 만드는 중인지 (녹음 시작 시 고객 말을 멈출지 판단) */
  const aiRespondingRef = useRef(false);

  /** 잠깐 뒤 마이크를 끄는 예약 (그 사이 다시 녹음을 시작하면 취소) */
  const micOffTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setMic = (on: boolean) => micRef.current?.getAudioTracks().forEach((t) => (t.enabled = on));
  const cancelMicOff = () => {
    if (micOffTimer.current) clearTimeout(micOffTimer.current);
    micOffTimer.current = null;
  };
  const micOffLater = (then?: () => void) => {
    cancelMicOff();
    micOffTimer.current = setTimeout(() => {
      micOffTimer.current = null;
      setMic(false);
      then?.();
    }, TAIL_MS);
  };
  /** OpenAI 쪽으로 진행 신호를 보냄 (녹음 비우기·보내기·고객 말 멈추기) */
  const sendEvent = (ev: Record<string, unknown>) => {
    const dc = dcRef.current;
    if (dc && dc.readyState === "open") dc.send(JSON.stringify(ev));
  };

  const disconnect = useCallback(() => {
    cancelMicOff();
    pcRef.current?.getSenders().forEach((s) => s.track?.stop());
    pcRef.current?.close();
    pcRef.current = null;
    dcRef.current = null;
    micRef.current?.getTracks().forEach((t) => t.stop());
    micRef.current = null;
    if (audioRef.current) audioRef.current.srcObject = null;
    aiRespondingRef.current = false;
    setCustomerSpeaking(false);
    setLiveCustomer("");
    setLiveLearner("");
    setRec("off");
    setRecordedMs(0);
    setRecStartedAt(null);
  }, []);

  const connect = useCallback(async () => {
    disconnect();
    setError(null);
    setState("connecting");
    try {
      // 쉬운 설명: 마이크를 켭니다. 메아리·잡음 제거를 켜 둡니다.
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micRef.current = mic;
      // 쉬운 설명: 연결 직후에는 마이크를 꺼 둡니다. [녹음 시작]을 눌러야 켜집니다.
      setMic(false);

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      if (!audioRef.current) {
        audioRef.current = document.createElement("audio");
        audioRef.current.autoplay = true;
      }
      pc.ontrack = (e) => {
        if (audioRef.current) audioRef.current.srcObject = e.streams[0];
      };
      mic.getTracks().forEach((t) => pc.addTrack(t, mic));

      // 쉬운 설명: OpenAI가 보내는 신호(누가 말하는 중인지, 실시간 자막)를 받는 통로입니다.
      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dc.onmessage = (e) => {
        let ev: { type: string; delta?: string };
        try {
          ev = JSON.parse(e.data);
        } catch {
          return;
        }
        switch (ev.type) {
          case "response.created":
            aiRespondingRef.current = true;
            break;
          case "conversation.item.input_audio_transcription.delta":
            setLiveLearner((t) => t + (ev.delta ?? ""));
            break;
          case "conversation.item.input_audio_transcription.completed":
            setLiveLearner("");
            break;
          case "output_audio_buffer.started":
            setCustomerSpeaking(true);
            break;
          case "output_audio_buffer.stopped":
          case "output_audio_buffer.cleared":
            setCustomerSpeaking(false);
            break;
          case "response.output_audio_transcript.delta":
          case "response.audio_transcript.delta":
            setLiveCustomer((t) => t + (ev.delta ?? ""));
            break;
          case "response.output_audio_transcript.done":
          case "response.audio_transcript.done":
          case "response.done":
            if (ev.type === "response.done") aiRespondingRef.current = false;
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
  }, [disconnect, sessionId]);

  // ───── 녹음 조작 ─────
  // 쉬운 설명: [녹음 시작] / [이어서 녹음]. 고객이 말하는 중이면 고객 말을 멈추고(끼어들기) 녹음을 시작합니다.
  //   keep=false 이면 이전에 녹음해 둔 말을 비우고 새로 시작합니다.
  const startRecording = useCallback(
    (keep = false) => {
      if (state !== "connected") return;
      if (aiRespondingRef.current || customerSpeaking) {
        sendEvent({ type: "response.cancel" });
        sendEvent({ type: "output_audio_buffer.clear" });
      }
      if (!keep) {
        sendEvent({ type: "input_audio_buffer.clear" });
        setRecordedMs(0);
      }
      setHint(null);
      cancelMicOff();
      setMic(true);
      setRec("recording");
      setRecStartedAt(Date.now());
    },
    [state, customerSpeaking],
  );

  /** 녹음 중이면 지금까지 녹음한 길이를 더해 둠 */
  const closeSegment = useCallback(() => {
    const total = recordedMs + (recStartedAt ? Date.now() - recStartedAt : 0);
    setRecordedMs(total);
    setRecStartedAt(null);
    return total;
  }, [recordedMs, recStartedAt]);

  // 쉬운 설명: [중단]. 마이크를 끄고, 녹음한 말은 보내지 않은 채 들고 있습니다.
  const stopRecording = useCallback(() => {
    if (rec !== "recording") return;
    closeSegment();
    setRec("held");
    micOffLater();
  }, [rec, closeSegment]);

  // 쉬운 설명: [다시 녹음]. 지금까지 녹음한 말을 버리고 처음부터 다시 녹음합니다.
  const reRecord = useCallback(() => startRecording(false), [startRecording]);

  // 쉬운 설명: [보내기]. 녹음한 말을 고객에게 보내고 답을 요청합니다. 너무 짧으면 보내지 않습니다.
  const sendRecording = useCallback(() => {
    if (rec === "off") return;
    const total = rec === "recording" ? closeSegment() : recordedMs;
    if (total < MIN_RECORD_MS) {
      setHint("녹음이 너무 짧아요. 조금 더 길게 말한 뒤 보내 주세요.");
      return;
    }
    setRec("off");
    setRecordedMs(0);
    const commit = () => {
      sendEvent({ type: "input_audio_buffer.commit" });
      sendEvent({ type: "response.create" });
    };
    // 녹음 중에 바로 보내면 마지막 말소리가 도착하도록 잠깐 기다렸다가 마이크를 끄고 보냅니다.
    if (rec === "recording") micOffLater(commit);
    else commit();
  }, [rec, recordedMs, closeSegment]);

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
    hint,
    customerSpeaking,
    liveCustomer,
    liveLearner,
    rec,
    recordedMs,
    recStartedAt,
    connect,
    disconnect,
    startRecording,
    stopRecording,
    reRecord,
    sendRecording,
  };
}
