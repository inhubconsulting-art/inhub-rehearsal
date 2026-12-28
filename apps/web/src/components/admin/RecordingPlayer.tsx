"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: (관리자만) 녹음 다시 듣기(2026-12-28).
 *   - 대화 전체: 상담원 목소리와 고객 목소리를 하나로 합쳐 실제 통화처럼 들려줍니다(따로 듣기는 두지 않음).
 *   [녹음 불러오기]를 누르면 보관함의 10초 조각들을 이어 붙이고, 브라우저에서 소리를 다시 만들어(16kHz WAV)
 *   전체 길이가 보이고 원하는 곳으로 넘겨 들을 수 있게 합니다. (평소 목소리 3문장은 판도라 분석용이라 여기서는 보여 주지 않음)
 * 언제: 녹음이 켜진 상담의 리포트 화면(관리자가 볼 때만).
 * 리뷰 포인트: 두 목소리는 같은 순간에 녹음을 시작하므로 앞을 맞춰 겹치면 실제 통화 순서와 같습니다.
 *   소리를 다시 만들지 못하는 브라우저(일부 사파리)에서는 크롬에서 열어 달라고 안내합니다.
 * =====================
 */
import { useEffect, useState } from "react";
import { Button, Card, CardTitle } from "@/components/ui";

const RATE = 16000;

/** 소리 조각들 → 하나의 소리(여러 개면 겹쳐 섞음) → WAV */
async function renderWav(blobs: Blob[]): Promise<Blob> {
  const AC = window.AudioContext;
  const ctx = new AC();
  try {
    const decoded = await Promise.all(blobs.map(async (b) => ctx.decodeAudioData(await b.arrayBuffer())));
    const seconds = Math.max(...decoded.map((d) => d.duration));
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * RATE)), RATE);
    for (const d of decoded) {
      const src = off.createBufferSource();
      src.buffer = d;
      src.connect(off.destination);
      src.start(0);
    }
    const out = await off.startRendering();
    return toWav(out.getChannelData(0), RATE);
  } finally {
    void ctx.close();
  }
}

function toWav(samples: Float32Array, rate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

interface Loaded {
  both: string;
}

export function RecordingPlayer({ sessionId }: { sessionId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      if (loaded?.both) URL.revokeObjectURL(loaded.both);
    },
    [loaded],
  );

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/recording`);
      const j = (await res.json()) as { learner?: string[]; customer?: string[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? "녹음을 불러오지 못했습니다.");
      // 쉬운 설명: 10초 조각을 순서대로 이어 붙이면 그 목소리의 녹음 파일 하나가 됨
      const join = async (urls?: string[]) => {
        if (!urls?.length) return null;
        const parts = await Promise.all(urls.map((u) => fetch(u).then((r) => r.blob())));
        return new Blob(parts, { type: parts[0]?.type || "audio/webm" });
      };
      const [learner, customer] = await Promise.all([join(j.learner), join(j.customer)]);
      if (!learner && !customer) throw new Error("이 상담에는 저장된 통화 녹음이 없어요.");
      const sources = [learner, customer].filter((b): b is Blob => Boolean(b));
      let wav: Blob;
      try {
        wav = await renderWav(sources);
      } catch {
        throw new Error("이 브라우저에서는 두 목소리를 합치지 못했어요. 크롬에서 열어 주세요.");
      }
      setLoaded({ both: URL.createObjectURL(wav) });
    } catch (e) {
      setError(e instanceof Error ? e.message : "녹음을 불러오지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="no-print">
      <CardTitle
        right={
          !loaded && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void load()}>
              {busy ? "불러오는 중…" : "녹음 불러오기"}
            </Button>
          )
        }
      >
        녹음 다시 듣기 <span className="text-xs font-normal text-slate-500">· 관리자만 보여요</span>
      </CardTitle>
      {busy && <p className="text-sm text-slate-500">녹음 조각을 모아 대화 전체로 합치고 있어요. 통화 길이에 따라 몇 초 걸려요.</p>}
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {loaded && (
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-700">대화 전체 (상담원 + 고객)</p>
          <audio controls preload="metadata" src={loaded.both} className="w-full" aria-label="대화 전체 녹음" />
        </div>
      )}
    </Card>
  );
}
