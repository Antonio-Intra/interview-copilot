import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Headphones, Sparkles, X, AlertTriangle } from 'lucide-react';
import type {
  AskSource,
  ContextSource,
  ExportVaultResponse,
  HealthResponse,
  SessionInfo,
  SessionStatus,
  TranscribeStatus,
} from '../../shared/types.ts';
import {
  askSessionStream,
  closeSession,
  exportSessionToVault,
  getContextSources,
  getHealth,
  getTranscribeStatus,
  startSession,
} from './api/client.ts';
import { HistorySidebar } from './components/HistorySidebar.tsx';
import { LiveListenerBar } from './components/LiveListenerBar.tsx';
import {
  SessionSetupPanel,
  type SessionSetupFormState,
} from './components/SessionSetupPanel.tsx';
import { SuggestionCard } from './components/SuggestionCard.tsx';
import type { ListenerMode, TurnHistoryItem } from './types/ui.ts';

interface ToastState {
  id: number;
  kind: 'success' | 'error';
  title: string;
  detail?: string;
}

const INITIAL_FORM: SessionSetupFormState = {
  engine: 'agy',
  model: 'Gemini 4 Hydrogen (Low)',
  roleTitle: '',
  companyName: '',
  language: 'pt-BR',
  jobDescription: '',
  extraNotes: '',
  selectedSourceIds: [],
};

export function App() {
  const [form, setForm] = useState<SessionSetupFormState>(INITIAL_FORM);
  const [setupCollapsed, setSetupCollapsed] = useState(false);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [sources, setSources] = useState<ContextSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [vaultAvailable, setVaultAvailable] = useState(true);
  const [privacyFilterActive, setPrivacyFilterActive] = useState(true);
  const initializedDefaultsRef = useRef(false);

  const [transcribeStatus, setTranscribeStatus] = useState<TranscribeStatus | null>(
    null,
  );

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [sessionStatus, setSessionStatus] = useState<SessionStatus | null>(null);
  const [isStarting, setIsStarting] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  const [listenerMode, setListenerMode] = useState<ListenerMode>('tab-whisper');
  const [turns, setTurns] = useState<TurnHistoryItem[]>([]);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);

  const [isExporting, setIsExporting] = useState(false);
  const [exportResult, setExportResult] = useState<ExportVaultResponse | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  const askAbortRef = useRef<AbortController | null>(null);
  const turnCounterRef = useRef(0);

  const showToast = useCallback(
    (kind: 'success' | 'error', title: string, detail?: string) => {
      const id = Date.now();
      setToast({ id, kind, title, detail });
      window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev));
      }, 6500);
    },
    [],
  );

  const loadSources = useCallback(async () => {
    setSourcesLoading(true);
    setSourcesError(null);
    try {
      const res = await getContextSources(true);
      setSources(res.sources);
      setVaultAvailable(res.vaultAvailable);
      setPrivacyFilterActive(res.privacyFilterActive);
      if (!initializedDefaultsRef.current) {
        initializedDefaultsRef.current = true;
        const defaultIds = res.sources
          .filter((s) => s.enabledByDefault && !s.privateByDefault)
          .map((s) => s.id);
        setForm((prev) => ({
          ...prev,
          selectedSourceIds: defaultIds,
        }));
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Falha ao carregar fontes do vault.';
      setSourcesError(msg);
    } finally {
      setSourcesLoading(false);
    }
  }, []);

  const refreshTranscribeStatus = useCallback(async () => {
    try {
      const status = await getTranscribeStatus();
      setTranscribeStatus(status);
    } catch {
      // Ignore silent status error when backend is starting
    }
  }, []);

  useEffect(() => {
    void loadSources();
    void refreshTranscribeStatus();
    void getHealth()
      .then((h) => {
        setHealth(h);
        setTranscribeStatus(h.transcribe);
      })
      .catch(() => {
        // Backend might still be booting
      });
  }, [loadSources, refreshTranscribeStatus]);

  useEffect(() => {
    if (!transcribeStatus?.downloading) {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshTranscribeStatus();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [transcribeStatus?.downloading, refreshTranscribeStatus]);

  const handleStartSession = async () => {
    if (isStarting) {
      return;
    }
    setIsStarting(true);
    setSessionStatus('warming');
    setExportResult(null);

    try {
      const started = await startSession({
        engine: form.engine,
        model: form.model,
        roleTitle: form.roleTitle.trim(),
        companyName: form.companyName.trim(),
        jobDescription: form.jobDescription.trim(),
        language: form.language,
        selectedSourceIds: form.selectedSourceIds,
        extraNotes: form.extraNotes.trim() || undefined,
      });

      setSession(started);
      setSessionStatus(started.status);
      setTurns([]);
      setSelectedTurnId(null);
      turnCounterRef.current = 0;
      setSetupCollapsed(true);
      showToast(
        'success',
        'Sessao ao vivo pronta',
        `${started.engine} (${started.model}) aquecido e conectado.`,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Nao foi possivel iniciar a sessao CLI.';
      setSession(null);
      setSessionStatus('error');
      showToast('error', 'Falha ao iniciar sessao', msg);
    } finally {
      setIsStarting(false);
    }
  };

  const handleCloseSession = async () => {
    if (!session || isClosing) {
      return;
    }
    setIsClosing(true);
    askAbortRef.current?.abort();
    askAbortRef.current = null;

    try {
      await closeSession(session.id);
      setSessionStatus('closed');
      setSession(null);
      setSetupCollapsed(false);
      showToast('success', 'Sessao encerrada', 'Processo CLI finalizado com seguranca.');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao encerrar sessao CLI.';
      showToast('error', 'Erro ao encerrar', msg);
    } finally {
      setIsClosing(false);
    }
  };

  const dispatchAsk = useCallback(
    async (transcript: string, source: AskSource, forceAnswer = false) => {
      if (!session || sessionStatus !== 'ready') {
        return;
      }

      const cleanTranscript = transcript.trim();
      if (!cleanTranscript) {
        return;
      }

      const nextTurnNumber = turnCounterRef.current + 1;
      turnCounterRef.current = nextTurnNumber;
      const turnId = `turn_${Date.now()}_${nextTurnNumber}`;

      const newTurn: TurnHistoryItem = {
        id: turnId,
        turnNumber: nextTurnNumber,
        source,
        transcript: cleanTranscript,
        createdAt: new Date().toISOString(),
        status: 'streaming',
        streamingText: '',
      };

      setTurns((prev) => [newTurn, ...prev]);
      setSelectedTurnId(turnId);
      setSessionStatus('busy');

      const controller = new AbortController();
      askAbortRef.current = controller;

      try {
        await askSessionStream(
          session.id,
          {
            transcript: cleanTranscript,
            source,
            forceAnswer,
          },
          {
            onDelta: (ev) => {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === turnId
                    ? { ...item, streamingText: item.streamingText + ev.textDelta }
                    : item,
                ),
              );
            },
            onStructured: (ev) => {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === turnId
                    ? {
                        ...item,
                        status: 'completed',
                        suggestion: ev.suggestion,
                      }
                    : item,
                ),
              );
            },
            onDone: (ev) => {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === turnId
                    ? {
                        ...item,
                        status: item.status === 'error' ? 'error' : 'completed',
                        latencyMs: ev.latencyMs,
                      }
                    : item,
                ),
              );
              setSession((prev) =>
                prev ? { ...prev, turnCount: ev.turnCount } : prev,
              );
              setSessionStatus('ready');
            },
            onError: (ev) => {
              setTurns((prev) =>
                prev.map((item) =>
                  item.id === turnId
                    ? {
                        ...item,
                        status: 'error',
                        errorMessage: ev.message,
                      }
                    : item,
                ),
              );
              setSessionStatus('ready');
              showToast('error', 'Erro na geracao', ev.message);
            },
          },
          controller.signal,
        );
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Falha na conexao SSE.';
        setTurns((prev) =>
          prev.map((item) =>
            item.id === turnId
              ? {
                  ...item,
                  status: 'error',
                  errorMessage: msg,
                }
              : item,
          ),
        );
        setSessionStatus('ready');
        showToast('error', 'Falha no streaming', msg);
      } finally {
        if (askAbortRef.current === controller) {
          askAbortRef.current = null;
        }
        setSessionStatus((prev) => (prev === 'busy' ? 'ready' : prev));
      }
    },
    [session, sessionStatus, showToast],
  );

  const handleExportVault = async (notes?: string) => {
    if (!session || isExporting) {
      return;
    }
    setIsExporting(true);
    try {
      const result = await exportSessionToVault(session.id, { notes });
      setExportResult(result);
      showToast(
        'success',
        'Entrevista salva no Segundo Cerebro',
        result.wikilink,
      );
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Nao foi possivel exportar para o vault.';
      showToast('error', 'Erro ao exportar para o Vault', msg);
    } finally {
      setIsExporting(false);
    }
  };

  const sessionActive =
    session !== null && sessionStatus !== null && sessionStatus !== 'closed';
  const latestTurn = turns[0] ?? null;
  const activeTurn =
    turns.find((t) => t.id === selectedTurnId) ?? latestTurn;
  const isViewingHistory =
    Boolean(activeTurn && latestTurn && activeTurn.id !== latestTurn.id);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <div className="app-brand__icon">
            <Headphones size={18} />
          </div>
          <div>
            <h1 className="app-brand__title">Interview Copilot</h1>
            <p className="app-brand__subtitle">
              Studio local em tempo real | Cota CLI propria + transcricao gratuita
            </p>
          </div>
        </div>

        <div className="app-header__meta">
          {sessionActive && session && (
            <span className="summary-chip">
              <Sparkles size={13} />
              <span>
                {session.roleTitle}
                {session.companyName ? ` @ ${session.companyName}` : ''}
              </span>
            </span>
          )}
        </div>
      </header>

      {toast && (
        <div
          className={`toast ${toast.kind === 'success' ? 'toast--success' : 'toast--error'}`}
          role="status"
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 size={18} />
          ) : (
            <AlertTriangle size={18} />
          )}
          <div className="toast__body">
            <strong>{toast.title}</strong>
            {toast.detail && <span className="toast__detail">{toast.detail}</span>}
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setToast(null)}
            aria-label="Fechar aviso"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <main className="app-main">
        <SessionSetupPanel
          form={form}
          onChangeForm={setForm}
          sources={sources}
          sourcesLoading={sourcesLoading}
          sourcesError={sourcesError}
          vaultAvailable={vaultAvailable}
          privacyFilterActive={privacyFilterActive}
          onReloadSources={() => void loadSources()}
          health={health}
          session={session}
          sessionStatus={sessionStatus}
          isStarting={isStarting}
          isClosing={isClosing}
          collapsed={setupCollapsed}
          onToggleCollapsed={() => setSetupCollapsed((prev) => !prev)}
          onStartSession={() => void handleStartSession()}
          onCloseSession={() => void handleCloseSession()}
        />

        <LiveListenerBar
          mode={listenerMode}
          onModeChange={(nextMode) => {
            setListenerMode(nextMode);
            if (nextMode === 'tab-whisper') {
              void refreshTranscribeStatus();
            }
          }}
          language={form.language}
          sessionActive={sessionActive}
          sessionStatus={sessionStatus}
          transcribeStatus={transcribeStatus}
          onRefreshTranscribeStatus={() => void refreshTranscribeStatus()}
          onAsk={(text, source) => dispatchAsk(text, source, false)}
        />

        <div className="workspace-grid">
          <SuggestionCard
            turn={activeTurn}
            isViewingHistory={isViewingHistory}
            sessionReady={sessionActive && sessionStatus === 'ready'}
            onBackToLatest={() => {
              if (latestTurn) {
                setSelectedTurnId(latestTurn.id);
              }
            }}
            onForceAnswer={(transcript) => {
              if (activeTurn) {
                void dispatchAsk(transcript, activeTurn.source, true);
              }
            }}
          />

          <HistorySidebar
            turns={turns}
            selectedTurnId={activeTurn?.id ?? null}
            onSelectTurn={setSelectedTurnId}
            sessionAvailable={sessionActive}
            isExporting={isExporting}
            exportResult={exportResult}
            onExportVault={(notes) => void handleExportVault(notes)}
          />
        </div>
      </main>
    </div>
  );
}

export default App;
