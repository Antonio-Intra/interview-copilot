import type {
  ApiErrorResponse,
  AskRequest,
  ContextSourcesResponse,
  ExportVaultResponse,
  HealthResponse,
  SessionInfo,
  SessionLanguage,
  SseDeltaEvent,
  SseDoneEvent,
  SseErrorEvent,
  SseStructuredEvent,
  StartSessionRequest,
  TranscribeResponse,
  TranscribeStatus,
} from '../../../shared/types.ts';
import { createSseStreamParser } from '../lib/sseParser.ts';

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as Partial<ApiErrorResponse>;
    if (data.error) {
      return data.error;
    }
  } catch {
    // Fall through to status text
  }
  return `Erro HTTP ${response.status} (${response.statusText || 'falha na requisicao'})`;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }
  return (await response.json()) as T;
}

export function getHealth(): Promise<HealthResponse> {
  return apiJson<HealthResponse>('/api/health');
}

export function getContextSources(includePrivate = true): Promise<ContextSourcesResponse> {
  const query = includePrivate ? '?includePrivate=true' : '';
  return apiJson<ContextSourcesResponse>(`/api/context/sources${query}`);
}

export function startSession(payload: StartSessionRequest): Promise<SessionInfo> {
  return apiJson<SessionInfo>('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function getSession(sessionId: string): Promise<SessionInfo> {
  return apiJson<SessionInfo>(`/api/sessions/${encodeURIComponent(sessionId)}`);
}

export function closeSession(
  sessionId: string,
): Promise<{ closed: boolean; id: string }> {
  return apiJson<{ closed: boolean; id: string }>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  );
}

export function getTranscribeStatus(): Promise<TranscribeStatus> {
  return apiJson<TranscribeStatus>('/api/transcribe/status');
}

export function preloadTranscribe(): Promise<TranscribeStatus> {
  return apiJson<TranscribeStatus>('/api/transcribe/preload', {
    method: 'POST',
  });
}

export async function transcribeAudio(
  wavBlob: Blob,
  language: SessionLanguage,
): Promise<TranscribeResponse> {
  const response = await fetch('/api/transcribe', {
    method: 'POST',
    headers: {
      'Content-Type': 'audio/wav',
      'X-Language': language,
    },
    body: wavBlob,
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }

  return (await response.json()) as TranscribeResponse;
}

export function exportSessionToVault(
  sessionId: string,
  payload?: { notes?: string; customSlug?: string },
): Promise<ExportVaultResponse> {
  return apiJson<ExportVaultResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}/export-vault`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    },
  );
}

export interface AskStreamHandlers {
  onDelta: (event: SseDeltaEvent) => void;
  onStructured: (event: SseStructuredEvent) => void;
  onDone: (event: SseDoneEvent) => void;
  onError: (event: SseErrorEvent) => void;
}

export async function askSessionStream(
  sessionId: string,
  payload: AskRequest,
  handlers: AskStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/ask`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    },
  );

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }

  if (!response.body) {
    throw new Error('Stream SSE indisponivel na resposta do servidor.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const parser = createSseStreamParser();

  const dispatchFrames = (frames: ReturnType<typeof parser.feed>) => {
    for (const frame of frames) {
      if (frame.event === 'delta') {
        handlers.onDelta(frame.data);
      } else if (frame.event === 'structured') {
        handlers.onStructured(frame.data);
      } else if (frame.event === 'done') {
        handlers.onDone(frame.data);
      } else if (frame.event === 'error') {
        handlers.onError(frame.data);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      const remaining = decoder.decode();
      if (remaining) {
        dispatchFrames(parser.feed(remaining));
      }
      dispatchFrames(parser.flush());
      break;
    }

    const chunk = decoder.decode(value, { stream: true });
    if (chunk) {
      dispatchFrames(parser.feed(chunk));
    }
  }
}
