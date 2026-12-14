import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_SERVER_HOST,
  DEFAULT_SERVER_PORT,
  MAX_TRANSCRIBE_BYTES,
  type ApiErrorResponse,
  type AskRequest,
  type AskSource,
  type HealthResponse,
  type SessionLanguage,
  type SseDeltaEvent,
  type SseDoneEvent,
  type SseErrorEvent,
  type SseStructuredEvent,
  type StartSessionRequest,
  type TranscribeRequest,
} from '../../shared/types.js';
import {
  ApiError,
  askSessionTurn,
  checkEngines,
  closeAllSessions,
  closeSession,
  createWarmSession,
  getActiveSessionCount,
  getSessionDetails,
  getSessionInfo,
} from './cliSession.js';
import {
  buildContextBundle,
  getContextSourcesResponse,
} from './contextLoader.js';
import {
  getTranscribeStatus,
  preloadWhisperPipeline,
  transcribeWavBuffer,
} from './transcriber.js';
import {
  exportSessionToVault,
  type ExportVaultRequestBody,
} from './vaultExporter.js';

const NORMAL_JSON_LIMIT_BYTES = 100 * 1024; // 100 KB
const TRANSCRIBE_JSON_LIMIT_BYTES = Math.ceil(MAX_TRANSCRIBE_BYTES * 1.45) + 4096;
const MAX_TRANSCRIPT_CHARS = 16_000;

const ALLOWED_LANGUAGES = new Set<SessionLanguage>(['pt-BR', 'en-US']);
const ALLOWED_ASK_SOURCES = new Set<AskSource>([
  'web-speech',
  'tab-whisper',
  'manual',
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

export function loadDotEnv(explicitPath?: string): string | null {
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [
        path.resolve(process.cwd(), '.env'),
        path.resolve(process.cwd(), '../.env'),
        path.resolve(import.meta.dirname, '../../.env'),
        path.resolve(import.meta.dirname, '../../../.env'),
      ];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) {
      continue;
    }
    let raw: string;
    try {
      raw = fs.readFileSync(envPath, 'utf8');
    } catch {
      continue;
    }

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const normalized = trimmed.startsWith('export ')
        ? trimmed.slice(7).trim()
        : trimmed;
      const eqIdx = normalized.indexOf('=');
      if (eqIdx <= 0) {
        continue;
      }
      const key = normalized.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        continue;
      }
      if (process.env[key] !== undefined) {
        continue;
      }
      let value = normalized.slice(eqIdx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
    return envPath;
  }

  return null;
}

function resolveHost(): string {
  const raw = process.env.HOST?.trim();
  if (raw === '127.0.0.1' || raw === 'localhost') {
    return raw;
  }
  return DEFAULT_SERVER_HOST;
}

function resolvePort(): number {
  const raw = process.env.PORT;
  if (!raw) {
    return DEFAULT_SERVER_PORT;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    return DEFAULT_SERVER_PORT;
  }
  return parsed;
}

function resolveWebDistDir(): string | null {
  const candidates = [
    path.resolve(import.meta.dirname, '../../web/dist'),
    path.resolve(import.meta.dirname, '../../../web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
    path.resolve(process.cwd(), 'web/dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

function isLocalOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      parsed.protocol === 'http:' &&
      !parsed.username &&
      !parsed.password &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

function hasPathTraversal(rawRequestUrl: string): boolean {
  const rawPath = rawRequestUrl.split(/[?#]/, 1)[0] || '/';
  let candidate = rawPath;
  for (let i = 0; i < 3; i++) {
    if (candidate.includes('\0') || candidate.includes('\\')) {
      return true;
    }
    const segments = candidate.split('/');
    if (segments.some((seg) => seg === '..')) {
      return true;
    }
    try {
      const decoded = decodeURIComponent(candidate);
      if (decoded === candidate) {
        break;
      }
      candidate = decoded;
    } catch {
      return true;
    }
  }
  return false;
}

function isLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) {
    return true;
  }
  return /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i.test(hostHeader.trim());
}

function applyCorsHeaders(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    return true;
  }
  if (!isLocalOrigin(origin)) {
    return false;
  }
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Language');
  return true;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

function sendApiError(
  res: http.ServerResponse,
  statusCode: number,
  error: string,
  code?: string,
): void {
  const body: ApiErrorResponse = code ? { error, code } : { error };
  sendJson(res, statusCode, body);
}

function writeSseEvent(
  res: http.ServerResponse,
  event: string,
  data: unknown,
): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function readBodyBuffer(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.pause();
        reject(
          new ApiError(
            413,
            `Payload exceeds limit of ${maxBytes} bytes`,
            'PAYLOAD_TOO_LARGE',
          ),
        );
        return;
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) {
        return;
      }
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(
          new ApiError(
            413,
            `Payload exceeds limit of ${maxBytes} bytes`,
            'PAYLOAD_TOO_LARGE',
          ),
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(
          new ApiError(400, `Request stream error: ${err.message}`, 'BODY_ERROR'),
        );
      }
    });
  });
}

async function readJsonBody<T>(
  req: http.IncomingMessage,
  maxBytes: number,
  allowEmpty = false,
): Promise<T> {
  const buf = await readBodyBuffer(req, maxBytes);
  const raw = buf.toString('utf8').trim();
  if (!raw) {
    if (allowEmpty) {
      return {} as T;
    }
    throw new ApiError(400, 'Request body cannot be empty', 'EMPTY_BODY');
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ApiError(400, 'Malformed JSON request body', 'INVALID_JSON');
  }
}

function validateStartSessionRequest(body: unknown): StartSessionRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'Invalid JSON body', 'INVALID_BODY');
  }
  const obj = body as Record<string, unknown>;

  if (
    typeof obj.language !== 'string' ||
    !ALLOWED_LANGUAGES.has(obj.language as SessionLanguage)
  ) {
    throw new ApiError(
      400,
      'Invalid language. Expected pt-BR or en-US',
      'INVALID_LANGUAGE',
    );
  }
  if (typeof obj.roleTitle !== 'string' || obj.roleTitle.trim().length === 0) {
    throw new ApiError(400, 'roleTitle is required', 'MISSING_ROLE_TITLE');
  }
  if (
    typeof obj.jobDescription !== 'string' ||
    obj.jobDescription.trim().length === 0
  ) {
    throw new ApiError(
      400,
      'jobDescription is required',
      'MISSING_JOB_DESCRIPTION',
    );
  }
  if (
    obj.companyName !== undefined &&
    typeof obj.companyName !== 'string'
  ) {
    throw new ApiError(400, 'companyName must be a string', 'INVALID_FIELD');
  }
  if (obj.extraNotes !== undefined && typeof obj.extraNotes !== 'string') {
    throw new ApiError(400, 'extraNotes must be a string', 'INVALID_FIELD');
  }
  if (
    !Array.isArray(obj.selectedSourceIds) ||
    obj.selectedSourceIds.some((id) => typeof id !== 'string')
  ) {
    throw new ApiError(
      400,
      'selectedSourceIds must be an array of strings',
      'INVALID_SOURCES',
    );
  }

  return {
    engine: obj.engine as StartSessionRequest['engine'],
    model: obj.model as StartSessionRequest['model'],
    roleTitle: obj.roleTitle.trim(),
    companyName: typeof obj.companyName === 'string' ? obj.companyName.trim() : '',
    jobDescription: obj.jobDescription.trim(),
    language: obj.language as SessionLanguage,
    selectedSourceIds: obj.selectedSourceIds as string[],
    extraNotes: typeof obj.extraNotes === 'string' ? obj.extraNotes : undefined,
  };
}

function validateAskRequest(body: unknown): AskRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'Invalid JSON body', 'INVALID_BODY');
  }
  const obj = body as Record<string, unknown>;

  if (typeof obj.transcript !== 'string' || obj.transcript.trim().length === 0) {
    throw new ApiError(400, 'transcript is required', 'EMPTY_TRANSCRIPT');
  }
  if (obj.transcript.length > MAX_TRANSCRIPT_CHARS) {
    throw new ApiError(
      400,
      `transcript exceeds ${MAX_TRANSCRIPT_CHARS} characters`,
      'TRANSCRIPT_TOO_LONG',
    );
  }
  if (
    typeof obj.source !== 'string' ||
    !ALLOWED_ASK_SOURCES.has(obj.source as AskSource)
  ) {
    throw new ApiError(
      400,
      'Invalid source. Expected web-speech, tab-whisper, or manual',
      'INVALID_SOURCE',
    );
  }
  if (
    obj.forceAnswer !== undefined &&
    typeof obj.forceAnswer !== 'boolean'
  ) {
    throw new ApiError(400, 'forceAnswer must be a boolean', 'INVALID_FIELD');
  }

  return {
    transcript: obj.transcript.trim(),
    source: obj.source as AskSource,
    forceAnswer: Boolean(obj.forceAnswer),
  };
}

async function tryServeStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return false;
  }
  const webDistDir = resolveWebDistDir();
  if (!webDistDir) {
    return false;
  }

  const normalizedWebRoot = webDistDir.endsWith(path.sep)
    ? webDistDir
    : webDistDir + path.sep;

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  if (
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    decodedPath.split('/').some((seg) => seg === '..')
  ) {
    sendApiError(res, 403, 'Forbidden path', 'FORBIDDEN');
    return true;
  }

  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  let targetPath = path.resolve(webDistDir, relativePath);

  if (
    targetPath !== webDistDir &&
    !targetPath.startsWith(normalizedWebRoot)
  ) {
    sendApiError(res, 403, 'Forbidden path', 'FORBIDDEN');
    return true;
  }

  let existsAsFile = false;
  try {
    const stat = await fsp.lstat(targetPath);
    existsAsFile = !stat.isSymbolicLink() && stat.isFile();
  } catch {
    existsAsFile = false;
  }

  if (!existsAsFile) {
    // SPA fallback for client routes without extension
    if (!path.extname(relativePath)) {
      targetPath = path.join(webDistDir, 'index.html');
    } else {
      return false;
    }
  }

  try {
    const [realWebRoot, realTarget] = await Promise.all([
      fsp.realpath(webDistDir),
      fsp.realpath(targetPath),
    ]);
    const realRootPrefix = realWebRoot.endsWith(path.sep)
      ? realWebRoot
      : realWebRoot + path.sep;
    if (!realTarget.startsWith(realRootPrefix)) {
      sendApiError(res, 403, 'Forbidden path', 'FORBIDDEN');
      return true;
    }

    const data = await fsp.readFile(realTarget);
    const ext = path.extname(realTarget).toLowerCase();
    res.statusCode = 200;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Type',
      MIME_TYPES[ext] || 'application/octet-stream',
    );
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
    return true;
  } catch {
    return false;
  }
}

async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  host: string,
  port: number,
): Promise<void> {
  const method = req.method || 'GET';
  const pathname = url.pathname;

  // 1. GET /api/health
  if (method === 'GET' && pathname === '/api/health') {
    const health: HealthResponse = {
      ok: true,
      host,
      port,
      nodeVersion: process.version,
      engines: checkEngines(),
      activeSessions: getActiveSessionCount(),
      transcribe: getTranscribeStatus(),
    };
    sendJson(res, 200, health);
    return;
  }

  // 2. GET /api/context/sources
  if (method === 'GET' && pathname === '/api/context/sources') {
    const includePrivateParam = url.searchParams.get('includePrivate');
    const includePrivate = includePrivateParam !== 'false';
    const response = await getContextSourcesResponse(includePrivate);
    sendJson(res, 200, response);
    return;
  }

  // 3. POST /api/sessions
  if (method === 'POST' && pathname === '/api/sessions') {
    const rawBody = await readJsonBody<unknown>(req, NORMAL_JSON_LIMIT_BYTES);
    const parsed = validateStartSessionRequest(rawBody);
    const bundle = await buildContextBundle(parsed.selectedSourceIds);
    if (bundle.invalidSourceIds.length > 0) {
      throw new ApiError(
        400,
        `Unknown context source IDs: ${bundle.invalidSourceIds.join(', ')}`,
        'INVALID_CONTEXT_SOURCE',
      );
    }
    const sessionInfo = await createWarmSession(
      parsed,
      bundle.contextText,
      bundle.includedSources,
    );
    sendJson(res, 201, sessionInfo);
    return;
  }

  // Session sub-routes
  const sessionMatch = pathname.match(
    /^\/api\/sessions\/([a-zA-Z0-9_-]+)(?:\/(ask|export-vault))?$/,
  );
  if (sessionMatch) {
    const sessionId = sessionMatch[1];
    const action = sessionMatch[2];

    // 4. GET /api/sessions/:id
    if (!action && method === 'GET') {
      const info = getSessionInfo(sessionId);
      if (!info) {
        sendApiError(res, 404, `Session "${sessionId}" not found`, 'SESSION_NOT_FOUND');
        return;
      }
      sendJson(res, 200, info);
      return;
    }

    // 5. DELETE /api/sessions/:id
    if (!action && method === 'DELETE') {
      const closed = closeSession(sessionId);
      if (!closed) {
        sendApiError(res, 404, `Session "${sessionId}" not found`, 'SESSION_NOT_FOUND');
        return;
      }
      sendJson(res, 200, { closed: true, id: sessionId });
      return;
    }

    // 6. POST /api/sessions/:id/ask (SSE)
    if (action === 'ask' && method === 'POST') {
      const rawBody = await readJsonBody<unknown>(req, NORMAL_JSON_LIMIT_BYTES);
      const askReq = validateAskRequest(rawBody);

      const currentInfo = getSessionInfo(sessionId);
      if (!currentInfo) {
        sendApiError(res, 404, `Session "${sessionId}" not found`, 'SESSION_NOT_FOUND');
        return;
      }
      if (currentInfo.status === 'busy' || currentInfo.status === 'warming') {
        sendApiError(
          res,
          409,
          `Session "${sessionId}" is ${currentInfo.status}`,
          'SESSION_BUSY',
        );
        return;
      }
      if (currentInfo.status === 'closed' || currentInfo.status === 'error') {
        sendApiError(
          res,
          410,
          `Session "${sessionId}" is ${currentInfo.status}`,
          'SESSION_CLOSED',
        );
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      try {
        const result = await askSessionTurn(
          sessionId,
          askReq.transcript,
          askReq.source,
          Boolean(askReq.forceAnswer),
          (textDelta, accumulatedLength) => {
            if (!res.writableEnded) {
              const deltaEvent: SseDeltaEvent = {
                textDelta,
                accumulatedLength,
              };
              writeSseEvent(res, 'delta', deltaEvent);
            }
          },
        );

        if (!res.writableEnded) {
          const structuredEvent: SseStructuredEvent = {
            suggestion: result.suggestion,
          };
          writeSseEvent(res, 'structured', structuredEvent);

          const doneEvent: SseDoneEvent = {
            sessionId,
            turnCount: result.turnCount,
            latencyMs: result.latencyMs,
          };
          writeSseEvent(res, 'done', doneEvent);
          res.end();
        }
      } catch (err) {
        if (!res.writableEnded) {
          const errorEvent: SseErrorEvent = {
            message: err instanceof Error ? err.message : 'CLI turn failed',
            code: err instanceof ApiError ? err.code : 'CLI_TURN_FAILED',
          };
          writeSseEvent(res, 'error', errorEvent);
          res.end();
        }
      }
      return;
    }

    // 7. POST /api/sessions/:id/export-vault
    if (action === 'export-vault' && method === 'POST') {
      const details = getSessionDetails(sessionId);
      if (!details) {
        sendApiError(res, 404, `Session "${sessionId}" not found`, 'SESSION_NOT_FOUND');
        return;
      }
      const rawBody = await readJsonBody<ExportVaultRequestBody>(
        req,
        NORMAL_JSON_LIMIT_BYTES,
        true,
      );
      if (rawBody.notes !== undefined && typeof rawBody.notes !== 'string') {
        throw new ApiError(400, 'notes must be a string', 'INVALID_FIELD');
      }
      if (
        rawBody.customSlug !== undefined &&
        typeof rawBody.customSlug !== 'string'
      ) {
        throw new ApiError(400, 'customSlug must be a string', 'INVALID_FIELD');
      }
      const exported = await exportSessionToVault(details, rawBody);
      sendJson(res, 201, exported);
      return;
    }
  }

  // 8. GET /api/transcribe/status
  if (method === 'GET' && pathname === '/api/transcribe/status') {
    sendJson(res, 200, getTranscribeStatus());
    return;
  }

  // 8b. POST /api/transcribe/preload
  if (method === 'POST' && pathname === '/api/transcribe/preload') {
    const status = await preloadWhisperPipeline();
    sendJson(res, 200, status);
    return;
  }

  // 9. POST /api/transcribe
  if (method === 'POST' && pathname === '/api/transcribe') {
    const contentType = (req.headers['content-type'] || '').toLowerCase();

    if (contentType.startsWith('audio/wav') || contentType.startsWith('audio/wave')) {
      const wavBuffer = await readBodyBuffer(req, MAX_TRANSCRIBE_BYTES);
      const rawLang = req.headers['x-language'];
      const language: SessionLanguage =
        rawLang === 'en-US' ? 'en-US' : 'pt-BR';
      const result = await transcribeWavBuffer(wavBuffer, language);
      sendJson(res, 200, result);
      return;
    }

    if (contentType.includes('application/json')) {
      const body = await readJsonBody<TranscribeRequest>(
        req,
        TRANSCRIBE_JSON_LIMIT_BYTES,
      );
      if (typeof body.audioBase64 !== 'string' || body.audioBase64.length === 0) {
        throw new ApiError(
          400,
          'audioBase64 is required',
          'MISSING_AUDIO_BASE64',
        );
      }
      const cleanedBase64 = body.audioBase64.replace(
        /^data:audio\/[a-z0-9.+-]+;base64,/i,
        '',
      );
      const wavBuffer = Buffer.from(cleanedBase64, 'base64');
      if (wavBuffer.length > MAX_TRANSCRIBE_BYTES) {
        throw new ApiError(
          413,
          `Decoded audio exceeds ${MAX_TRANSCRIBE_BYTES} bytes`,
          'PAYLOAD_TOO_LARGE',
        );
      }
      const language: SessionLanguage =
        body.language === 'en-US' ? 'en-US' : 'pt-BR';
      const result = await transcribeWavBuffer(wavBuffer, language);
      sendJson(res, 200, result);
      return;
    }

    sendApiError(
      res,
      415,
      'Unsupported Content-Type. Use audio/wav or application/json',
      'UNSUPPORTED_MEDIA_TYPE',
    );
    return;
  }

  // Static files / SPA fallback for non-API paths
  if (!pathname.startsWith('/api/')) {
    const served = await tryServeStatic(req, res, pathname);
    if (served) {
      return;
    }
  }

  sendApiError(res, 404, `Route not found: ${method} ${pathname}`, 'NOT_FOUND');
}

export function createAppServer(
  host: string = DEFAULT_SERVER_HOST,
  port: number = resolvePort(),
): http.Server {
  return http.createServer(async (req, res) => {
    if (!isLocalHostHeader(req.headers.host)) {
      sendApiError(res, 403, 'Forbidden Host header', 'FORBIDDEN_HOST');
      return;
    }

    const corsAllowed = applyCorsHeaders(req, res);
    if (!corsAllowed) {
      sendApiError(res, 403, 'Forbidden CORS origin', 'FORBIDDEN_ORIGIN');
      return;
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (hasPathTraversal(req.url || '/')) {
      sendApiError(res, 403, 'Forbidden path', 'FORBIDDEN');
      return;
    }

    try {
      const requestUrl = new URL(
        req.url || '/',
        `http://${host}:${port}`,
      );
      await handleApiRequest(req, res, requestUrl, host, port);
    } catch (err) {
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      if (err instanceof ApiError) {
        if (err.statusCode === 413) {
          res.setHeader('Connection', 'close');
          res.once('finish', () => {
            req.destroy();
          });
        }
        sendApiError(res, err.statusCode, err.message, err.code);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Internal server error';
      sendApiError(res, 500, message, 'INTERNAL_ERROR');
    }
  });
}

function startServer(): void {
  loadDotEnv();
  const host = resolveHost();
  const port = resolvePort();
  const server = createAppServer(host, port);

  const shutdown = (signal: string) => {
    console.log(`[interview-copilot] Shutting down on ${signal}...`);
    closeAllSessions();
    server.close(() => {
      process.exit(0);
    });
    const forceTimer = setTimeout(() => process.exit(0), 2000);
    forceTimer.unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.listen(port, host, () => {
    console.log(
      `[interview-copilot] Server listening on http://${host}:${port}`,
    );
  });
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isDirectExecution) {
  startServer();
}
