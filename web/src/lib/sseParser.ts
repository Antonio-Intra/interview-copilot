import type {
  SseDeltaEvent,
  SseDoneEvent,
  SseErrorEvent,
  SseStructuredEvent,
} from '../../../shared/types.ts';

export type ParsedSseFrame =
  | { event: 'delta'; data: SseDeltaEvent }
  | { event: 'structured'; data: SseStructuredEvent }
  | { event: 'done'; data: SseDoneEvent }
  | { event: 'error'; data: SseErrorEvent };

export interface SseStreamParser {
  feed(chunk: string): ParsedSseFrame[];
  flush(): ParsedSseFrame[];
}

function parseFrameBlock(block: string): ParsedSseFrame | null {
  const lines = block.split(/\r?\n/);
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  const rawData = dataLines.join('\n');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return null;
  }

  if (
    eventName === 'delta' ||
    eventName === 'structured' ||
    eventName === 'done' ||
    eventName === 'error'
  ) {
    return { event: eventName, data: parsed } as ParsedSseFrame;
  }

  return null;
}

/**
 * Incremental SSE frame parser that handles partial UTF-8 chunks across reads.
 */
export function createSseStreamParser(): SseStreamParser {
  let buffer = '';

  const drainBlocks = (isFinal: boolean): ParsedSseFrame[] => {
    const normalized = buffer.replace(/\r\n/g, '\n');
    const parts = normalized.split('\n\n');

    if (!isFinal) {
      buffer = parts.pop() ?? '';
    } else {
      buffer = '';
    }

    const frames: ParsedSseFrame[] = [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) {
        continue;
      }
      const frame = parseFrameBlock(trimmed);
      if (frame) {
        frames.push(frame);
      }
    }
    return frames;
  };

  return {
    feed(chunk: string) {
      buffer += chunk;
      return drainBlocks(false);
    },
    flush() {
      return drainBlocks(true);
    },
  };
}
