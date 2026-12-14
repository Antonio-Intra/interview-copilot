import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  FolderGit2,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  BookOpen,
} from 'lucide-react';
import {
  MODELS_BY_ENGINE,
  type AllowedModel,
  type CliEngine,
  type ContextSource,
  type HealthResponse,
  type SessionInfo,
  type SessionLanguage,
  type SessionStatus,
} from '../../../shared/types.ts';
import { formatSessionStatusLabel } from '../types/ui.ts';

export interface SessionSetupFormState {
  engine: CliEngine;
  model: AllowedModel;
  roleTitle: string;
  companyName: string;
  language: SessionLanguage;
  jobDescription: string;
  extraNotes: string;
  selectedSourceIds: string[];
}

interface SessionSetupPanelProps {
  form: SessionSetupFormState;
  onChangeForm: (updater: (prev: SessionSetupFormState) => SessionSetupFormState) => void;
  sources: ContextSource[];
  sourcesLoading: boolean;
  sourcesError: string | null;
  vaultAvailable: boolean;
  privacyFilterActive: boolean;
  onReloadSources: () => void;
  health: HealthResponse | null;
  session: SessionInfo | null;
  sessionStatus: SessionStatus | null;
  isStarting: boolean;
  isClosing: boolean;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onStartSession: () => void;
  onCloseSession: () => void;
}

function formatModelOptionLabel(model: AllowedModel): string {
  switch (model) {
    case 'Gemini 4 Hydrogen (Low)':
      return 'Gemini 4 Hydrogen (Low) - Mais rapido (~1.4s, padrao)';
    case 'Gemini 4 Hydrogen (Medium)':
      return 'Gemini 4 Hydrogen (Medium) - Equilibrado';
    case 'Gemini 4 Hydrogen (High)':
      return 'Gemini 4 Hydrogen (High) - Mais profundo';
    case 'Gemini 4 Carbon (Low)':
      return 'Gemini 4 Carbon (Low) - Rapido';
    case 'Gemini 4 Carbon (Medium)':
      return 'Gemini 4 Carbon (Medium) - Equilibrado';
    case 'Gemini 4 Carbon (High)':
      return 'Gemini 4 Carbon (High) - Raciocinio avancado';
    case 'Gemini 4 Neon (Low)':
      return 'Gemini 4 Neon (Low) - Alta capacidade (rapido)';
    case 'Gemini 4 Neon (High)':
      return 'Gemini 4 Neon (High) - Maxima capacidade';
    case 'Claude Sonnet 5.5 (Low)':
      return 'Claude Sonnet 5.5 (Low) - Rapido';
    case 'Claude Sonnet 5.5 (Medium)':
      return 'Claude Sonnet 5.5 (Medium) - Equilibrado';
    case 'haiku':
      return 'haiku - Mais rapido';
    case 'sonnet':
      return 'sonnet - Equilibrado';
    default:
      return model;
  }
}

function getStatusBadgeClass(status: SessionStatus | null): string {
  switch (status) {
    case 'ready':
      return 'status-pill status-pill--ready';
    case 'warming':
      return 'status-pill status-pill--warming';
    case 'busy':
      return 'status-pill status-pill--busy';
    case 'error':
      return 'status-pill status-pill--error';
    default:
      return 'status-pill status-pill--idle';
  }
}

export function SessionSetupPanel({
  form,
  onChangeForm,
  sources,
  sourcesLoading,
  sourcesError,
  vaultAvailable,
  privacyFilterActive,
  onReloadSources,
  health,
  session,
  sessionStatus,
  isStarting,
  isClosing,
  collapsed,
  onToggleCollapsed,
  onStartSession,
  onCloseSession,
}: SessionSetupPanelProps) {
  const [privateOpen, setPrivateOpen] = useState(false);

  const isSessionActive =
    session !== null && sessionStatus !== 'closed' && sessionStatus !== null;
  const availableModels = MODELS_BY_ENGINE[form.engine];

  const publicSources = sources.filter((s) => !s.privateByDefault);
  const privateSources = sources.filter((s) => s.privateByDefault);
  const selectedSet = new Set(form.selectedSourceIds);
  const selectedCount = sources.filter((s) => selectedSet.has(s.id)).length;
  const selectedChars = sources
    .filter((s) => selectedSet.has(s.id))
    .reduce((sum, s) => sum + s.charCount, 0);
  const privateSelectedCount = privateSources.filter((s) =>
    selectedSet.has(s.id),
  ).length;

  const toggleSource = (id: string) => {
    onChangeForm((prev) => {
      const exists = prev.selectedSourceIds.includes(id);
      return {
        ...prev,
        selectedSourceIds: exists
          ? prev.selectedSourceIds.filter((item) => item !== id)
          : [...prev.selectedSourceIds, id],
      };
    });
  };

  const selectAllPublic = () => {
    const publicIds = publicSources.map((s) => s.id);
    onChangeForm((prev) => {
      const privateKept = prev.selectedSourceIds.filter((id) =>
        privateSources.some((ps) => ps.id === id),
      );
      return {
        ...prev,
        selectedSourceIds: [...publicIds, ...privateKept],
      };
    });
  };

  const clearPublic = () => {
    onChangeForm((prev) => ({
      ...prev,
      selectedSourceIds: prev.selectedSourceIds.filter((id) =>
        privateSources.some((ps) => ps.id === id),
      ),
    }));
  };

  const handleEngineChange = (engine: CliEngine) => {
    const nextModels = MODELS_BY_ENGINE[engine];
    const defaultModel =
      engine === 'agy' ? 'Gemini 4 Hydrogen (Low)' : nextModels[0];
    onChangeForm((prev) => ({
      ...prev,
      engine,
      model: defaultModel,
    }));
  };

  const canStart =
    !isSessionActive &&
    !isStarting &&
    form.roleTitle.trim().length > 0 &&
    form.jobDescription.trim().length > 0;

  return (
    <section className="panel setup-panel" aria-label="Configuracao da Sessao">
      <div className="setup-panel__header">
        <div className="setup-panel__title-group">
          <button
            type="button"
            className="btn-ghost btn-collapse"
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            <span>Configuracao da Sessao</span>
          </button>

          {collapsed && (
            <div className="setup-summary">
              <span className="summary-chip">
                {form.engine === 'agy' ? 'Antigravity (agy)' : 'Claude Code (claude)'}:{' '}
                <strong>{form.model}</strong>
              </span>
              {form.roleTitle && (
                <span className="summary-chip">
                  {form.roleTitle}
                  {form.companyName ? ` @ ${form.companyName}` : ''}
                </span>
              )}
              <span className="summary-chip">
                {selectedCount} fontes ({selectedChars.toLocaleString('pt-BR')} chars)
              </span>
            </div>
          )}
        </div>

        <div className="setup-panel__actions">
          <span className={getStatusBadgeClass(sessionStatus)}>
            <span className="status-dot" />
            {formatSessionStatusLabel(sessionStatus)}
          </span>

          {isSessionActive ? (
            <button
              type="button"
              className="btn btn-danger"
              onClick={onCloseSession}
              disabled={isClosing}
            >
              <Square size={14} />
              <span>{isClosing ? 'Encerrando...' : 'Encerrar Sessao'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={onStartSession}
              disabled={!canStart}
            >
              <Play size={14} />
              <span>
                {isStarting ? 'Aquecendo CLI...' : 'Iniciar Sessao ao Vivo'}
              </span>
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="setup-panel__body">
          <div className="setup-grid">
            <div className="setup-column">
              <div className="field-card">
                <div className="field-card__header">
                  <div className="field-card__title">
                    <Cpu size={15} />
                    <span>Motor CLI (usa sua propria cota, zero API key)</span>
                  </div>
                  {health && (
                    <div className="engine-availability">
                      <span
                        className={`mini-badge ${health.engines.agy ? 'mini-badge--ok' : 'mini-badge--warn'}`}
                      >
                        agy: {health.engines.agy ? 'disponivel' : 'nao encontrado'}
                      </span>
                      <span
                        className={`mini-badge ${health.engines.claude ? 'mini-badge--ok' : 'mini-badge--warn'}`}
                      >
                        claude: {health.engines.claude ? 'disponivel' : 'nao encontrado'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="form-row-2">
                  <label className="field">
                    <span className="field__label">Motor CLI</span>
                    <select
                      value={form.engine}
                      disabled={isSessionActive || isStarting}
                      onChange={(e) => handleEngineChange(e.target.value as CliEngine)}
                    >
                      <option value="agy">Antigravity (agy)</option>
                      <option value="claude">Claude Code (claude)</option>
                    </select>
                  </label>

                  <label className="field">
                    <span className="field__label">Modelo</span>
                    <select
                      value={form.model}
                      disabled={isSessionActive || isStarting}
                      onChange={(e) =>
                        onChangeForm((prev) => ({
                          ...prev,
                          model: e.target.value as AllowedModel,
                        }))
                      }
                    >
                      {availableModels.map((modelName) => (
                        <option key={modelName} value={modelName}>
                          {formatModelOptionLabel(modelName)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              <div className="field-card">
                <div className="form-row-3">
                  <label className="field">
                    <span className="field__label">Cargo / Vaga *</span>
                    <input
                      type="text"
                      placeholder="Ex: Engenheiro de IA Junior"
                      value={form.roleTitle}
                      disabled={isSessionActive || isStarting}
                      onChange={(e) =>
                        onChangeForm((prev) => ({ ...prev, roleTitle: e.target.value }))
                      }
                    />
                  </label>

                  <label className="field">
                    <span className="field__label">Empresa</span>
                    <input
                      type="text"
                      placeholder="Ex: Empresa Exemplo"
                      value={form.companyName}
                      disabled={isSessionActive || isStarting}
                      onChange={(e) =>
                        onChangeForm((prev) => ({
                          ...prev,
                          companyName: e.target.value,
                        }))
                      }
                    />
                  </label>

                  <label className="field">
                    <span className="field__label">Idioma</span>
                    <select
                      value={form.language}
                      disabled={isSessionActive || isStarting}
                      onChange={(e) =>
                        onChangeForm((prev) => ({
                          ...prev,
                          language: e.target.value as SessionLanguage,
                        }))
                      }
                    >
                      <option value="pt-BR">pt-BR (Portugues)</option>
                      <option value="en-US">en-US (English)</option>
                    </select>
                  </label>
                </div>

                <label className="field">
                  <span className="field__label">Descricao da Vaga *</span>
                  <textarea
                    rows={4}
                    placeholder="Cole os requisitos, stack, responsabilidades e diferenciais da vaga..."
                    value={form.jobDescription}
                    disabled={isSessionActive || isStarting}
                    onChange={(e) =>
                      onChangeForm((prev) => ({
                        ...prev,
                        jobDescription: e.target.value,
                      }))
                    }
                  />
                </label>

                <label className="field">
                  <span className="field__label">Notas extras (opcional)</span>
                  <textarea
                    rows={2}
                    placeholder="Ex: Foco em arquitetura, latencia, trade-offs, ou pontos que quer destacar..."
                    value={form.extraNotes}
                    disabled={isSessionActive || isStarting}
                    onChange={(e) =>
                      onChangeForm((prev) => ({
                        ...prev,
                        extraNotes: e.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="setup-column">
              <div className="field-card context-card">
                <div className="field-card__header">
                  <div className="field-card__title">
                    <BookOpen size={15} />
                    <span>Contexto do Segundo Cerebro</span>
                    {privacyFilterActive && (
                      <span className="mini-badge mini-badge--ok">
                        Filtro de privacidade ativo
                      </span>
                    )}
                  </div>
                  <div className="context-card__controls">
                    <button
                      type="button"
                      className="btn-link"
                      onClick={selectAllPublic}
                      disabled={isSessionActive || isStarting || publicSources.length === 0}
                    >
                      Marcar publicas
                    </button>
                    <button
                      type="button"
                      className="btn-link"
                      onClick={clearPublic}
                      disabled={isSessionActive || isStarting}
                    >
                      Limpar
                    </button>
                    <button
                      type="button"
                      className="btn-icon"
                      title="Recarregar fontes do vault"
                      onClick={onReloadSources}
                      disabled={sourcesLoading}
                    >
                      <RefreshCw size={13} className={sourcesLoading ? 'spin' : ''} />
                    </button>
                  </div>
                </div>

                <div className="context-stats">
                  <span>
                    Selecionadas: <strong>{selectedCount}</strong> de {sources.length}{' '}
                    fontes
                  </span>
                  <span>
                    Total: <strong>{selectedChars.toLocaleString('pt-BR')}</strong> chars
                  </span>
                </div>

                {sourcesError && (
                  <div className="alert alert--error">{sourcesError}</div>
                )}

                {!sourcesLoading && !vaultAvailable && !sourcesError && (
                  <div className="alert alert--warn">
                    <span>
                      Contexto do Obsidian/Vault nao configurado (opcional). Voce pode
                      definir <code>VAULT_DIR=...</code> no arquivo <code>.env</code> se
                      quiser carregar seus projetos automaticamente, ou iniciar a sessao
                      normalmente usando apenas a descricao da vaga e notas extras.
                    </span>
                  </div>
                )}

                <div className="source-list" role="group" aria-label="Fontes publicas">
                  {sourcesLoading && sources.length === 0 && (
                    <div className="muted-placeholder">Carregando fontes do vault...</div>
                  )}
                  {publicSources.map((src) => {
                    const checked = selectedSet.has(src.id);
                    return (
                      <label
                        key={src.id}
                        className={`source-item ${checked ? 'source-item--checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isSessionActive || isStarting}
                          onChange={() => toggleSource(src.id)}
                        />
                        <span className="source-item__icon">
                          {src.category === 'projeto' ? (
                            <FolderGit2 size={14} />
                          ) : (
                            <BookOpen size={14} />
                          )}
                        </span>
                        <span className="source-item__main">
                          <span className="source-item__label">{src.label}</span>
                          <span className="source-item__path">{src.relativePath}</span>
                        </span>
                        <span className="source-item__meta">
                          <span className="category-tag">{src.category}</span>
                          <span className="char-count">
                            {src.charCount.toLocaleString('pt-BR')} chars
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>

                {privateSources.length > 0 && (
                  <div className="private-sources-box">
                    <button
                      type="button"
                      className="private-sources-toggle"
                      onClick={() => setPrivateOpen((prev) => !prev)}
                      aria-expanded={privateOpen}
                    >
                      <span className="private-sources-toggle__left">
                        <Lock size={14} />
                        <span>Fontes privadas (desmarcadas por padrao)</span>
                        {privateSelectedCount > 0 && (
                          <span className="mini-badge mini-badge--warn">
                            {privateSelectedCount} ativa(s)
                          </span>
                        )}
                      </span>
                      {privateOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                    </button>

                    {privateOpen && (
                      <div className="private-sources-content">
                        <div className="privacy-warning">
                          <ShieldAlert size={16} />
                          <span>
                            <strong>Aviso de privacidade:</strong> nunca vaze dados de
                            clientes ou projetos internos confidenciais em entrevistas
                            externas. Marque apenas se o contexto for estritamente
                            permitido.
                          </span>
                        </div>

                        <div className="source-list source-list--private">
                          {privateSources.map((src) => {
                            const checked = selectedSet.has(src.id);
                            return (
                              <label
                                key={src.id}
                                className={`source-item ${checked ? 'source-item--checked-warn' : ''}`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={isSessionActive || isStarting}
                                  onChange={() => toggleSource(src.id)}
                                />
                                <span className="source-item__icon">
                                  <Lock size={14} />
                                </span>
                                <span className="source-item__main">
                                  <span className="source-item__label">{src.label}</span>
                                  <span className="source-item__path">
                                    {src.relativePath}
                                  </span>
                                </span>
                                <span className="source-item__meta">
                                  <span className="char-count">
                                    {src.charCount.toLocaleString('pt-BR')} chars
                                  </span>
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
