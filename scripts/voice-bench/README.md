# 음성 AI 고객 시험 도구 (`npm run voicebench`)

같은 시나리오와 같은 상담사 녹음으로 음성 AI 업체를 시험해 **속도(첫 소리까지 시간)와 비용**을 비교하는 도구입니다.
앱 코드와 DB는 건드리지 않습니다.

## 무엇을 재나요?
- 상담사 대사 3개(`lines.json`)로 짧은 통화를 한 번 합니다.
- 턴마다 **상담사가 [보내기]를 누른 순간 → AI 고객의 첫 소리가 도착한 순간**까지 시간을 잽니다(실서비스의 '녹음 후 보내기'와 같은 방식).
- 업체가 알려 준 사용량으로 통화 1회 비용을 계산합니다.

## 방식
| 이름 | 지시문 | 보는 것 |
|---|---|---|
| `basic` (1-A) | "전화로 통화하는 고객, 한국어로 짧게" 한 줄 | 모델 자체의 속도·비용·목소리 |
| `persona` (1-B) | 실서비스와 똑같은 AI 고객 지시문 (`scenario.json` 시나리오) | 실제 서비스 조건의 속도·비용·말투 |

## 실행 (저장소 맨 위 폴더에서)
`.env` 에 업체 키가 필요합니다: OpenAI 는 `OPENAI_API_KEY`, Gemini 는 `GEMINI_API_KEY`.

```bash
npm run voicebench                              # OpenAI, basic·persona 각 1회
npm run voicebench -- --repeat 5                # 각 5회
npm run voicebench -- --variant persona         # persona 만
npm run voicebench -- --provider gemini         # Gemini (기본 모델 gemini-4-live, 목소리 Kore)
npm run voicebench -- --provider gemini --model gemini-3.1-flash-live-preview
npm run voicebench -- --provider gemini --voice Aoede   # 목소리 바꾸기
npm run voicebench -- --provider cascade        # 조립형 (아래 설명)
npm run voicebench -- --provider cascade --reasoning minimal   # 두뇌 사고량 바꾸기
```

### 조립형 (`--provider cascade`)
상담사 녹음 → ① 받아쓰기(OpenAI `gpt-4o-mini-transcribe`) → ② 두뇌(OpenAI `gpt-5-mini`, 실서비스 글자 대화와 같은 방식) → ③ 목소리(ElevenLabs `eleven_flash_v2_5`).
- 키: `OPENAI_API_KEY`, `ELEVENLABS_API_KEY` 둘 다 필요합니다.
- 두뇌가 첫 문장을 다 쓰는 즉시 목소리로 넘깁니다. 결과 표에 단계별 시간(받아쓰기 끝 / 첫 문장 완성 / 첫 소리)이 따로 나옵니다.
- 목소리는 무료 플랜에서 쓸 수 있는 기본 목소리 Sarah(영어 목소리라 한국어는 외국인 억양)입니다. 속도 측정용이에요.
- `붙여넣기용-대사.txt`: AI 고객 대사 모음. 웹사이트에 붙여 넣어 한국어 목소리로 들어 볼 때 씁니다.
- `--reasoning`: 없으면 실서비스처럼 `.env` 의 `OPENAI_REASONING_EFFORT` 를 따르고, 그것도 없으면 모델 기본값입니다.

- 처음 실행하면 맥 기본 음성(Yuna)으로 상담사 녹음 파일을 `input/` 에 만듭니다. 대사를 고쳤으면 `input/` 폴더를 지우고 다시 실행하세요.
- 결과는 `voice-bench-results/날짜시각/` 에 저장됩니다 (GitHub 에 올라가지 않음).
  - `결과.md`: 요약 표 + 통화별 자세히(AI 고객이 한 말 포함)
  - `*.wav`: AI 고객 답 음성. 직접 들어 보고 말투·품질을 비교하세요.
- 모델은 `.env` 의 `OPENAI_REALTIME_MODEL` (없으면 실서비스 기본값 `gpt-realtime-2.1-mini`).

## 실서비스와 다른 점
- 실서비스는 브라우저 ↔ OpenAI 가 WebRTC 로, 이 도구는 노트북 ↔ OpenAI 가 WebSocket 으로 연결합니다. 모델·지시문·설정은 같습니다.
- 감정 변화(통화 중 감정 지시 추가)와 종료 규칙은 재현하지 않습니다. 시작 감정 지시만 넣습니다.
