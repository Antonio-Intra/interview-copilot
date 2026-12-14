import { useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Check,
  ChevronRight,
  Copy,
  HelpCircle,
  MessageSquareQuote,
  Radio,
  Sparkles,
} from 'lucide-react';
import { formatSourceLabel, type TurnHistoryItem } from '../types/ui.ts';

interface SuggestionCardProps {
  turn: TurnHistoryItem | null;
  isViewingHistory: boolean;
  sessionReady: boolean;
  onBackToLatest: () => void;
  onForceAnswer: (transcript: string) => void;
}

export function SuggestionCard({
  turn,
  isViewingHistory,
  sessionReady,
  onBackToLatest,
  onForceAnswer,
}: SuggestionCardProps) {
  const [copied, setCopied] = useState(false);

  if (!turn) {
    return (
      <section className="panel suggestion-panel suggestion-panel--empty">
        <div className="empty-state">
          <div className="empty-state__icon">
            <Sparkles size={26} />
          </div>
          <h2>Pronto para assistir sua entrevista ao vivo</h2>
          <p>
            Configure a vaga e inicie a sessao acima. Em seguida, use o microfone, o
            audio da aba (Meet/Teams/Zoom) ou ditado manual para receber topicos
            instantaneos, casos STAR do seu portfolio e respostas naturais.
          </p>
          <div className="empty-state__hints">
            <span>Atalho rapido: Ctrl+Enter para responder na hora</span>
            <span>100% cota CLI local + transcricao gratuita</span>
          </div>
        </div>
      </section>
    );
  }

  const suggestion = turn.suggestion;

  const handleCopy = async () => {
    const textToCopy = suggestion
      ? [
          suggestion.detectedQuestion
            ? `Pergunta: ${suggestion.detectedQuestion}`
            : '',
          suggestion.quickBullets.length > 0
            ? `Topicos:\n${suggestion.quickBullets.map((b) => `- ${b}`).join('\n')}`
            : '',
          suggestion.portfolioCase
            ? `Case (${suggestion.portfolioCase.project}): ${suggestion.portfolioCase.starSummary}`
            : '',
          suggestion.detailedAnswer
            ? `Resposta:\n${suggestion.detailedAnswer}`
            : '',
          suggestion.followUpQuestion
            ? `Pergunta de retorno: ${suggestion.followUpQuestion}`
            : '',
        ]
          .filter(Boolean)
          .join('\n\n')
      : turn.streamingText;

    if (!textToCopy) {
      return;
    }

    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section className="panel suggestion-panel" aria-live="polite">
      <div className="suggestion-panel__topbar">
        <div className="suggestion-meta">
          <span className="turn-badge">Turno #{turn.turnNumber}</span>
          <span className="mini-badge">{formatSourceLabel(turn.source)}</span>
          {turn.latencyMs !== undefined && (
            <span className="mini-badge mini-badge--ok">
              {(turn.latencyMs / 1000).toFixed(2)}s
            </span>
          )}
          {turn.status === 'streaming' && (
            <span className="streaming-pill">
              <Radio size={13} className="pulse-icon" />
              <span>Gerando sugestao em tempo real...</span>
            </span>
          )}
        </div>

        <div className="suggestion-actions">
          {isViewingHistory && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onBackToLatest}
            >
              Voltar para resposta ao vivo
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleCopy}
            disabled={!suggestion && !turn.streamingText}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? 'Copiado' : 'Copiar'}</span>
          </button>
        </div>
      </div>

      {turn.status === 'error' && (
        <div className="alert alert--error">
          <AlertCircle size={16} />
          <span>{turn.errorMessage || 'Erro ao gerar resposta do CLI.'}</span>
        </div>
      )}

      {turn.status === 'streaming' && (
        <div className="streaming-box">
          <div className="detected-question-card">
            <span className="section-eyebrow">Transcricao enviada</span>
            <p className="detected-question-text">{turn.transcript}</p>
          </div>
          <div className="streaming-preview">
            <span className="section-eyebrow">Stream ao vivo</span>
            <pre className="streaming-pre">
              {turn.streamingText || 'Aguardando primeiro token do CLI...'}
            </pre>
          </div>
        </div>
      )}

      {turn.status === 'completed' && suggestion && !suggestion.isQuestion && (
        <div className="ignored-turn-card">
          <div className="ignored-turn-card__top">
            <span className="ignored-pill">Fala informal ignorada</span>
            <button
              type="button"
              className="btn btn-accent btn-sm"
              disabled={!sessionReady}
              onClick={() => onForceAnswer(turn.transcript)}
            >
              <Sparkles size={14} />
              <span>Gerar sugestao mesmo assim</span>
            </button>
          </div>
          <p className="ignored-turn-transcript">&quot;{turn.transcript}&quot;</p>
        </div>
      )}

      {turn.status === 'completed' && suggestion && suggestion.isQuestion && (
        <div className="structured-content">
          <div className="detected-question-card">
            <div className="section-eyebrow-row">
              <MessageSquareQuote size={14} />
              <span className="section-eyebrow">Pergunta detectada</span>
            </div>
            <h2 className="detected-question-text">
              {suggestion.detectedQuestion || turn.transcript}
            </h2>
          </div>

          {suggestion.quickBullets.length > 0 && (
            <div className="bullets-card">
              <span className="section-eyebrow">
                3 Topicos-Chave (Bater o Olho)
              </span>
              <ul className="quick-bullets-list">
                {suggestion.quickBullets.map((bullet, idx) => (
                  <li key={idx} className="quick-bullet-item">
                    <span className="quick-bullet-index">{idx + 1}</span>
                    <span className="quick-bullet-text">{bullet}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {suggestion.portfolioCase &&
            (suggestion.portfolioCase.project ||
              suggestion.portfolioCase.starSummary) && (
              <div className="star-card">
                <div className="star-card__header">
                  <div className="section-eyebrow-row">
                    <Briefcase size={15} />
                    <span className="section-eyebrow">
                      Case Real do Seu Portfolio (STAR)
                    </span>
                  </div>
                  {suggestion.portfolioCase.project && (
                    <span className="star-project-badge">
                      {suggestion.portfolioCase.project}
                    </span>
                  )}
                </div>
                <p className="star-summary-text">
                  {suggestion.portfolioCase.starSummary}
                </p>
              </div>
            )}

          {(suggestion.detailedAnswer || suggestion.followUpQuestion) && (
            <details className="detailed-accordion">
              <summary className="detailed-accordion__summary">
                <ChevronRight size={16} className="accordion-chevron" />
                <span>Resposta Detalhada + Pergunta de Retorno</span>
              </summary>
              <div className="detailed-accordion__body">
                {suggestion.detailedAnswer && (
                  <div className="detailed-answer-block">
                    <span className="section-eyebrow">Fala sugerida (1a pessoa)</span>
                    <p className="detailed-answer-text">
                      {suggestion.detailedAnswer}
                    </p>
                  </div>
                )}

                {suggestion.followUpQuestion && (
                  <div className="followup-block">
                    <div className="section-eyebrow-row">
                      <HelpCircle size={14} />
                      <span className="section-eyebrow">Pergunta de Retorno</span>
                    </div>
                    <p className="followup-text">{suggestion.followUpQuestion}</p>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
