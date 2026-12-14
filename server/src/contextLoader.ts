import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  ContextCategory,
  ContextSource,
  ContextSourcesResponse,
} from '../../shared/types.js';

export const MAX_CHARS_PER_SOURCE = 4000;
export const MAX_GLOBAL_CONTEXT_CHARS = 24000;

const NEVER_EXPOSED_DIRS = new Set([
  'diario',
  'inbox',
  'pessoas',
  'empresas',
  'arquivo',
  'node_modules',
  '.git',
  '.obsidian',
  '.trash',
]);

const GENERIC_PRIVATE_FOLDERS = [
  'clientes',
  'clients',
  'financas',
  'finance',
  'deals',
  'pessoal',
  'personal',
  'private',
  'internal',
  'confidential',
  'empresa',
  'company',
] as const;

const SECRET_PATH_PATTERN =
  /(^|[\\/._-])(secret|secrets|credential|credentials|password|passwords|token|tokens|private-key|\.env)($|[\\/._-])/i;

const SECRET_LINE_PATTERN =
  /(?:^|[\s"'`*`])[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY)["'`*]*\s*[:=]\s*\S+/i;

const PEM_PRIVATE_KEY_BEGIN = /-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/i;
const PEM_PRIVATE_KEY_END = /-----END\s+[A-Z0-9\s]*PRIVATE KEY-----/i;

const INLINE_KEY_PATTERNS: readonly RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /sk-(?:proj-|ant-|live-|test-)?[0-9A-Za-z_-]{16,}/g,
  /gh[pousr]_[0-9A-Za-z]{20,}/g,
  /xox[baprs]-[0-9A-Za-z-]{10,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /Bearer\s+[A-Za-z0-9._-]{20,}/gi,
];

export interface CatalogEntry {
  source: ContextSource;
  absolutePath: string;
  redactedContent: string;
}

export interface ContextCatalog {
  vaultRoot: string;
  vaultAvailable: boolean;
  entries: Map<string, CatalogEntry>;
  sources: ContextSource[];
}

export function getVaultRoot(): string | null {
  const configured =
    process.env.VAULT_DIR?.trim() ||
    process.env.INTERVIEW_COPILOT_VAULT_ROOT?.trim() ||
    process.env.VAULT_ROOT?.trim() ||
    '';
  return configured.length > 0 ? configured : null;
}

export function getPrivateFolders(): Set<string> {
  const result = new Set<string>(GENERIC_PRIVATE_FOLDERS);
  const raw = process.env.PRIVATE_FOLDERS?.trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const cleaned = part.trim().toLowerCase();
      if (cleaned) {
        result.add(cleaned);
      }
    }
  }
  return result;
}

export function redactSecrets(input: string): string {
  const lines = input.split(/\r?\n/);
  const cleaned: string[] = [];
  let inPrivateKeyBlock = false;

  for (const line of lines) {
    if (inPrivateKeyBlock) {
      if (PEM_PRIVATE_KEY_END.test(line)) {
        inPrivateKeyBlock = false;
      }
      continue;
    }

    if (PEM_PRIVATE_KEY_BEGIN.test(line)) {
      cleaned.push('[REDACTED_PRIVATE_KEY]');
      if (!PEM_PRIVATE_KEY_END.test(line)) {
        inPrivateKeyBlock = true;
      }
      continue;
    }

    if (SECRET_LINE_PATTERN.test(line)) {
      cleaned.push('[REDACTED_SECRET_LINE]');
      continue;
    }

    let safeLine = line;
    for (const pattern of INLINE_KEY_PATTERNS) {
      safeLine = safeLine.replace(pattern, '[REDACTED]');
    }
    cleaned.push(safeLine);
  }

  return cleaned.join('\n');
}

function isInsideRoot(targetPath: string, rootPath: string): boolean {
  const resolvedRoot = path.resolve(rootPath);
  const resolvedTarget = path.resolve(targetPath);
  const normalizedRoot = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : resolvedRoot + path.sep;
  return resolvedTarget.startsWith(normalizedRoot);
}

function isStrictlyBlockedPath(relativeOrSlug: string): boolean {
  const segments = relativeOrSlug.split(/[\\/]+/).filter(Boolean);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (NEVER_EXPOSED_DIRS.has(lower)) {
      return true;
    }
    if (lower === '.env' || lower.startsWith('.env.')) {
      return true;
    }
  }
  return false;
}

function isPrivateByDefault(
  slug: string,
  relativePath: string,
  privateFolders: Set<string>,
): boolean {
  const lowerSlug = slug.toLowerCase();
  if (privateFolders.has(lowerSlug)) {
    return true;
  }

  const segments = relativePath
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean);
  for (const seg of segments) {
    const stem = seg.endsWith('.md') ? seg.slice(0, -3) : seg;
    if (privateFolders.has(seg) || privateFolders.has(stem)) {
      return true;
    }
  }

  return SECRET_PATH_PATTERN.test(relativePath);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isRegularFileInsideRoot(
  targetPath: string,
  vaultRoot: string,
): Promise<boolean> {
  if (!isInsideRoot(targetPath, vaultRoot)) {
    return false;
  }
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return false;
    }
    const [realTarget, realRoot] = await Promise.all([
      fs.realpath(targetPath),
      fs.realpath(vaultRoot),
    ]);
    return isInsideRoot(realTarget, realRoot);
  } catch {
    return false;
  }
}

async function resolveProjectMarkdownFile(
  projectDir: string,
  vaultRoot: string,
): Promise<string | null> {
  const readmePath = path.join(projectDir, 'README.md');
  if (await isRegularFileInsideRoot(readmePath, vaultRoot)) {
    return readmePath;
  }

  const entries = await fs.readdir(projectDir, { withFileTypes: true });
  const mdFiles = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const fileName of mdFiles) {
    if (isStrictlyBlockedPath(fileName) || SECRET_PATH_PATTERN.test(fileName)) {
      continue;
    }
    const candidate = path.join(projectDir, fileName);
    if (await isRegularFileInsideRoot(candidate, vaultRoot)) {
      return candidate;
    }
  }

  return null;
}

async function loadEntry(
  id: string,
  label: string,
  category: ContextCategory,
  absolutePath: string,
  vaultRoot: string,
  privateFolders: Set<string>,
): Promise<CatalogEntry | null> {
  if (!(await isRegularFileInsideRoot(absolutePath, vaultRoot))) {
    return null;
  }

  const relativePath = path
    .relative(path.resolve(vaultRoot), path.resolve(absolutePath))
    .replace(/\\/g, '/');

  if (isStrictlyBlockedPath(relativePath)) {
    return null;
  }

  let raw: string;
  try {
    raw = await fs.readFile(absolutePath, 'utf8');
  } catch {
    return null;
  }

  const redactedContent = redactSecrets(raw).trim();
  const privateDefault = isPrivateByDefault(label, relativePath, privateFolders);

  const source: ContextSource = {
    id,
    label,
    category,
    relativePath,
    privateByDefault: privateDefault,
    enabledByDefault: !privateDefault,
    charCount: redactedContent.length,
  };

  return {
    source,
    absolutePath: path.resolve(absolutePath),
    redactedContent,
  };
}

export async function loadContextCatalog(
  vaultRoot: string | null = getVaultRoot(),
): Promise<ContextCatalog> {
  const entries = new Map<string, CatalogEntry>();
  if (!vaultRoot || vaultRoot.trim().length === 0) {
    return {
      vaultRoot: '',
      vaultAvailable: false,
      entries,
      sources: [],
    };
  }

  const resolvedVault = path.resolve(vaultRoot);
  const vaultAvailable = await pathExists(resolvedVault);

  if (!vaultAvailable) {
    return {
      vaultRoot: resolvedVault,
      vaultAvailable: false,
      entries,
      sources: [],
    };
  }

  const privateFolders = getPrivateFolders();

  const projetosDir = path.join(resolvedVault, 'projetos');
  if (await pathExists(projetosDir)) {
    const dirEntries = await fs.readdir(projetosDir, { withFileTypes: true });
    const projectDirs = dirEntries
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const slug of projectDirs) {
      if (isStrictlyBlockedPath(slug)) {
        continue;
      }
      const projectDir = path.join(projetosDir, slug);
      const mdPath = await resolveProjectMarkdownFile(projectDir, resolvedVault);
      if (!mdPath) {
        continue;
      }
      const id = `projeto:${slug}`;
      const loaded = await loadEntry(
        id,
        slug,
        'projeto',
        mdPath,
        resolvedVault,
        privateFolders,
      );
      if (loaded) {
        entries.set(id, loaded);
      }
    }
  }

  const wikiDir = path.join(resolvedVault, 'conhecimento', 'wiki');
  if (await pathExists(wikiDir)) {
    const wikiFiles = await fs.readdir(wikiDir, { withFileTypes: true });
    const mdFiles = wikiFiles
      .filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.md'))
      .map((f) => f.name)
      .sort((a, b) => a.localeCompare(b));

    for (const fileName of mdFiles) {
      if (fileName.toLowerCase() === 'readme.md') {
        continue;
      }
      if (isStrictlyBlockedPath(fileName)) {
        continue;
      }
      const slug = fileName.slice(0, -3);
      const id = `wiki:${slug}`;
      const filePath = path.join(wikiDir, fileName);
      const loaded = await loadEntry(
        id,
        slug,
        'wiki',
        filePath,
        resolvedVault,
        privateFolders,
      );
      if (loaded) {
        entries.set(id, loaded);
      }
    }
  }

  const sources = Array.from(entries.values()).map((entry) => entry.source);

  return {
    vaultRoot: resolvedVault,
    vaultAvailable: true,
    entries,
    sources,
  };
}

export async function getContextSourcesResponse(
  includePrivate = true,
  vaultRoot: string | null = getVaultRoot(),
): Promise<ContextSourcesResponse> {
  const catalog = await loadContextCatalog(vaultRoot);
  const filteredSources = includePrivate
    ? catalog.sources
    : catalog.sources.filter((s) => !s.privateByDefault);

  return {
    privacyFilterActive: true,
    vaultAvailable: catalog.vaultAvailable,
    sources: filteredSources,
  };
}

export interface ContextBundleResult {
  contextText: string;
  includedSources: ContextSource[];
  invalidSourceIds: string[];
}

export async function buildContextBundle(
  selectedSourceIds: string[],
  vaultRoot: string | null = getVaultRoot(),
): Promise<ContextBundleResult> {
  const catalog = await loadContextCatalog(vaultRoot);
  const uniqueIds = Array.from(new Set(selectedSourceIds));

  const invalidSourceIds: string[] = [];
  const validEntries: CatalogEntry[] = [];

  for (const id of uniqueIds) {
    const entry = catalog.entries.get(id);
    if (!entry) {
      invalidSourceIds.push(id);
    } else {
      validEntries.push(entry);
    }
  }

  if (invalidSourceIds.length > 0) {
    return {
      contextText: '',
      includedSources: [],
      invalidSourceIds,
    };
  }

  const sections: string[] = [];
  const includedSources: ContextSource[] = [];
  let totalChars = 0;

  for (const entry of validEntries) {
    const remainingGlobal = MAX_GLOBAL_CONTEXT_CHARS - totalChars;
    if (remainingGlobal <= 200) {
      break;
    }

    const budget = Math.min(MAX_CHARS_PER_SOURCE, remainingGlobal);
    const body =
      entry.redactedContent.length > budget
        ? entry.redactedContent.slice(0, budget - 20) + '\n[...truncated]'
        : entry.redactedContent;

    const section = [
      `<source id="${entry.source.id}" category="${entry.source.category}" path="${entry.source.relativePath}">`,
      body,
      '</source>',
    ].join('\n');

    sections.push(section);
    includedSources.push(entry.source);
    totalChars += section.length + 2;
  }

  return {
    contextText: sections.join('\n\n'),
    includedSources,
    invalidSourceIds: [],
  };
}
