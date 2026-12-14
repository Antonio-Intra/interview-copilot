import { MAX_TRANSCRIBE_BYTES, type SessionLanguage } from '../../../shared/types.ts';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isWebSpeechSupported(): boolean {
  return typeof window !== 'undefined' && getSpeechRecognitionCtor() !== null;
}

/**
 * Downsamples mono float PCM [-1, 1] from inputSampleRate to 16000 Hz using box averaging.
 */
export function downsampleTo16k(
  samples: Float32Array,
  inputSampleRate: number,
): Float32Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate || samples.length === 0) {
    return samples;
  }
  if (inputSampleRate < targetRate) {
    // Simple linear interpolation if input rate is lower than 16kHz
    const ratio = inputSampleRate / targetRate;
    const outLength = Math.max(1, Math.round(samples.length / ratio));
    const output = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = samples[idx] ?? 0;
      const b = samples[Math.min(idx + 1, samples.length - 1)] ?? a;
      output[i] = a + (b - a) * frac;
    }
    return output;
  }

  const ratio = inputSampleRate / targetRate;
  const outLength = Math.floor(samples.length / ratio);
  const output = new Float32Array(outLength);

  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(
      samples.length,
      Math.round((offsetResult + 1) * ratio),
    );
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += samples[i] ?? 0;
      count++;
    }
    output[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }

  return output;
}

/**
 * Encodes float PCM chunks as a 16kHz 16-bit mono RIFF/WAVE byte array.
 */
export function encodeWavBytes16kMono(
  chunks: readonly Float32Array[],
  inputSampleRate: number,
): Uint8Array {
  const totalSamples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  const resampled = downsampleTo16k(merged, inputSampleRate);
  const dataLength = resampled.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (byteOffset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(byteOffset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true); // sample rate
  view.setUint32(28, 32000, true); // byte rate = 16000 * 1 * 2
  view.setUint16(32, 2, true); // block align = 1 * 2
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataLength, true);

  let sampleOffset = 44;
  for (let i = 0; i < resampled.length; i++) {
    const clamped = Math.max(-1, Math.min(1, resampled[i] ?? 0));
    const int16 = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    view.setInt16(sampleOffset, Math.round(int16), true);
    sampleOffset += 2;
  }

  return new Uint8Array(buffer);
}

export function encodeWavBlob16kMono(
  chunks: readonly Float32Array[],
  inputSampleRate: number,
): Blob {
  const bytes = encodeWavBytes16kMono(chunks, inputSampleRate);
  if (bytes.byteLength > MAX_TRANSCRIBE_BYTES) {
    throw new Error(
      `Trecho de audio excedeu o limite de ${Math.round(MAX_TRANSCRIBE_BYTES / (1024 * 1024))} MB.`,
    );
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'audio/wav' });
}

export interface WebSpeechControllerOptions {
  language: SessionLanguage;
  silenceMs?: number;
  minWordsAutoSend?: number;
  onTranscript: (finalText: string, interimText: string) => void;
  onAutoSend: (text: string) => void;
  onStateChange: (listening: boolean, error?: string) => void;
}

export interface WebSpeechController {
  start(): void;
  stop(): void;
  flushNow(): string | null;
  clear(): void;
  setLanguage(language: SessionLanguage): void;
  setSilenceMs(ms: number): void;
}

export function createWebSpeechController(
  options: WebSpeechControllerOptions,
): WebSpeechController {
  let recognition: SpeechRecognitionLike | null = null;
  let shouldListen = false;
  let currentLanguage = options.language;
  let silenceMs = options.silenceMs ?? 1500;
  const minWordsAutoSend = options.minWordsAutoSend ?? 3;
  let finalBuffer = '';
  let interimBuffer = '';
  let silenceTimer: number | null = null;

  const clearSilenceTimer = () => {
    if (silenceTimer !== null) {
      window.clearTimeout(silenceTimer);
      silenceTimer = null;
    }
  };

  const emitTranscript = () => {
    options.onTranscript(finalBuffer.trim(), interimBuffer.trim());
  };

  const countWords = (text: string) =>
    text
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;

  const consumeBufferedText = (): string | null => {
    const combined = `${finalBuffer} ${interimBuffer}`.replace(/\s+/g, ' ').trim();
    if (!combined) {
      return null;
    }
    finalBuffer = '';
    interimBuffer = '';
    clearSilenceTimer();
    emitTranscript();
    return combined;
  };

  const scheduleAutoSend = () => {
    clearSilenceTimer();
    const combined = `${finalBuffer} ${interimBuffer}`.replace(/\s+/g, ' ').trim();
    const words = countWords(combined);
    const hasQuestionMark = combined.endsWith('?');
    if (words < minWordsAutoSend && !(hasQuestionMark && words >= 2)) {
      return;
    }
    silenceTimer = window.setTimeout(() => {
      const text = consumeBufferedText();
      if (text) {
        options.onAutoSend(text);
      }
    }, silenceMs);
  };

  const spawnRecognition = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      options.onStateChange(
        false,
        'Web Speech API indisponivel neste navegador. Use Chrome/Edge ou o modo Audio da Aba.',
      );
      shouldListen = false;
      return;
    }

    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = currentLanguage;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      options.onStateChange(true);
    };

    rec.onresult = (event) => {
      let latestInterim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alt = result?.[0];
        if (!result || !alt) {
          continue;
        }
        const piece = alt.transcript.trim();
        if (!piece) {
          continue;
        }
        if (result.isFinal) {
          finalBuffer = `${finalBuffer} ${piece}`.trim();
        } else {
          latestInterim = `${latestInterim} ${piece}`.trim();
        }
      }
      interimBuffer = latestInterim;
      emitTranscript();
      scheduleAutoSend();
    };

    rec.onerror = (event) => {
      const fatalErrors = new Set([
        'not-allowed',
        'service-not-allowed',
        'audio-capture',
      ]);
      if (event.error === 'no-speech' || event.error === 'aborted') {
        return;
      }
      if (fatalErrors.has(event.error)) {
        shouldListen = false;
        clearSilenceTimer();
        options.onStateChange(
          false,
          `Permissao ou microfone indisponivel (${event.error}).`,
        );
      } else {
        options.onStateChange(shouldListen, `Aviso do microfone: ${event.error}`);
      }
    };

    rec.onend = () => {
      if (shouldListen) {
        // Chrome ends continuous recognition periodically; restart seamlessly.
        window.setTimeout(() => {
          if (shouldListen) {
            spawnRecognition();
          }
        }, 120);
      } else {
        options.onStateChange(false);
      }
    };

    recognition = rec;
    try {
      rec.start();
    } catch {
      shouldListen = false;
      options.onStateChange(false, 'Nao foi possivel iniciar a escuta por microfone.');
    }
  };

  return {
    start() {
      if (shouldListen) {
        return;
      }
      shouldListen = true;
      spawnRecognition();
    },
    stop() {
      shouldListen = false;
      clearSilenceTimer();
      if (recognition) {
        try {
          recognition.stop();
        } catch {
          // Ignore stop errors when already inactive
        }
        recognition = null;
      }
      options.onStateChange(false);
    },
    flushNow() {
      return consumeBufferedText();
    },
    clear() {
      finalBuffer = '';
      interimBuffer = '';
      clearSilenceTimer();
      emitTranscript();
    },
    setLanguage(language: SessionLanguage) {
      const changed = currentLanguage !== language;
      currentLanguage = language;
      if (changed && shouldListen && recognition) {
        try {
          recognition.stop();
        } catch {
          // Will restart via onend
        }
      }
    },
    setSilenceMs(ms: number) {
      silenceMs = Math.max(600, Math.min(4000, ms));
    },
  };
}

export interface TabWhisperControllerOptions {
  pauseMs?: number;
  vadThreshold?: number;
  maxUtteranceMs?: number;
  onLevel: (level: number, isSpeaking: boolean) => void;
  onUtteranceReady: (wavBlob: Blob) => void;
  onStateChange: (capturing: boolean, error?: string) => void;
}

export interface TabWhisperController {
  start(): Promise<void>;
  stop(): void;
  flushNow(): boolean;
  setThreshold(threshold: number): void;
  setPauseMs(ms: number): void;
}

export function createTabWhisperController(
  options: TabWhisperControllerOptions,
): TabWhisperController {
  let pauseMs = options.pauseMs ?? 1300;
  let vadThreshold = options.vadThreshold ?? 0.008;
  const maxUtteranceMs = options.maxUtteranceMs ?? 38000;
  const minSpeechMs = 550;

  let mediaStream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let silentGainNode: GainNode | null = null;
  let capturing = false;

  // Ring buffer of recent pre-roll chunks (~350ms) so utterance onset is preserved
  const preRollChunks: Float32Array[] = [];
  let preRollSamples = 0;

  let activeChunks: Float32Array[] = [];
  let activeSamples = 0;
  let isSpeaking = false;
  let silenceAccumMs = 0;
  let speechStartAt = 0;
  let lastLevelEmitAt = 0;

  const resetBuffers = () => {
    preRollChunks.length = 0;
    preRollSamples = 0;
    activeChunks = [];
    activeSamples = 0;
    isSpeaking = false;
    silenceAccumMs = 0;
    speechStartAt = 0;
  };

  const emitActiveUtterance = (minDurationRequiredMs: number): boolean => {
    if (!audioCtx || activeChunks.length === 0) {
      activeChunks = [];
      activeSamples = 0;
      isSpeaking = false;
      silenceAccumMs = 0;
      return false;
    }

    const durationMs = (activeSamples / audioCtx.sampleRate) * 1000;
    const chunksToEncode = activeChunks;
    const sampleRate = audioCtx.sampleRate;

    activeChunks = [];
    activeSamples = 0;
    isSpeaking = false;
    silenceAccumMs = 0;
    speechStartAt = 0;

    if (durationMs < minDurationRequiredMs) {
      return false;
    }

    try {
      const wavBlob = encodeWavBlob16kMono(chunksToEncode, sampleRate);
      options.onUtteranceReady(wavBlob);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Erro ao codificar WAV.';
      options.onStateChange(capturing, message);
      return false;
    }
  };

  const cleanup = () => {
    capturing = false;
    if (processorNode) {
      processorNode.onaudioprocess = null;
      processorNode.disconnect();
      processorNode = null;
    }
    if (sourceNode) {
      sourceNode.disconnect();
      sourceNode = null;
    }
    if (silentGainNode) {
      silentGainNode.disconnect();
      silentGainNode = null;
    }
    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        track.stop();
      }
      mediaStream = null;
    }
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    resetBuffers();
    options.onLevel(0, false);
  };

  return {
    async start() {
      if (capturing) {
        return;
      }
      if (!navigator.mediaDevices?.getDisplayMedia) {
        options.onStateChange(
          false,
          'Captura de aba nao suportada neste navegador. Use Chrome ou Edge.',
        );
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { width: { ideal: 1 }, height: { ideal: 1 }, frameRate: { ideal: 1 } },
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          // @ts-expect-error Opcoes suportadas no Chrome/Edge para incluir audio do sistema/guia
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
        });
      } catch (err) {
        const message =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Compartilhamento cancelado pelo usuario.'
            : 'Nao foi possivel capturar o audio da aba ou do sistema.';
        options.onStateChange(false, message);
        return;
      }

      // Video nunca e gravado nem enviado; apenas desabilitamos a track sem dar stop()
      // porque no Chrome/Edge no Windows parar a videoTrack pode silenciar/encerrar o audio.
      for (const videoTrack of stream.getVideoTracks()) {
        videoTrack.enabled = false;
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        options.onStateChange(
          false,
          "Nenhuma trilha de audio encontrada. Marque 'Tambem compartilhar audio da guia' ou 'Tambem compartilhar o audio do sistema'.",
        );
        return;
      }

      const ctx = new AudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      const silentGain = ctx.createGain();
      silentGain.gain.value = 0;

      mediaStream = stream;
      audioCtx = ctx;
      sourceNode = source;
      processorNode = processor;
      silentGainNode = silentGain;
      capturing = true;
      resetBuffers();

      const maxPreRollSamples = Math.round(ctx.sampleRate * 0.35);

      processor.onaudioprocess = (event) => {
        if (!capturing) {
          return;
        }
        const input = event.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);

        let sumSquares = 0;
        for (let i = 0; i < copy.length; i++) {
          const v = copy[i] ?? 0;
          sumSquares += v * v;
        }
        const rms = Math.sqrt(sumSquares / Math.max(1, copy.length));
        const chunkMs = (copy.length / ctx.sampleRate) * 1000;
        const speechFrame = rms >= vadThreshold;

        const now = performance.now();
        if (now - lastLevelEmitAt >= 50) {
          lastLevelEmitAt = now;
          const perceptual = Math.min(1, Math.pow(rms * 14, 0.7));
          options.onLevel(perceptual, isSpeaking || speechFrame);
        }

        if (!isSpeaking) {
          preRollChunks.push(copy);
          preRollSamples += copy.length;
          while (preRollSamples > maxPreRollSamples && preRollChunks.length > 1) {
            const removed = preRollChunks.shift();
            if (removed) {
              preRollSamples -= removed.length;
            }
          }

          if (speechFrame) {
            isSpeaking = true;
            silenceAccumMs = 0;
            speechStartAt = now;
            activeChunks = [...preRollChunks];
            activeSamples = preRollSamples;
            preRollChunks.length = 0;
            preRollSamples = 0;
          }
          return;
        }

        // Currently in speech utterance
        activeChunks.push(copy);
        activeSamples += copy.length;

        if (speechFrame) {
          silenceAccumMs = 0;
        } else {
          silenceAccumMs += chunkMs;
        }

        const elapsedSpeechMs = now - speechStartAt;
        if (silenceAccumMs >= pauseMs || elapsedSpeechMs >= maxUtteranceMs) {
          emitActiveUtterance(minSpeechMs);
        }
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(ctx.destination);

      const primaryAudioTrack = audioTracks[0];
      if (primaryAudioTrack) {
        primaryAudioTrack.onended = () => {
          if (capturing) {
            emitActiveUtterance(300);
            cleanup();
            options.onStateChange(false);
          }
        };
      }

      options.onStateChange(true);
    },

    stop() {
      if (!capturing) {
        cleanup();
        return;
      }
      emitActiveUtterance(300);
      cleanup();
      options.onStateChange(false);
    },

    flushNow() {
      if (!capturing || !audioCtx) {
        return false;
      }
      if (activeChunks.length === 0 && preRollChunks.length > 0) {
        activeChunks = [...preRollChunks];
        activeSamples = preRollSamples;
        preRollChunks.length = 0;
        preRollSamples = 0;
      }
      return emitActiveUtterance(250);
    },

    setThreshold(threshold: number) {
      vadThreshold = Math.max(0.002, Math.min(0.08, threshold));
    },

    setPauseMs(ms: number) {
      pauseMs = Math.max(600, Math.min(3500, ms));
    },
  };
}
