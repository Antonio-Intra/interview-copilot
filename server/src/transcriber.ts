import {
  MAX_TRANSCRIBE_BYTES,
  type SessionLanguage,
  type TranscribeResponse,
  type TranscribeStatus,
} from '../../shared/types.js';
import { ApiError } from './cliSession.js';

export const DEFAULT_WHISPER_MODEL = 'onnx-community/whisper-tiny';

export function getConfiguredWhisperModel(): string {
  return process.env.WHISPER_MODEL?.trim() || DEFAULT_WHISPER_MODEL;
}

type AsrResult = { text?: string } | Array<{ text?: string }>;
type AsrPipeline = (
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<AsrResult>;

const status: TranscribeStatus = {
  ready: false,
  downloading: false,
  model: getConfiguredWhisperModel(),
};

let asrPipeline: AsrPipeline | null = null;
let loadingPromise: Promise<AsrPipeline> | null = null;

export function getTranscribeStatus(): TranscribeStatus {
  if (!asrPipeline && !loadingPromise) {
    status.model = getConfiguredWhisperModel();
  }
  return { ...status };
}

const NON_SPEECH_MARKER_REGEX =
  /\[[^\]]*(?:m[uú]sica|music|sil[eê]ncio|silence|blank_audio|inaud[ií]vel|inaudible|applause|aplausos|noise|ru[ií]do|risos|laughter)[^\]]*\]|\([^)]*(?:m[uú]sica|music|sil[eê]ncio|silence|blank_audio|inaud[ií]vel|inaudible|applause|aplausos|noise|ru[ií]do|risos|laughter)[^)]*\)|\*[^*]*(?:m[uú]sica|music|sil[eê]ncio|silence|inaud[ií]vel|risos|aplausos)[^*]*\*|[♪♫]+/gi;

const HALLUCINATION_PHRASES: readonly RegExp[] = [
  /^(?:muito\s+)?obrigad[oa]\s+por\s+assistir[\s.!?,]*$/i,
  /^thanks?\s+for\s+watching[\s.!?,]*$/i,
  /^thank\s+you\s+for\s+watching[\s.!?,]*$/i,
  /^legendas?\s+pela\s+comunidade.*$/i,
  /^legendado\s+por.*$/i,
  /^subtitles?\s+by.*$/i,
  /^captioned\s+by.*$/i,
  /^inscreva-?se\s+no\s+canal[\s.!?,]*$/i,
];

export function sanitizeWhisperTranscript(raw: string): string {
  const withoutEmDash = raw.replace(/\u2014/g, ' - ');
  const strippedTags = withoutEmDash
    .replace(NON_SPEECH_MARKER_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!strippedTags) {
    return '';
  }

  for (const pattern of HALLUCINATION_PHRASES) {
    if (pattern.test(strippedTags)) {
      return '';
    }
  }

  const letterMatches = strippedTags.match(/\p{L}/gu);
  if (!letterMatches || letterMatches.length < 2) {
    return '';
  }

  return strippedTags;
}

export function parseWavToFloat32_16k(buffer: Buffer): Float32Array {
  if (buffer.length < 44) {
    throw new ApiError(400, 'WAV buffer too small', 'INVALID_WAV');
  }
  if (buffer.length > MAX_TRANSCRIBE_BYTES) {
    throw new ApiError(
      413,
      `Audio exceeds maximum allowed size (${MAX_TRANSCRIBE_BYTES} bytes)`,
      'PAYLOAD_TOO_LARGE',
    );
  }

  const riff = buffer.toString('ascii', 0, 4);
  const wave = buffer.toString('ascii', 8, 12);
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new ApiError(
      400,
      'Invalid WAV header: expected RIFF/WAVE signature',
      'INVALID_WAV',
    );
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let fmtFound = false;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkBodyOffset = offset + 8;

    if (chunkBodyOffset > buffer.length) {
      break;
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || chunkBodyOffset + 16 > buffer.length) {
        throw new ApiError(400, 'Truncated WAV fmt chunk', 'INVALID_WAV');
      }
      audioFormat = buffer.readUInt16LE(chunkBodyOffset);
      numChannels = buffer.readUInt16LE(chunkBodyOffset + 2);
      sampleRate = buffer.readUInt32LE(chunkBodyOffset + 4);
      bitsPerSample = buffer.readUInt16LE(chunkBodyOffset + 14);
      fmtFound = true;
    } else if (chunkId === 'data') {
      dataOffset = chunkBodyOffset;
      dataSize = Math.min(chunkSize, buffer.length - chunkBodyOffset);
      break;
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkBodyOffset + paddedSize;
  }

  if (!fmtFound || dataOffset === -1) {
    throw new ApiError(
      400,
      'Invalid WAV file: missing fmt or data chunk',
      'INVALID_WAV',
    );
  }

  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new ApiError(
      400,
      `Unsupported WAV audio format (${audioFormat}): expected PCM (1) or IEEE float (3)`,
      'INVALID_WAV',
    );
  }

  if (numChannels < 1 || numChannels > 8 || sampleRate < 8000 || sampleRate > 192000) {
    throw new ApiError(
      400,
      `Unsupported WAV stream parameters (${numChannels}ch, ${sampleRate}Hz)`,
      'INVALID_WAV',
    );
  }

  const bytesPerSample = bitsPerSample / 8;
  if (
    (audioFormat === 1 && ![1, 2, 3, 4].includes(bytesPerSample)) ||
    (audioFormat === 3 && bytesPerSample !== 4)
  ) {
    throw new ApiError(
      400,
      `Unsupported WAV bitsPerSample (${bitsPerSample})`,
      'INVALID_WAV',
    );
  }

  const frameSize = bytesPerSample * numChannels;
  const frameCount = Math.floor(dataSize / frameSize);
  const mono = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    const frameStart = dataOffset + i * frameSize;
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const samplePos = frameStart + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3) {
        sample = buffer.readFloatLE(samplePos);
      } else if (bytesPerSample === 1) {
        sample = (buffer.readUInt8(samplePos) - 128) / 128;
      } else if (bytesPerSample === 2) {
        sample = buffer.readInt16LE(samplePos) / 32768;
      } else if (bytesPerSample === 3) {
        const b0 = buffer.readUInt8(samplePos);
        const b1 = buffer.readUInt8(samplePos + 1);
        const b2 = buffer.readInt8(samplePos + 2);
        const val = (b2 << 16) | (b1 << 8) | b0;
        sample = val / 8388608;
      } else {
        sample = buffer.readInt32LE(samplePos) / 2147483648;
      }
      sum += sample;
    }
    mono[i] = sum / numChannels;
  }

  if (sampleRate === 16000) {
    return mono;
  }

  // Linear resampling to 16kHz when client audio is not already 16kHz
  const targetLength = Math.max(1, Math.round((frameCount * 16000) / sampleRate));
  const resampled = new Float32Array(targetLength);
  const ratio = frameCount / targetLength;
  for (let i = 0; i < targetLength; i++) {
    const srcIndex = i * ratio;
    const idx0 = Math.floor(srcIndex);
    const idx1 = Math.min(frameCount - 1, idx0 + 1);
    const frac = srcIndex - idx0;
    resampled[i] = mono[idx0] * (1 - frac) + mono[idx1] * frac;
  }
  return resampled;
}

async function createWhisperPipeline(): Promise<AsrPipeline> {
  const transformers = await import('@huggingface/transformers');
  const pipelineFn = transformers.pipeline as unknown as (
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ) => Promise<AsrPipeline>;

  const modelId = getConfiguredWhisperModel();
  status.model = modelId;

  try {
    return await pipelineFn('automatic-speech-recognition', modelId, {
      dtype: 'q8',
    });
  } catch (nativeErr) {
    // Fallback to WASM backend if onnxruntime-node native binary is unavailable on Node 26
    try {
      if (transformers.env?.backends?.onnx?.wasm) {
        transformers.env.backends.onnx.wasm.proxy = false;
      }
      return await pipelineFn('automatic-speech-recognition', modelId, {
        dtype: 'q8',
        device: 'wasm',
      });
    } catch (wasmErr) {
      const nativeMsg =
        nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
      const wasmMsg =
        wasmErr instanceof Error ? wasmErr.message : String(wasmErr);
      throw new Error(
        `Native ONNX failed (${nativeMsg}); WASM fallback failed (${wasmMsg})`,
      );
    }
  }
}

async function ensureWhisperPipeline(): Promise<AsrPipeline> {
  if (asrPipeline) {
    return asrPipeline;
  }
  if (loadingPromise) {
    return loadingPromise;
  }

  status.downloading = true;
  status.error = undefined;

  loadingPromise = createWhisperPipeline()
    .then((pipe) => {
      asrPipeline = pipe;
      status.ready = true;
      status.downloading = false;
      status.error = undefined;
      return pipe;
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      status.ready = false;
      status.downloading = false;
      status.error = message;
      loadingPromise = null;
      throw new ApiError(
        503,
        `Local Whisper transcription unavailable: ${message}`,
        'TRANSCRIBE_UNAVAILABLE',
      );
    });

  return loadingPromise;
}

export async function preloadWhisperPipeline(): Promise<TranscribeStatus> {
  try {
    await ensureWhisperPipeline();
  } catch {
    // Error details are captured in status.error for the caller
  }
  return getTranscribeStatus();
}

export async function transcribeWavBuffer(
  wavBuffer: Buffer,
  language: SessionLanguage = 'pt-BR',
): Promise<TranscribeResponse> {
  const pcm16k = parseWavToFloat32_16k(wavBuffer);
  if (pcm16k.length === 0) {
    return {
      text: '',
      durationMs: 0,
      language,
    };
  }

  const startedAt = Date.now();
  const pipe = await ensureWhisperPipeline();
  const whisperLang = language === 'pt-BR' ? 'portuguese' : 'english';

  const result = await pipe(pcm16k, {
    language: whisperLang,
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
  });

  const rawText = Array.isArray(result)
    ? result.map((r) => r.text || '').join(' ')
    : result?.text || '';

  return {
    text: sanitizeWhisperTranscript(rawText),
    durationMs: Date.now() - startedAt,
    language,
  };
}
