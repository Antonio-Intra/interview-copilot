import type {
  AskSource,
  SessionStatus,
  StructuredSuggestion,
} from '../../../shared/types.ts';

export type ListenerMode = 'web-speech' | 'tab-whisper' | 'manual';

export interface TurnHistoryItem {
  id: string;
  turnNumber: number;
  source: AskSource;
  transcript: string;
  createdAt: string;
  status: 'streaming' | 'completed' | 'error';
  streamingText: string;
  suggestion?: StructuredSuggestion;
  latencyMs?: number;
  errorMessage?: string;
}

export function formatSessionStatusLabel(status: SessionStatus | null): string {
  switch (status) {
    case 'warming':
      return 'Aquecendo CLI...';
    case 'ready':
      return 'CLI Pronto (0ms cold start)';
    case 'busy':
      return 'Gerando resposta...';
    case 'error':
      return 'Erro no CLI';
    case 'closed':
      return 'Sessao encerrada';
    default:
      return 'Sem sessao ativa';
  }
}

export function formatSourceLabel(source: AskSource): string {
  switch (source) {
    case 'web-speech':
      return 'Microfone (Sua Voz)';
    case 'tab-whisper':
      return 'Entrevistador (Call)';
    case 'manual':
      return 'Ditado / Chat';
  }
}
