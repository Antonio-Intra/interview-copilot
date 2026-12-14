import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type {
  ApiErrorResponse,
  ContextSourcesResponse,
  HealthResponse,
} from '../../shared/types.js';
import {
  ApiError,
  parseStructuredSuggestion,
  validateEngineAndModel,
  type SessionDetails,
} from './cliSession.js';
import {
  buildContextBundle,
  getContextSourcesResponse,
  loadContextCatalog,
  redactSecrets,
} from './contextLoader.js';
import { createAppServer } from './index.js';
import {
  parseWavToFloat32_16k,
  sanitizeWhisperTranscript,
} from './transcriber.js';
import { exportSessionToVault } from './vaultExporter.js';

function createSyntheticWav16kMono(samples: number[]): Buffer {
  const numChannels = 1;
  const sampleRate = 16000;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buffer.writeInt16LE(int16, 44 + i * 2);
  }

  return buffer;
}

describe('contextLoader', () => {
  let tempVault = '';
  const prevVaultDir = process.env.VAULT_DIR;
  const prevPrivateFolders = process.env.PRIVATE_FOLDERS;

  before(async () => {
    tempVault = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-synthetic-vault-'));
    await fs.mkdir(path.join(tempVault, 'projetos', 'sample-rag-app'), {
      recursive: true,
    });
    await fs.mkdir(path.join(tempVault, 'projetos', 'client-internal-project'), {
      recursive: true,
    });
    await fs.mkdir(path.join(tempVault, 'conhecimento', 'wiki'), {
      recursive: true,
    });

    await fs.writeFile(
      path.join(tempVault, 'projetos', 'sample-rag-app', 'README.md'),
      '# Sample RAG App\nHybrid vector + SQL search architecture.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(tempVault, 'projetos', 'client-internal-project', 'README.md'),
      '# Client Internal Project\nConfidential internal notes.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(tempVault, 'conhecimento', 'wiki', 'llm-routing.md'),
      '# LLM Routing\nCascade deterministic and model tiers.\n',
      'utf8',
    );

    process.env.VAULT_DIR = tempVault;
    process.env.PRIVATE_FOLDERS = 'client-internal-project,clients,finance';
  });

  after(async () => {
    if (prevVaultDir === undefined) {
      delete process.env.VAULT_DIR;
    } else {
      process.env.VAULT_DIR = prevVaultDir;
    }
    if (prevPrivateFolders === undefined) {
      delete process.env.PRIVATE_FOLDERS;
    } else {
      process.env.PRIVATE_FOLDERS = prevPrivateFolders;
    }
    if (tempVault) {
      await fs.rm(tempVault, { recursive: true, force: true });
    }
  });

  it('loads synthetic vault sources with privateByDefault and enabledByDefault rules', async () => {
    const catalog = await loadContextCatalog(tempVault);
    assert.equal(catalog.vaultAvailable, true);
    assert.equal(catalog.sources.length, 3);

    const privateProj = catalog.sources.find(
      (s) => s.id === 'projeto:client-internal-project',
    );
    assert.ok(privateProj, 'Expected projeto:client-internal-project in catalog');
    assert.equal(privateProj.privateByDefault, true);
    assert.equal(privateProj.enabledByDefault, false);

    const publicProj = catalog.sources.find(
      (s) => s.id === 'projeto:sample-rag-app',
    );
    assert.ok(publicProj, 'Expected projeto:sample-rag-app in catalog');
    assert.equal(publicProj.privateByDefault, false);
    assert.equal(publicProj.enabledByDefault, true);

    const wikiSource = catalog.sources.find((s) => s.id === 'wiki:llm-routing');
    assert.ok(wikiSource, 'Expected wiki:llm-routing in catalog');
    assert.equal(wikiSource.privateByDefault, false);
    assert.equal(wikiSource.enabledByDefault, true);

    const withoutPrivate = await getContextSourcesResponse(false, tempVault);
    assert.equal(withoutPrivate.privacyFilterActive, true);
    assert.equal(
      withoutPrivate.sources.some((s) => s.privateByDefault),
      false,
    );
  });

  it('returns vaultAvailable: false gracefully when VAULT_DIR is empty or missing', async () => {
    const emptyRes = await getContextSourcesResponse(true, null);
    assert.equal(emptyRes.privacyFilterActive, true);
    assert.equal(emptyRes.vaultAvailable, false);
    assert.deepEqual(emptyRes.sources, []);

    const missingRes = await getContextSourcesResponse(
      true,
      path.join(os.tmpdir(), 'ic-nonexistent-vault-dir-xyz'),
    );
    assert.equal(missingRes.vaultAvailable, false);
    assert.deepEqual(missingRes.sources, []);
  });

  it('blocks path traversal and unknown IDs in selectedSourceIds', async () => {
    const traversalIds = [
      '../../etc/passwd',
      'projeto:../clientes/segredo',
      'wiki:..\\..\\financas\\contas',
      'projeto:non-existent-slug',
    ];

    const bundle = await buildContextBundle(traversalIds, tempVault);
    assert.equal(bundle.contextText, '');
    assert.deepEqual(bundle.includedSources, []);
    assert.deepEqual(bundle.invalidSourceIds, traversalIds);
  });

  it('redacts secret lines and inline API keys', () => {
    const raw = [
      'Normal public line',
      'GEMINI_API_KEY=' + 'AIza' + 'SyDummyKeyValue123456789012345',
      'Inline Google key: ' + 'AIza' + 'SyAnotherKeyValue98765432109876',
      'Inline OpenAI/Anthropic key: sk-proj-abcdefghijklmnop123456',
      'End of file',
    ].join('\n');

    const redacted = redactSecrets(raw);
    assert.equal(redacted.includes('GEMINI_API_KEY='), false);
    assert.equal(redacted.includes('AIzaSy'), false);
    assert.equal(redacted.includes('sk-proj-'), false);
    assert.ok(redacted.includes('[REDACTED_SECRET_LINE]'));
    assert.ok(redacted.includes('[REDACTED]'));
    assert.ok(redacted.includes('Normal public line'));
    assert.ok(redacted.includes('End of file'));
  });
});

describe('cliSession', () => {
  it('validates engine and model whitelist', () => {
    const validAgy = validateEngineAndModel('agy', 'Gemini 4 Hydrogen (High)');
    assert.deepEqual(validAgy, {
      engine: 'agy',
      model: 'Gemini 4 Hydrogen (High)',
    });

    const validClaude = validateEngineAndModel('claude', 'sonnet');
    assert.deepEqual(validClaude, {
      engine: 'claude',
      model: 'sonnet',
    });

    const newAgyModels = [
      'Gemini 4 Carbon (Low)',
      'Gemini 4 Carbon (Medium)',
      'Gemini 4 Carbon (High)',
      'Gemini 4 Neon (Low)',
      'Claude Sonnet 5.5 (Low)',
      'Claude Sonnet 5.5 (Medium)',
    ] as const;
    for (const model of newAgyModels) {
      assert.deepEqual(validateEngineAndModel('agy', model), {
        engine: 'agy',
        model,
      });
    }

    assert.throws(
      () => validateEngineAndModel('openai', 'gpt-4o'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_ENGINE',
    );

    assert.throws(
      () => validateEngineAndModel('agy', 'sonnet'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_MODEL',
    );

    assert.throws(
      () => validateEngineAndModel('claude', 'Gemini 4 Neon (High)'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_MODEL',
    );
  });

  it('parses pure JSON StructuredSuggestion and strips em-dash', () => {
    const payload = JSON.stringify({
      isQuestion: true,
      detectedQuestion: 'Como voce reduziu latencia em producao\u2014usando cache?',
      quickBullets: [
        'Cache em duas camadas',
        'Invalidacao por evento\u2014sem TTL cego',
        'P95 caiu 42%',
      ],
      portfolioCase: {
        project: 'smart-llm-router',
        starSummary: 'Implementei roteamento semantico com fallback\u2014reduzindo custo em 35%.',
      },
      detailedAnswer: 'No Smart LLM Router, apliquei cache semantico\u2014com ganho claro.',
      followUpQuestion: 'Qual o SLA atual de latencia do time?',
    });

    const parsed = parseStructuredSuggestion(payload, 'Como voce reduziu latencia?', true);
    assert.equal(parsed.isQuestion, true);
    assert.equal(parsed.detectedQuestion.includes('\u2014'), false);
    assert.deepEqual(parsed.quickBullets.length, 3);
    assert.equal(parsed.quickBullets[1].includes('\u2014'), false);
    assert.deepEqual(parsed.portfolioCase?.project, 'smart-llm-router');
    assert.equal(parsed.portfolioCase?.starSummary.includes('\u2014'), false);
    assert.equal(parsed.detailedAnswer.includes('\u2014'), false);
    assert.equal(parsed.followUpQuestion, 'Qual o SLA atual de latencia do time?');
    assert.equal(parsed.rawText.includes('\u2014'), false);
  });

  it('parses fenced markdown JSON block', () => {
    const fenced = [
      '```json',
      '{',
      '  "isQuestion": true,',
      '  "detectedQuestion": "Explique sua experiencia com TypeScript",',
      '  "quickBullets": ["Tipagem estrita", "Testes automatizados"],',
      '  "detailedAnswer": "Trabalho com TypeScript em modo strict no backend e frontend."',
      '}',
      '```',
    ].join('\n');

    const parsed = parseStructuredSuggestion(fenced, 'Explique sua experiencia com TS', false);
    assert.equal(parsed.isQuestion, true);
    assert.equal(parsed.detectedQuestion, 'Explique sua experiencia com TypeScript');
    assert.deepEqual(parsed.quickBullets, ['Tipagem estrita', 'Testes automatizados']);
    assert.equal(
      parsed.detailedAnswer,
      'Trabalho com TypeScript em modo strict no backend e frontend.',
    );
  });

  it('falls back cleanly when model returns free text', () => {
    const freeText = [
      'Aqui esta uma resposta direta:',
      '- **Arquitetura limpa**: separei dominio e IO',
      '- **Observabilidade**: logs estruturados em JSON',
      '- **Testes**: cobertura de integracao HTTP',
    ].join('\n');

    const parsed = parseStructuredSuggestion(
      freeText,
      'Como voce organiza servicos Node.js?',
      true,
    );
    assert.equal(parsed.isQuestion, true);
    assert.equal(parsed.detectedQuestion, 'Como voce organiza servicos Node.js?');
    assert.deepEqual(parsed.quickBullets, [
      'Arquitetura limpa: separei dominio e IO',
      'Observabilidade: logs estruturados em JSON',
      'Testes: cobertura de integracao HTTP',
    ]);
    assert.ok(parsed.detailedAnswer.includes('Aqui esta uma resposta direta:'));
  });
});

describe('transcriber', () => {
  it('parses valid synthetic 16kHz mono PCM WAV into Float32Array', () => {
    const inputSamples = [0, 0.5, -0.5, 0.25, -0.25, 0.99, -0.99, 0];
    const wav = createSyntheticWav16kMono(inputSamples);
    const result = parseWavToFloat32_16k(wav);

    assert.ok(result instanceof Float32Array);
    assert.equal(result.length, inputSamples.length);
    for (let i = 0; i < inputSamples.length; i++) {
      assert.ok(
        Math.abs(result[i] - inputSamples[i]) < 0.001,
        `Sample ${i} mismatch: got ${result[i]}, expected ${inputSamples[i]}`,
      );
    }
  });

  it('rejects invalid or corrupted WAV buffers', () => {
    assert.throws(
      () => parseWavToFloat32_16k(Buffer.from('short')),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_WAV',
    );

    const badHeader = Buffer.alloc(64, 0);
    badHeader.write('NOPE', 0, 'ascii');
    assert.throws(
      () => parseWavToFloat32_16k(badHeader),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_WAV',
    );

    const missingDataChunk = Buffer.alloc(44, 0);
    missingDataChunk.write('RIFF', 0, 'ascii');
    missingDataChunk.writeUInt32LE(36, 4);
    missingDataChunk.write('WAVE', 8, 'ascii');
    missingDataChunk.write('fmt ', 12, 'ascii');
    missingDataChunk.writeUInt32LE(16, 16);
    missingDataChunk.writeUInt16LE(1, 20);
    missingDataChunk.writeUInt16LE(1, 22);
    missingDataChunk.writeUInt32LE(16000, 24);
    missingDataChunk.writeUInt16LE(16, 34);
    missingDataChunk.write('JUNK', 36, 'ascii');
    missingDataChunk.writeUInt32LE(0, 40);
    assert.throws(
      () => parseWavToFloat32_16k(missingDataChunk),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_WAV',
    );
  });

  it('filters common Whisper silence/noise hallucinations while preserving real questions', () => {
    assert.equal(sanitizeWhisperTranscript('[MÚSICA]'), '');
    assert.equal(sanitizeWhisperTranscript('  [MUSICA]  '), '');
    assert.equal(sanitizeWhisperTranscript('(música)'), '');
    assert.equal(sanitizeWhisperTranscript('[SILÊNCIO]'), '');
    assert.equal(sanitizeWhisperTranscript('[BLANK_AUDIO]'), '');
    assert.equal(sanitizeWhisperTranscript('[INAUDÍVEL]'), '');
    assert.equal(sanitizeWhisperTranscript('Obrigado por assistir.'), '');
    assert.equal(sanitizeWhisperTranscript('Legendas pela comunidade Amara.org'), '');
    assert.equal(sanitizeWhisperTranscript('Subtitles by community'), '');
    assert.equal(sanitizeWhisperTranscript('... ?! - '), '');
    assert.equal(sanitizeWhisperTranscript('a.'), '');

    assert.equal(
      sanitizeWhisperTranscript('Como voce implementou o roteamento em cascata no Smart LLM Router?'),
      'Como voce implementou o roteamento em cascata no Smart LLM Router?',
    );
    assert.equal(
      sanitizeWhisperTranscript('How did you reduce latency and cost in your RAG pipeline?'),
      'How did you reduce latency and cost in your RAG pipeline?',
    );
    assert.equal(
      sanitizeWhisperTranscript('[MÚSICA] Fale sobre um desafio tecnico recente.'),
      'Fale sobre um desafio tecnico recente.',
    );
  });
});

describe('vaultExporter', () => {
  it('sanitizes malicious slug, writes valid markdown with YAML frontmatter and wikilinks, without file URI or em-dash', async () => {
    const tempVault = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-vault-test-'));

    try {
      const session: SessionDetails = {
        info: {
          id: 'sess_test123',
          engine: 'agy',
          model: 'Gemini 4 Hydrogen (High)',
          roleTitle: 'Backend Engineer\u2014Node.js',
          companyName: 'Acme Corp',
          language: 'pt-BR',
          startedAt: '2026-12-14T12:00:00.000Z',
          turnCount: 1,
          status: 'ready',
        },
        roleTitle: 'Backend Engineer\u2014Node.js',
        companyName: 'Acme Corp',
        jobDescription: 'Build APIs',
        extraNotes: '',
        selectedSources: [
          {
            id: 'projeto:smart-llm-router',
            label: 'smart-llm-router',
            category: 'projeto',
            relativePath: 'projetos/smart-llm-router/README.md',
            privateByDefault: false,
            enabledByDefault: true,
            charCount: 500,
          },
        ],
        turns: [
          {
            timestamp: '2026-12-14T12:05:00.000Z',
            source: 'manual',
            transcript: 'Fale sobre um desafio tecnico\u2014recente.',
            latencyMs: 320,
            suggestion: {
              isQuestion: true,
              detectedQuestion: 'Fale sobre um desafio tecnico\u2014recente',
              quickBullets: ['Roteamento de modelos\u2014fallback rapido'],
              portfolioCase: {
                project: 'smart-llm-router',
                starSummary: 'Reduzi custo e latencia\u2014com cache.',
              },
              detailedAnswer: 'Implementei pipeline resiliente\u2014em producao.',
              followUpQuestion: 'Como voces medem SLO hoje?',
              rawText: '{}',
            },
          },
        ],
      };

      const exported = await exportSessionToVault(
        session,
        {
          customSlug: '../../hack\\evil..slug',
          notes: 'Entrevista positiva\u2014proximo passo tecnico.',
        },
        tempVault,
      );

      const expectedDir = path.resolve(tempVault, 'reunioes', 'entrevistas');
      assert.ok(
        exported.savedPath.startsWith(expectedDir + path.sep),
        `Expected savedPath ${exported.savedPath} to stay inside ${expectedDir}`,
      );
      assert.ok(exported.savedPath.endsWith('-hack-evil-slug.md'));
      assert.match(exported.wikilink, /^\[\[reunioes\/entrevistas\/.+\|.+]]$/);

      const content = await fs.readFile(exported.savedPath, 'utf8');
      assert.ok(content.startsWith('---\ntipo: entrevista\n'));
      assert.ok(content.includes('empresa: "Acme Corp"'));
      assert.ok(content.includes('turnos: 1'));
      assert.ok(content.includes('[[reunioes/README|Reunioes]]'));
      assert.ok(content.includes('[[projetos/smart-llm-router/README|smart-llm-router]]'));
      assert.doesNotMatch(content, /file:\/\//i);
      assert.equal(content.includes('\u2014'), false);

      await assert.rejects(
        () => exportSessionToVault(session, {}, null),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === 'VAULT_NOT_CONFIGURED',
      );
    } finally {
      await fs.rm(tempVault, { recursive: true, force: true });
    }
  });
});

describe('HTTP API', () => {
  const server = createAppServer('127.0.0.1', 0);
  let baseUrl = '';
  let httpTempVault = '';
  const prevVaultDir = process.env.VAULT_DIR;
  const prevPrivateFolders = process.env.PRIVATE_FOLDERS;

  before(async () => {
    httpTempVault = await fs.mkdtemp(path.join(os.tmpdir(), 'ic-http-vault-'));
    await fs.mkdir(path.join(httpTempVault, 'projetos', 'sample-rag-app'), {
      recursive: true,
    });
    await fs.mkdir(path.join(httpTempVault, 'projetos', 'client-internal-project'), {
      recursive: true,
    });
    await fs.mkdir(path.join(httpTempVault, 'conhecimento', 'wiki'), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(httpTempVault, 'projetos', 'sample-rag-app', 'README.md'),
      '# Sample RAG App\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(httpTempVault, 'projetos', 'client-internal-project', 'README.md'),
      '# Client Internal Project\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(httpTempVault, 'conhecimento', 'wiki', 'llm-routing.md'),
      '# LLM Routing\n',
      'utf8',
    );
    process.env.VAULT_DIR = httpTempVault;
    process.env.PRIVATE_FOLDERS = 'client-internal-project,clients,finance';
  });

  after(async () => {
    if (prevVaultDir === undefined) {
      delete process.env.VAULT_DIR;
    } else {
      process.env.VAULT_DIR = prevVaultDir;
    }
    if (prevPrivateFolders === undefined) {
      delete process.env.PRIVATE_FOLDERS;
    } else {
      process.env.PRIVATE_FOLDERS = prevPrivateFolders;
    }
    if (httpTempVault) {
      await fs.rm(httpTempVault, { recursive: true, force: true });
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('serves health, context sources, rejects invalid model with 400, and unknown session DELETE with 404', async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as HealthResponse;
    assert.equal(health.ok, true);
    assert.equal(typeof health.activeSessions, 'number');
    assert.equal(typeof health.engines.agy, 'boolean');
    assert.equal(typeof health.engines.claude, 'boolean');

    const sourcesRes = await fetch(`${baseUrl}/api/context/sources`);
    assert.equal(sourcesRes.status, 200);
    const sourcesBody = (await sourcesRes.json()) as ContextSourcesResponse;
    assert.equal(sourcesBody.privacyFilterActive, true);
    assert.equal(sourcesBody.vaultAvailable, true);
    assert.ok(
      sourcesBody.sources.some(
        (s) =>
          s.id === 'projeto:client-internal-project' &&
          s.privateByDefault === true &&
          s.enabledByDefault === false,
      ),
    );
    assert.ok(
      sourcesBody.sources.some(
        (s) =>
          s.id === 'projeto:sample-rag-app' &&
          s.privateByDefault === false &&
          s.enabledByDefault === true,
      ),
    );

    const badSessionRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        engine: 'agy',
        model: 'modelo-invalido-nao-existe',
        roleTitle: 'Software Engineer',
        companyName: 'TestCo',
        jobDescription: 'Build reliable software',
        language: 'pt-BR',
        selectedSourceIds: [],
      }),
    });
    assert.equal(badSessionRes.status, 400);
    const badSessionErr = (await badSessionRes.json()) as ApiErrorResponse;
    assert.equal(badSessionErr.code, 'INVALID_MODEL');

    const delRes = await fetch(`${baseUrl}/api/sessions/inexistente`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 404);
    const delErr = (await delRes.json()) as ApiErrorResponse;
    assert.equal(delErr.code, 'SESSION_NOT_FOUND');
  });
});
