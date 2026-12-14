import { useState } from 'react';
import { BookMarked, Check, Clock, Copy, MessageSquare } from 'lucide-react';
import type { ExportVaultResponse } from '../../../shared/types.ts';
import { formatSourceLabel, type TurnHistoryItem } from '../types/ui.ts';

interface HistorySidebarProps {
  turns: TurnHistoryItem[];
  selectedTurnId: string | null;
  onSelectTurn: (id: string) => void;
  sessionAvailable: boolean;
  isExporting: boolean;
  exportResult: ExportVaultResponse | null;
  onExportVault: (notes?: string) => void;
}

export function HistorySidebar({
  turns,
  selectedTurnId,
  onSelectTurn,
  sessionAvailable,
  isExporting,
  exportResult,
  onExportVault,
}: HistorySidebarProps) {
  const [notesOpen, setNotesOpen] = useState(false);
  const [postNotes, setPostNotes] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const handleCopyWikilink = async () => {
    if (!exportResult?.wikilink) {
      return;
    }
    try {
      await navigator.clipboard.writeText(exportResult.wikilink);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore clipboard error
    }
  };

  return (
    <aside className="panel history-sidebar" aria-label="Historico da Entrevista">
      <div className="history-sidebar__header">
        <div className="history-sidebar__title">
          <MessageSquare size={15} />
          <span>Historico ({turns.length})</span>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => onExportVault(postNotes.trim() || undefined)}
          disabled={!sessionAvailable || isExporting || turns.length === 0}
          title="Exporta resumo completo para reunioes/entrevistas/ no Segundo Cerebro"
        >
          <BookMarked size={14} />
          <span>
            {isExporting ? 'Salvando...' : 'Salvar no Segundo Cerebro'}
          </span>
        </button>
      </div>

      <div className="history-export-notes">
        <button
          type="button"
          className="btn-link"
          onClick={() => setNotesOpen((prev) => !prev)}
        >
          {notesOpen
            ? 'Ocultar anotacao pos-entrevista'
            : '+ Adicionar anotacao pos-entrevista (opcional)'}
        </button>
        {notesOpen && (
          <textarea
            rows={2}
            className="history-notes-input"
            placeholder="Ex: Feedback proprio, impressoes da entrevista, proximos passos..."
            value={postNotes}
            onChange={(e) => setPostNotes(e.target.value)}
          />
        )}
      </div>

      {exportResult && (
        <div className="export-success-box">
          <div className="export-success-box__row">
            <span className="export-success-label">Salvo no Vault:</span>
            <button
              type="button"
              className="btn-icon"
              onClick={handleCopyWikilink}
              title="Copiar wikilink"
            >
              {copiedLink ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
          <code className="export-wikilink">{exportResult.wikilink}</code>
        </div>
      )}

      <div className="history-list">
        {turns.length === 0 ? (
          <div className="history-empty">
            Nenhuma pergunta registrada nesta sessao ainda.
          </div>
        ) : (
          turns.map((item) => {
            const active = item.id === selectedTurnId;
            const title =
              item.suggestion?.detectedQuestion?.trim() || item.transcript;
            const ignored =
              item.status === 'completed' &&
              item.suggestion &&
              !item.suggestion.isQuestion;

            return (
              <button
                key={item.id}
                type="button"
                className={`history-item ${active ? 'history-item--active' : ''}`}
                onClick={() => onSelectTurn(item.id)}
              >
                <div className="history-item__top">
                  <span className="history-item__num">#{item.turnNumber}</span>
                  <span className="history-item__source">
                    {formatSourceLabel(item.source)}
                  </span>
                  {item.latencyMs !== undefined && (
                    <span className="history-item__latency">
                      <Clock size={11} />
                      {(item.latencyMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>

                <p className="history-item__question">{title}</p>

                <div className="history-item__bottom">
                  {item.status === 'streaming' && (
                    <span className="mini-badge mini-badge--ok">Ao vivo</span>
                  )}
                  {item.status === 'error' && (
                    <span className="mini-badge mini-badge--warn">Erro</span>
                  )}
                  {ignored && <span className="mini-badge">Ignorada</span>}
                  {item.suggestion?.portfolioCase?.project && (
                    <span className="mini-badge mini-badge--star">
                      {item.suggestion.portfolioCase.project}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
