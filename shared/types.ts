export type CliEngine = 'agy' | 'claude';

export type AllowedModel =
  | 'Gemini 4 Hydrogen (Low)'
  | 'Gemini 4 Hydrogen (Medium)'
  | 'Gemini 4 Hydrogen (High)'
  | 'Gemini 4 Carbon (Low)'
  | 'Gemini 4 Carbon (Medium)'
  | 'Gemini 4 Carbon (High)'
  | 'Gemini 4 Neon (Low)'
  | 'Gemini 4 Neon (High)'
  | 'Claude Sonnet 5.5 (Low)'
  | 'Claude Sonnet 5.5 (Medium)'
  | 'haiku'
  | 'sonnet';

export type SessionLanguage = 'pt-BR' | 'en-US';

export type SessionStatus = 'warming' | 'ready' | 'busy' | 'closed' | 'error';

export type AskSource = 'web-speech' | 'tab-whisper' | 'manual';

export type ContextCategory = 'projeto' | 'wiki';

export const ALLOWED_CLI_ENGINES: readonly CliEngine[] = ['agy', 'claude'] as const;

export const ALLOWED_MODELS: readonly AllowedModel[] = [
  'Gemini 4 Hydrogen (Low)',
  'Gemini 4 Hydrogen (Medium)',
  'Gemini 4 Hydrogen (High)',
  'Gemini 4 Carbon (Low)',
  'Gemini 4 Carbon (Medium)',
  'Gemini 4 Carbon (High)',
  'Gemini 4 Neon (Low)',
  'Gemini 4 Neon (High)',
  'Claude Sonnet 5.5 (Low)',
  'Claude Sonnet 5.5 (Medium)',
  'haiku',
  'sonnet',
] as const;

export const MODELS_BY_ENGINE: Record<CliEngine, readonly AllowedModel[]> = {
  agy: [
    'Gemini 4 Hydrogen (Low)',
    'Gemini 4 Hydrogen (Medium)',
    'Gemini 4 Hydrogen (High)',
    'Gemini 4 Carbon (Low)',
    'Gemini 4 Carbon (Medium)',
    'Gemini 4 Carbon (High)',
    'Gemini 4 Neon (Low)',
    'Gemini 4 Neon (High)',
    'Claude Sonnet 5.5 (Low)',
    'Claude Sonnet 5.5 (Medium)',
  ],
  claude: ['haiku', 'sonnet'],
} as const;

export const DEFAULT_SERVER_HOST = '127.0.0.1' as const;
export const DEFAULT_SERVER_PORT = 8787 as const;
export const MAX_TRANSCRIBE_BYTES = 5 * 1024 * 1024; // 5 MB

export interface ContextSource {
  id: string;
  label: string;
  category: ContextCategory;
  relativePath: string;
  privateByDefault: boolean;
  enabledByDefault: boolean;
  charCount: number;
}

export interface ContextSourcesResponse {
  privacyFilterActive: boolean;
  vaultAvailable: boolean;
  sources: ContextSource[];
}

export interface StartSessionRequest {
  engine: CliEngine;
  model: AllowedModel;
  roleTitle: string;
  companyName: string;
  jobDescription: string;
  language: SessionLanguage;
  selectedSourceIds: string[];
  extraNotes?: string;
}

export interface SessionInfo {
  id: string;
  engine: CliEngine;
  model: AllowedModel;
  roleTitle: string;
  companyName: string;
  language: SessionLanguage;
  startedAt: string;
  turnCount: number;
  status: SessionStatus;
}

export interface AskRequest {
  transcript: string;
  source: AskSource;
  forceAnswer?: boolean;
}

export interface PortfolioCase {
  project: string;
  starSummary: string;
}

export interface StructuredSuggestion {
  isQuestion: boolean;
  detectedQuestion: string;
  quickBullets: string[];
  portfolioCase?: PortfolioCase;
  detailedAnswer: string;
  followUpQuestion?: string;
  rawText: string;
}

export interface TranscribeStatus {
  ready: boolean;
  downloading: boolean;
  model: string;
  error?: string;
}

export interface TranscribeRequest {
  audioBase64: string;
  mimeType?: 'audio/wav';
  language?: SessionLanguage;
}

export interface TranscribeResponse {
  text: string;
  durationMs: number;
  language: SessionLanguage;
}

export interface ExportVaultResponse {
  savedPath: string;
  wikilink: string;
}

export interface HealthResponse {
  ok: boolean;
  host: string;
  port: number;
  nodeVersion: string;
  engines: Record<CliEngine, boolean>;
  activeSessions: number;
  transcribe: TranscribeStatus;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

export interface SseDeltaEvent {
  textDelta: string;
  accumulatedLength: number;
}

export interface SseStructuredEvent {
  suggestion: StructuredSuggestion;
}

export interface SseDoneEvent {
  sessionId: string;
  turnCount: number;
  latencyMs: number;
}

export interface SseErrorEvent {
  message: string;
  code?: string;
}
