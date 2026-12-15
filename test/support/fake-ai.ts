import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** A request the fake received: the path and its JSON body. */
export interface FakeCall {
  path: string;
  body: Record<string, unknown>;
}

/**
 * Plays the Claude Messages API and Voyage AI embeddings for the AI tests, so no real calls (or
 * money) are made. `answer` decides the JSON (or text) Claude replies with for each request.
 */
export class FakeAi {
  readonly calls: FakeCall[] = [];
  /** The text Claude answers with; by default `{}`. */
  answer: (body: Record<string, unknown>) => unknown = () => ({});
  /**
   * A whole reply (content blocks, stop_reason, usage) instead of one text block: for tool use
   * and server tools such as web search. Return undefined to fall back to `answer`.
   */
  message: (
    body: Record<string, unknown>,
  ) => { content: unknown[]; stop_reason: string; usage?: object } | undefined =
    () => undefined;
  /** Answer with stop_reason "refusal" instead. */
  refuse = false;
  /** The next this-many embedding calls answer 429 (Voyage's rate limit). */
  embedBusy = 0;
  private server?: Server;

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      void readJson(req).then((body) => {
        const path = req.url ?? '';
        this.calls.push({ path, body });
        res.setHeader('content-type', 'application/json');
        if (path.endsWith('/v1/embeddings')) {
          if (this.embedBusy > 0) {
            this.embedBusy -= 1;
            res.statusCode = 429;
            res.end(
              JSON.stringify({
                detail: 'You have exceeded your TPM rate limit.',
              }),
            );
            return;
          }
          const input = body.input as string[];
          res.end(
            JSON.stringify({
              data: input.map((text, index) => ({
                index,
                embedding: vectorFor(text),
              })),
              usage: { total_tokens: input.length * 10 },
            }),
          );
          return;
        }
        const whole = this.message(body);
        if (whole) {
          res.end(
            JSON.stringify({
              id: `msg_${this.calls.length}`,
              type: 'message',
              role: 'assistant',
              model: body.model,
              stop_sequence: null,
              usage: { input_tokens: 100, output_tokens: 20 },
              ...whole,
            }),
          );
          return;
        }
        const reply = this.answer(body);
        res.end(
          JSON.stringify({
            id: `msg_${this.calls.length}`,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: [
              {
                type: 'text',
                text: typeof reply === 'string' ? reply : JSON.stringify(reply),
              },
            ],
            stop_reason: this.refuse ? 'refusal' : 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 20 },
          }),
        );
      });
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(0, '127.0.0.1', resolve),
    );
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  /** The embedding requests so far. */
  embeddings(): Record<string, unknown>[] {
    return this.calls
      .filter((c) => c.path.endsWith('/v1/embeddings'))
      .map((c) => c.body);
  }

  /** The Claude requests so far (not the embeddings). */
  messages(): Record<string, unknown>[] {
    return this.calls
      .filter((c) => c.path.endsWith('/v1/messages'))
      .map((c) => c.body);
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server?.close(() => resolve()));
  }
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve({});
      }
    });
  });
}

/** A 1024-dimension vector that depends on the text's words, so similar texts are close. */
function vectorFor(text: string): number[] {
  const v = Array.from({ length: 1024 }, () => 0.001);
  for (const word of text.toLowerCase().split(/\W+/).filter(Boolean)) {
    let h = 0;
    for (const c of word) {
      h = (h * 31 + c.charCodeAt(0)) % 1024;
    }
    v[h] += 1;
  }
  return v;
}

/** A real PDF (one page unless `pages` says more, each with the same text) whose text is these lines (Helvetica), readable by pdf.js. */
export function textPdf(lines: readonly string[], pages = 1): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = [
    'BT /F1 9 Tf 40 800 Td 11 TL',
    ...lines.map((l) => `(${esc(l)}) Tj T*`),
    'ET',
  ].join('\n');
  // 1 catalog, 2 page tree, 3 font, then a page object and its content stream for every page.
  const pageIds = Array.from({ length: pages }, (_, i) => 4 + i * 2);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pageIds.flatMap((id) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${id + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    ]),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
