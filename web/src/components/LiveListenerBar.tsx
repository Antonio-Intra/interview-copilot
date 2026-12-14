import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Flame,
  Info,
  Keyboard,
  Mic,
  MicOff,
  MonitorSpeaker,
  Scissors,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AskSource,
  SessionLanguage,
  SessionStatus,
  TranscribeStatus,
} from '../../../shared/types.ts';
import { preloadTranscribe, transcribeAudio } from '../api/client.ts';
import {
  createTabWhisperController,
  createWebSpeechController,
  isWebSpeechSupported,
  type TabWhisperController,
  type WebSpeechController,
} from '../lib/audioCapture.ts';
import type { ListenerMode } from '../types/ui.ts';

interface LiveListenerBarProps {
  mode: ListenerMode;
  onModeChange: (mode: ListenerMode) => void;
  language: SessionLanguage;
  sessionActive: boolean;
  sessionStatus: SessionStatus | null;
  transcribeStatus: TranscribeStatus | null;
  onRefreshTranscribeStatus: () => void;
  onAsk: (transcript: string, source: AskSource) => Promise<void> | void;
}

export function LiveListenerBar({
  mode,
  onModeChange,
  language,
  sessionActive,
  sessionStatus,
  transcribeStatus,
  onRefreshTranscribeStatus,
  onAsk,
}: LiveListenerBarProps) {
  const canSend = sessionActive && sessionStatus === 'ready';

  // Keep latest callbacks in refs so long-lived audio controllers never go stale
  const onAskRef = useRef(onAsk);
  onAskRef.current = onAsk;
  const canSendRef = useRef(canSend);
  canSendRef.current = canSend;
  const languageRef = useRef(language);
  languageRef.current = language;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // --- Mode 1 (Default): Tab / System Audio + VAD + Whisper ---
  const tabCtrlRef = useRef<TabWhisperController | null>(null);
  const [tabCapturing, setTabCapturing] = useState(false);
  const [tabError, setTabError] = useState<string | null>(null);
  const [vuLevel, setVuLevel] = useState(0);
  const [tabSpeaking, setTabSpeaking] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isPreloadingWhisper, setIsPreloadingWhisper] = useState(false);
  const [vadSensitivity, setVadSensitivity] = useState<'alta' | 'media' | 'baixa'>(
    'media',
  );
  const [lastTabTranscript, setLastTabTranscript] = useState('');

  // --- Mode 2: Web Speech API (Microphone) ---
  const speechSupported = isWebSpeechSupported();
  const speechCtrlRef = useRef<WebSpeechController | null>(null);
  const [micListening, setMicListening] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [micSilenceMs, setMicSilenceMs] = useState(1500);
  const [micFinalText, setMicFinalText] = useState('');
  const [micInterimText, setMicInterimText] = useState('');

  // --- Mode 3: Manual / External Dictation ---
  const [manualText, setManualText] = useState('');
  const [manualAutoSend, setManualAutoSend] = useState(false);
  const manualTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const manualTimerRef = useRef<number | null>(null);

  const [pendingWarning, setPendingWarning] = useState<string | null>(null);

  const safeDispatchAsk = useCallback((text: string, source: AskSource) => {
    const clean = text.trim();
    if (!clean) {
      return;
    }
    if (!canSendRef.current) {
      setPendingWarning(
        sessionActive
          ? 'Aguarde a resposta atual terminar (ou o CLI aquecer) antes de enviar.'
          : 'Inicie uma sessao ao vivo acima para gerar respostas.',
      );
      return;
    }
    setPendingWarning(null);
    void onAskRef.current(clean, source);
  }, [sessionActive]);

  // Initialize Web Speech controller lazily
  useEffect(() => {
    const ctrl = createWebSpeechController({
      language,
      silenceMs: micSilenceMs,
      minWordsAutoSend: 3,
      onTranscript: (finalText, interimText) => {
        setMicFinalText(finalText);
        setMicInterimText(interimText);
      },
      onAutoSend: (text) => {
        safeDispatchAsk(text, 'web-speech');
      },
      onStateChange: (listening, error) => {
        setMicListening(listening);
        if (error) {
          setMicError(error);
        } else if (listening) {
          setMicError(null);
        }
      },
    });
    speechCtrlRef.current = ctrl;
    return () => {
      ctrl.stop();
      speechCtrlRef.current = null;
    };
  }, [safeDispatchAsk]);

  useEffect(() => {
    speechCtrlRef.current?.setLanguage(language);
  }, [language]);

  useEffect(() => {
    speechCtrlRef.current?.setSilenceMs(micSilenceMs);
  }, [micSilenceMs]);

  // Initialize Tab Whisper controller
  useEffect(() => {
    const ctrl = createTabWhisperController({
      pauseMs: 1300,
      vadThreshold: 0.008,
      onLevel: (level, speaking) => {
        setVuLevel(level);
        setTabSpeaking(speaking);
      },
      onUtteranceReady: async (wavBlob) => {
        setIsTranscribing(true);
        setTabError(null);
        try {
          const result = await transcribeAudio(wavBlob, languageRef.current);
          onRefreshTranscribeStatus();
          const text = result.text.trim();
          if (text) {
            setLastTabTranscript(text);
            safeDispatchAsk(text, 'tab-whisper');
          }
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : 'Falha na transcricao local.';
          setTabError(msg);
        } finally {
          setIsTranscribing(false);
        }
      },
      onStateChange: (capturing, error) => {
        setTabCapturing(capturing);
        if (error) {
          setTabError(error);
        } else if (capturing) {
          setTabError(null);
        }
      },
    });
    tabCtrlRef.current = ctrl;
    return () => {
      ctrl.stop();
      tabCtrlRef.current = null;
    };
  }, [onRefreshTranscribeStatus, safeDispatchAsk]);

  // Auto-send timer for Manual / Wispr Flow / Win+H mode
  useEffect(() => {
    if (manualTimerRef.current !== null) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }

    const trimmed = manualText.trim();
    if (!manualAutoSend || !trimmed || mode !== 'manual' || !canSend) {
      return;
    }

    manualTimerRef.current = window.setTimeout(() => {
      const toSend = manualText.trim();
      if (toSend) {
        setManualText('');
        safeDispatchAsk(toSend, 'manual');
      }
    }, 1400);

    return () => {
      if (manualTimerRef.current !== null) {
        window.clearTimeout(manualTimerRef.current);
        manualTimerRef.current = null;
      }
    };
  }, [manualAutoSend, manualText, mode, canSend, safeDispatchAsk]);

  const handleMicSendNow = useCallback(() => {
    const flushed = speechCtrlRef.current?.flushNow();
    if (flushed) {
      safeDispatchAsk(flushed, 'web-speech');
    }
  }, [safeDispatchAsk]);

  const handleManualSubmit = useCallback(() => {
    const clean = manualText.trim();
    if (!clean) {
      return;
    }
    if (!canSend) {
      setPendingWarning(
        sessionActive
          ? 'Aguarde o CLI ficar pronto antes de enviar.'
          : 'Inicie uma sessao ao vivo acima antes de enviar.',
      );
      return;
    }
    if (manualTimerRef.current !== null) {
      window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = null;
    }
    setManualText('');
    safeDispatchAsk(clean, 'manual');
  }, [canSend, manualText, safeDispatchAsk, sessionActive]);

  // Global Ctrl+Enter shortcut matching active mode
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (modeRef.current === 'web-speech') {
          event.preventDefault();
          handleMicSendNow();
        } else if (modeRef.current === 'tab-whisper') {
          event.preventDefault();
          tabCtrlRef.current?.flushNow();
        } else if (modeRef.current === 'manual') {
          event.preventDefault();
          handleManualSubmit();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleManualSubmit, handleMicSendNow]);

  const toggleMic = () => {
    setMicError(null);
    setPendingWarning(null);
    if (micListening) {
      speechCtrlRef.current?.stop();
    } else {
      speechCtrlRef.current?.start();
    }
  };

  const toggleTabCapture = async () => {
    setTabError(null);
    setPendingWarning(null);
    if (tabCapturing) {
      tabCtrlRef.current?.stop();
    } else {
      await tabCtrlRef.current?.start();
    }
  };

  const handleSensitivityChange = (level: 'alta' | 'media' | 'baixa') => {
    setVadSensitivity(level);
    const threshold = level === 'alta' ? 0.005 : level === 'baixa' ? 0.015 : 0.008;
    tabCtrlRef.current?.setThreshold(threshold);
  };

  const handlePreloadWhisper = async () => {
    if (isPreloadingWhisper) {
      return;
    }
    setIsPreloadingWhisper(true);
    setTabError(null);
    try {
      await preloadTranscribe();
      onRefreshTranscribeStatus();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Falha ao pre-aquecer Whisper local.';
      setTabError(msg);
    } finally {
      setIsPreloadingWhisper(false);
    }
  };

  const renderWhisperBadge = () => {
    if (!transcribeStatus) {
      return <span className="mini-badge">Whisper local: verificando...</span>;
    }
    if (transcribeStatus.error) {
      return (
        <span className="mini-badge mini-badge--warn">
          Whisper erro: {transcribeStatus.error}
        </span>
      );
    }
    if (transcribeStatus.downloading) {
      return (
        <span className="mini-badge mini-badge--warn">
          Baixando modelo local na 1a vez... ({transcribeStatus.model})
        </span>
      );
    }
    if (transcribeStatus.ready) {
      return (
        <span className="mini-badge mini-badge--ok">
          Whisper local pronto ({transcribeStatus.model})
        </span>
      );
    }
    return (
      <span className="mini-badge">
        Whisper local ({transcribeStatus.model}) - carrega na 1a transcricao
      </span>
    );
  };

  const micCombinedText = `${micFinalText} ${micInterimText}`.trim();

  return (
    <section className="panel listener-bar" aria-label="Barra de Escuta Ao Vivo">
      <div className="listener-tabs" role="tablist" aria-label="Modos de captura">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'tab-whisper'}
          className={`listener-tab ${mode === 'tab-whisper' ? 'listener-tab--active' : ''}`}
          onClick={() => onModeChange('tab-whisper')}
        >
          <MonitorSpeaker size={15} />
          <span>Ouvir Entrevistador (Reuniao / Sistema)</span>
          <span className="tab-recommended-badge">Recomendado</span>
          {tabCapturing && <span className="live-dot" />}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === 'web-speech'}
          className={`listener-tab ${mode === 'web-speech' ? 'listener-tab--active' : ''}`}
          onClick={() => onModeChange('web-speech')}
        >
          <Mic size={15} />
          <span>Microfone (Sua Voz / Treino)</span>
          {micListening && <span className="live-dot" />}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mode === 'manual'}
          className={`listener-tab ${mode === 'manual' ? 'listener-tab--active' : ''}`}
          onClick={() => {
            onModeChange('manual');
            window.setTimeout(() => manualTextareaRef.current?.focus(), 40);
          }}
        >
          <Keyboard size={15} />
          <span>Ditado / Wispr Flow / Chat</span>
        </button>
      </div>

      {pendingWarning && <div className="alert alert--warn">{pendingWarning}</div>}

      {mode === 'tab-whisper' && (
        <div className="listener-pane" role="tabpanel">
          <div className="listener-controls">
            <div className="listener-controls__left">
              <button
                type="button"
                className={`btn ${tabCapturing ? 'btn-danger' : 'btn-primary'}`}
                onClick={toggleTabCapture}
              >
                <MonitorSpeaker size={15} />
                <span>
                  {tabCapturing ? 'Parar Captura' : 'Capturar Entrevistador'}
                </span>
              </button>

              {!transcribeStatus?.ready && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handlePreloadWhisper}
                  disabled={
                    isPreloadingWhisper || Boolean(transcribeStatus?.downloading)
                  }
                  title="Carrega o modelo Whisper local antes da entrevista comecar"
                >
                  <Flame size={14} />
                  <span>
                    {isPreloadingWhisper || transcribeStatus?.downloading
                      ? 'Aquecendo Whisper...'
                      : 'Pre-aquecer Whisper'}
                  </span>
                </button>
              )}

              <label className="inline-control" title="Sensibilidade da deteccao de voz (VAD)">
                <span>Sensibilidade:</span>
                <select
                  value={vadSensitivity}
                  onChange={(e) =>
                    handleSensitivityChange(
                      e.target.value as 'alta' | 'media' | 'baixa',
                    )
                  }
                >
                  <option value="alta">Alta (voz baixa)</option>
                  <option value="media">Media (padrao)</option>
                  <option value="baixa">Baixa (ambiente ruidoso)</option>
                </select>
              </label>

              {renderWhisperBadge()}
            </div>

            <div className="listener-controls__right">
              <button
                type="button"
                className="btn btn-accent"
                onClick={() => tabCtrlRef.current?.flushNow()}
                disabled={!tabCapturing || isTranscribing}
                title="Atalho: Ctrl+Enter"
              >
                <Scissors size={14} />
                <span>Cortar e Responder Agora</span>
              </button>
            </div>
          </div>

          {tabError && <div className="alert alert--error">{tabError}</div>}

          {!tabCapturing && (
            <div className="capture-guide-card">
              <div className="capture-guide-card__title">
                <Info size={15} />
                <span>Como capturar apenas a voz do entrevistador (2 passos)</span>
              </div>
              <ul className="capture-guide-list">
                <li>
                  <strong>Call no navegador (Google Meet / Teams Web / YouTube):</strong>{' '}
                  clique em <em>Capturar Entrevistador</em>, escolha a{' '}
                  <strong>Guia (Aba)</strong> da reuniao e marque{' '}
                  <strong>&quot;Tambem compartilhar audio da guia&quot;</strong>.
                </li>
                <li>
                  <strong>App desktop (Teams / Zoom):</strong> escolha{' '}
                  <strong>Tela inteira</strong> e marque{' '}
                  <strong>&quot;Tambem compartilhar o audio do sistema&quot;</strong>.
                </li>
                <li>
                  <strong>Resultado:</strong> captura EXCLUSIVAMENTE o que o
                  entrevistador fala (nao capta seu microfone).
                </li>
              </ul>
            </div>
          )}

          <div className="vad-meter-row">
            <div className="vad-status-label">
              {isTranscribing ? (
                <span className="vad-state vad-state--transcribing">
                  Transcrevendo fala do entrevistador com Whisper local...
                </span>
              ) : tabCapturing ? (
                <span
                  className={`vad-state ${tabSpeaking ? 'vad-state--speaking' : ''}`}
                >
                  {tabSpeaking
                    ? 'Voz do entrevistador detectada (gravando trecho...)'
                    : 'Ouvindo chamada... Aguardando fala (pausa ~1.3s envia automaticamente)'}
                </span>
              ) : (
                <span className="vad-state">
                  Pronto para capturar audio da reuniao. Video nunca e gravado ou enviado.
                </span>
              )}
            </div>

            <div className="vu-meter" aria-label="Nivel de audio da chamada">
              <div
                className={`vu-meter__fill ${tabSpeaking ? 'vu-meter__fill--active' : ''}`}
                style={{ width: `${Math.round(vuLevel * 100)}%` }}
              />
            </div>
          </div>

          {lastTabTranscript && (
            <div className="live-transcript-box">
              <span className="transcript-tag">Ultima fala transcrita da chamada:</span>
              <p className="live-transcript-text">{lastTabTranscript}</p>
            </div>
          )}
        </div>
      )}

      {mode === 'web-speech' && (
        <div className="listener-pane" role="tabpanel">
          <div className="alert alert--warn">
            <Info size={16} />
            <span>
              <strong>Atencao:</strong> este modo usa o <strong>MICROFONE</strong> (capta
              a sua propria voz). Ideal para treino falando sozinho ou com alto-falante
              aberto. Para ouvir o entrevistador em chamada no fone, use a aba{' '}
              <strong>Ouvir Entrevistador (Reuniao / Sistema)</strong>.
            </span>
          </div>

          <div className="listener-controls">
            <div className="listener-controls__left">
              <button
                type="button"
                className={`btn ${micListening ? 'btn-danger' : 'btn-primary'}`}
                onClick={toggleMic}
                disabled={!speechSupported}
              >
                {micListening ? <MicOff size={15} /> : <Mic size={15} />}
                <span>
                  {micListening ? 'Parar Microfone' : 'Iniciar Escuta (Mic)'}
                </span>
              </button>

              <label className="inline-control">
                <span>Auto-enviar apos pausa:</span>
                <select
                  value={micSilenceMs}
                  onChange={(e) => setMicSilenceMs(Number(e.target.value))}
                >
                  <option value={1000}>1.0s</option>
                  <option value={1500}>1.5s (padrao)</option>
                  <option value={2200}>2.2s</option>
                </select>
              </label>

              <span className="mini-badge">Idioma: {language}</span>
            </div>

            <div className="listener-controls__right">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => speechCtrlRef.current?.clear()}
                disabled={!micCombinedText}
              >
                <Trash2 size={14} />
                <span>Limpar</span>
              </button>
              <button
                type="button"
                className="btn btn-accent"
                onClick={handleMicSendNow}
                disabled={!canSend || !micCombinedText}
                title="Atalho: Ctrl+Enter"
              >
                <Send size={14} />
                <span>Responder agora (Ctrl+Enter)</span>
              </button>
            </div>
          </div>

          {!speechSupported && (
            <div className="alert alert--error">
              Web Speech API nao suportada neste navegador. Use Chrome/Edge ou alterne
              para a aba Ouvir Entrevistador ou Ditado / Chat.
            </div>
          )}

          {micError && <div className="alert alert--error">{micError}</div>}

          <div className="live-transcript-box">
            {micCombinedText ? (
              <p className="live-transcript-text">
                <span>{micFinalText}</span>
                {micInterimText && (
                  <span className="live-transcript-interim"> {micInterimText}</span>
                )}
              </p>
            ) : (
              <p className="live-transcript-placeholder">
                {micListening
                  ? 'Ouvindo seu microfone... A transcricao parcial aparecera aqui ao vivo.'
                  : 'Clique em "Iniciar Escuta (Mic)" para treinar usando seu microfone.'}
              </p>
            )}
          </div>
        </div>
      )}

      {mode === 'manual' && (
        <div className="listener-pane" role="tabpanel">
          <div className="manual-editor">
            <textarea
              ref={manualTextareaRef}
              rows={3}
              className="manual-textarea"
              placeholder="Digite, cole o enunciado de live coding ou dite com Wispr Flow / Win+H..."
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
            />
          </div>

          <div className="listener-controls">
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={manualAutoSend}
                onChange={(e) => setManualAutoSend(e.target.checked)}
              />
              <span>Auto-enviar ao pausar digitacao/ditado (1.4s)</span>
            </label>

            <div className="listener-controls__right">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setManualText('')}
                disabled={!manualText}
              >
                <Trash2 size={14} />
                <span>Limpar</span>
              </button>
              <button
                type="button"
                className="btn btn-accent"
                onClick={handleManualSubmit}
                disabled={!canSend || !manualText.trim()}
                title="Atalho: Ctrl+Enter"
              >
                <Sparkles size={14} />
                <span>Sugerir Resposta (Ctrl+Enter)</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
