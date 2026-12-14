import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExportVaultResponse } from '../../shared/types.js';
import {
  ApiError,
  sanitizeNoEmDash,
  type SessionDetails,
} from './cliSession.js';
import { getVaultRoot } from './contextLoader.js';

export interface ExportVaultRequestBody {
  notes?: string;
  customSlug?: string;
}

function sanitizeSlug(raw: string): string {
  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  return normalized || 'entrevista';
}

function yamlQuote(value: string): string {
  const clean = sanitizeNoEmDash(value).replace(/\r?\n/g, ' ').replace(/"/g, '\\"');
  return `"${clean}"`;
}

function sourceToWikilink(relativePath: string, label: string): string {
  const noExt = relativePath.replace(/\.md$/i, '');
  return `[[${noExt}|${sanitizeNoEmDash(label)}]]`;
}

function formatDateLocal(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function exportSessionToVault(
  session: SessionDetails,
  body: ExportVaultRequestBody = {},
  vaultRoot: string | null = getVaultRoot(),
): Promise<ExportVaultResponse> {
  if (!vaultRoot || vaultRoot.trim().length === 0) {
    throw new ApiError(
      400,
      'Configure VAULT_DIR no arquivo .env para exportar resumos para o Obsidian.',
      'VAULT_NOT_CONFIGURED',
    );
  }
  const resolvedVault = path.resolve(vaultRoot);
  const entrevistasDir = path.resolve(resolvedVault, 'reunioes', 'entrevistas');
  const dirPrefix = entrevistasDir.endsWith(path.sep)
    ? entrevistasDir
    : entrevistasDir + path.sep;

  if (!entrevistasDir.startsWith(resolvedVault + path.sep)) {
    throw new ApiError(500, 'Invalid vault export directory', 'INVALID_VAULT_PATH');
  }

  await fs.mkdir(entrevistasDir, { recursive: true });

  const datePrefix = formatDateLocal(new Date());
  const rawSlugBase =
    typeof body.customSlug === 'string' && body.customSlug.trim().length > 0
      ? body.customSlug
      : [session.companyName, session.roleTitle].filter(Boolean).join('-') || 'entrevista';

  const slug = sanitizeSlug(rawSlugBase);
  let candidateName = `${datePrefix}-${slug}.md`;
  let targetPath = path.resolve(entrevistasDir, candidateName);

  let suffix = 2;
  while (await fileExists(targetPath)) {
    candidateName = `${datePrefix}-${slug}-${suffix}.md`;
    targetPath = path.resolve(entrevistasDir, candidateName);
    suffix++;
    if (suffix > 999) {
      throw new ApiError(500, 'Too many colliding export filenames', 'EXPORT_COLLISION');
    }
  }

  // Strict path traversal protection
  if (!targetPath.startsWith(dirPrefix)) {
    throw new ApiError(
      400,
      'Resolved export path escaped entrevistas directory',
      'PATH_TRAVERSAL_BLOCKED',
    );
  }

  const noteTitleLabel = [
    datePrefix,
    session.companyName || session.roleTitle || 'Entrevista',
  ]
    .filter(Boolean)
    .join(' ');

  const lines: string[] = [
    '---',
    'tipo: entrevista',
    `data: ${datePrefix}`,
    `empresa: ${yamlQuote(session.companyName || 'Nao informada')}`,
    `vaga: ${yamlQuote(session.roleTitle)}`,
    `idioma: ${session.info.language}`,
    `engine: ${session.info.engine}`,
    `modelo: ${yamlQuote(session.info.model)}`,
    `turnos: ${session.turns.length}`,
    'tags:',
    '  - entrevista',
    '  - interview-copilot',
    '---',
    '',
    `# Entrevista: ${sanitizeNoEmDash(session.roleTitle)}${session.companyName ? ` (${sanitizeNoEmDash(session.companyName)})` : ''}`,
    '',
    `- Data: ${datePrefix}`,
    `- Idioma: ${session.info.language}`,
    `- Engine / Modelo: \`${session.info.engine}\` / \`${sanitizeNoEmDash(session.info.model)}\``,
    `- Hub: [[reunioes/README|Reunioes]] | [[projetos/interview-copilot/README|Interview Copilot]]`,
    '',
  ];

  if (session.selectedSources.length > 0) {
    lines.push('## Contexto Selecionado');
    lines.push('');
    for (const src of session.selectedSources) {
      lines.push(`- ${sourceToWikilink(src.relativePath, src.label)} (\`${src.category}\`)`);
    }
    lines.push('');
  }

  if (body.notes && body.notes.trim().length > 0) {
    lines.push('## Notas Pos-Entrevista');
    lines.push('');
    lines.push(sanitizeNoEmDash(body.notes.trim()));
    lines.push('');
  }

  lines.push('## Perguntas e Sugestoes Registradas');
  lines.push('');

  if (session.turns.length === 0) {
    lines.push('Nenhuma pergunta registrada nesta sessao.');
    lines.push('');
  } else {
    session.turns.forEach((turn, idx) => {
      const s = turn.suggestion;
      const heading =
        s.detectedQuestion ||
        turn.transcript.slice(0, 120) ||
        `Turno ${idx + 1}`;
      lines.push(`### ${idx + 1}. ${sanitizeNoEmDash(heading)}`);
      lines.push('');
      lines.push(`- Fonte: \`${turn.source}\` | Latencia: ${turn.latencyMs}ms`);
      if (s.quickBullets.length > 0) {
        lines.push('- Bullets principais:');
        for (const bullet of s.quickBullets) {
          lines.push(`  - ${sanitizeNoEmDash(bullet)}`);
        }
      }
      if (s.portfolioCase) {
        const matchedSource = session.selectedSources.find(
          (src) => src.label === s.portfolioCase?.project,
        );
        const projectRef = matchedSource
          ? sourceToWikilink(matchedSource.relativePath, matchedSource.label)
          : sanitizeNoEmDash(s.portfolioCase.project);
        lines.push(
          `- Caso de portfolio (${projectRef}): ${sanitizeNoEmDash(s.portfolioCase.starSummary)}`,
        );
      }
      if (s.detailedAnswer) {
        lines.push('');
        lines.push(sanitizeNoEmDash(s.detailedAnswer));
      }
      if (s.followUpQuestion) {
        lines.push('');
        lines.push(`- Follow-up sugerido: ${sanitizeNoEmDash(s.followUpQuestion)}`);
      }
      lines.push('');
    });
  }

  const markdownContent = sanitizeNoEmDash(lines.join('\n'));
  await fs.writeFile(targetPath, markdownContent, {
    encoding: 'utf8',
    flag: 'wx',
  });

  const fileStem = candidateName.replace(/\.md$/i, '');
  const wikilink = `[[reunioes/entrevistas/${fileStem}|${sanitizeNoEmDash(noteTitleLabel)}]]`;

  return {
    savedPath: targetPath,
    wikilink,
  };
}
