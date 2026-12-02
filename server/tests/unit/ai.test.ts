import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { buildDimensions, type NormalizedDimensions } from '../../src/shared';
import { applySizePlan, fitImageForStorage, createProviderFactory, OpenAiProvider, openAiImageCapabilities, planImageSize, ProviderError } from '../../src/ai';
import { MockProvider } from '../support/fake-provider';

function dims(w: number, h: number, extra: Partial<NormalizedDimensions> = {}): NormalizedDimensions {
  return { ...buildDimensions({ ratioWidth: w, ratioHeight: h, original: null, pixels: null, physical: null }, { kind: 'ratio', matchedText: `${w}:${h}`, inputId: null, rule: 't' }), ...extra };
}

const gpt1 = openAiImageCapabilities('gpt-image-1')!;
const gpt2 = openAiImageCapabilities('gpt-image-2')!;

test('capability table distinguishes model families', () => {
  assert.equal(gpt1.sizing.mode, 'fixed');
  assert.equal(gpt1.inputFidelity.supported, true);
  assert.equal(gpt2.sizing.mode, 'flexible');
  assert.equal(gpt2.inputFidelity.supported, false);
  assert.equal(openAiImageCapabilities('gpt-image-1-mini')!.inputFidelity.supported, false);
  assert.equal(openAiImageCapabilities('gpt-4o-mini'), null);
});

test('fixed-size provider: native, crop and pad strategies', () => {
  assert.equal(planImageSize(dims(1, 1), gpt1, 'standard').strategy, 'native');
  assert.equal(planImageSize(dims(2, 3), gpt1, 'standard').strategy, 'native');
  const p57 = planImageSize(dims(5, 7), gpt1, 'standard');
  assert.equal(p57.strategy, 'crop');
  assert.deepEqual([p57.requestWidth, p57.requestHeight], [1024, 1536]);
  assert.ok(p57.compositionNote?.includes('top and bottom'));
  assert.equal(planImageSize(dims(9, 16), gpt1, 'standard').strategy, 'crop');
  const wide = planImageSize(dims(21, 9), gpt1, 'standard');
  assert.equal(wide.strategy, 'pad');
  assert.deepEqual([wide.requestWidth, wide.requestHeight], [1536, 1024]);
});

test('flexible provider renders the ratio natively within limits', () => {
  const p = planImageSize(dims(5, 7), gpt2, 'standard');
  assert.ok(p.requestWidth % 16 === 0 && p.requestHeight % 16 === 0);
  assert.ok(p.requestWidth * p.requestHeight >= 655_360);
  assert.ok(Math.abs(p.requestWidth / p.requestHeight - 5 / 7) < 0.02);
  const extreme = planImageSize(dims(4, 1), gpt2, 'standard');
  assert.equal(extreme.strategy, 'pad'); // beyond 3:1 max ratio
});

async function solid(w: number, h: number): Promise<Buffer> {
  return sharp({ create: { width: w, height: h, channels: 3, background: '#336699' } }).png().toBuffer();
}

test('post-processing crops to the exact ratio without stretching', async () => {
  const d = dims(5, 7);
  const plan = planImageSize(d, gpt1, 'standard');
  const out = await applySizePlan(await solid(1024, 1536), plan, d, { upscale: false });
  assert.equal(out.width, 1024);
  assert.equal(out.height, Math.round(1024 / (5 / 7)));
  assert.equal(out.adjustment.strategy, 'crop');
  assert.ok(out.adjustment.changedFraction > 0 && out.adjustment.changedFraction < 0.1);
});

test('post-processing pads extreme ratios and records it', async () => {
  const d = dims(21, 9);
  const plan = planImageSize(d, gpt1, 'standard');
  const out = await applySizePlan(await solid(1536, 1024), plan, d, { upscale: false });
  assert.equal(out.adjustment.strategy, 'pad');
  assert.ok(Math.abs(out.width / out.height - 21 / 9) < 0.01);
  assert.equal(out.height, 1024);
});

test('upscaling is real resampling, and exact requested pixels are honoured', async () => {
  const d = dims(1, 1, { pixels: { width: 1080, height: 1080 } });
  const plan = planImageSize(d, gpt1, 'standard');
  const out = await applySizePlan(await solid(1024, 1024), plan, d, { upscale: true });
  assert.ok(out.upscaled);
  assert.equal(out.width, 1080);
  const meta = await sharp(out.buffer).metadata();
  assert.equal(meta.width, 1080);
  const noUp = await applySizePlan(await solid(1024, 1024), plan, d, { upscale: false });
  assert.equal(noUp.width, 1024); // never invents pixels without upscaling enabled
});

test('physical sizes get an honest effective DPI', async () => {
  const d = dims(5, 7, { physical: { widthMm: 500, heightMm: 700 } });
  const out = await applySizePlan(await solid(1024, 1536), planImageSize(d, gpt1, 'standard'), d, { upscale: false });
  assert.equal(out.effectiveDpi, Math.round(1024 / (500 / 25.4)));
});

test('mock provider output is labelled and sized as requested', async () => {
  const m = new MockProvider({ id: 'm', type: 'mock', name: 'Mock' });
  assert.equal(m.isMock, true);
  const r = await m.generateImage({ model: 'mock-image', prompt: 'p', width: 320, height: 448, quality: null, references: [], inputFidelity: null, timeoutMs: 1000, label: 'A' });
  const meta = await sharp(r.image).metadata();
  assert.deepEqual([meta.width, meta.height], [320, 448]);
});

// ---- OpenAI adapter against a local fake server (request shape + error mapping) ----

function fakeOpenAi(handler: (req: http.IncomingMessage, body: Buffer) => { status: number; json: unknown }) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const { status, json } = handler(req, Buffer.concat(chunks));
      res.writeHead(status, { 'content-type': 'application/json', 'x-request-id': 'req_123' });
      res.end(JSON.stringify(json));
    });
  });
  return new Promise<{ url: string; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => server.close() })),
  );
}

test('OpenAI adapter: generation request shape and usage parsing', async () => {
  const png = await solid(8, 8);
  let seen: { url?: string; auth?: string; body?: Record<string, unknown> } = {};
  const srv = await fakeOpenAi((req, body) => {
    seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body.toString()) };
    return { status: 200, json: { data: [{ b64_json: png.toString('base64') }], usage: { input_tokens: 50, output_tokens: 4160, input_tokens_details: { text_tokens: 50, image_tokens: 0 } } } };
  });
  try {
    const p = new OpenAiProvider({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'sk-test', baseUrl: srv.url });
    const r = await p.generateImage({ model: 'gpt-image-1', prompt: 'hello', width: 1024, height: 1536, quality: 'high', references: [], inputFidelity: 'high', timeoutMs: 5000 });
    assert.equal(seen.url, '/v1/images/generations');
    assert.equal(seen.auth, 'Bearer sk-test');
    assert.equal(seen.body?.size, '1024x1536');
    assert.equal(seen.body?.quality, 'high');
    assert.equal(seen.body?.input_fidelity, undefined); // only sent with references (edits endpoint)
    assert.equal(r.usage.outputTokens, 4160);
    assert.equal(r.providerRequestId, 'req_123');
  } finally {
    srv.close();
  }
});

test('OpenAI adapter: reference images use the edits endpoint with input_fidelity only when supported', async () => {
  const png = await solid(8, 8);
  const bodies: string[] = [];
  const urls: string[] = [];
  const srv = await fakeOpenAi((req, body) => {
    urls.push(req.url ?? '');
    bodies.push(body.toString('latin1'));
    return { status: 200, json: { data: [{ b64_json: png.toString('base64') }] } };
  });
  try {
    const p = new OpenAiProvider({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'k', baseUrl: srv.url });
    const ref = [{ data: png, mime: 'image/png' }];
    await p.generateImage({ model: 'gpt-image-1', prompt: 'x', width: 1024, height: 1024, quality: 'medium', references: ref, inputFidelity: 'high', timeoutMs: 5000 });
    await p.generateImage({ model: 'gpt-image-2', prompt: 'x', width: 1024, height: 1024, quality: 'medium', references: ref, inputFidelity: 'high', timeoutMs: 5000 });
    assert.deepEqual(urls, ['/v1/images/edits', '/v1/images/edits']);
    assert.ok(bodies[0]!.includes('name="input_fidelity"'));
    assert.ok(bodies[0]!.includes('name="image[]"'));
    assert.ok(!bodies[1]!.includes('name="input_fidelity"')); // gpt-image-2 rejects it
  } finally {
    srv.close();
  }
});

test('OpenAI adapter: error classification', async () => {
  const cases: Array<[number, unknown, string, boolean]> = [
    [401, { error: { message: 'bad key' } }, 'auth', false],
    [429, { error: { message: 'slow down', code: 'rate_limit_exceeded' } }, 'rate_limit', true],
    [429, { error: { message: 'You exceeded your quota', code: 'insufficient_quota' } }, 'quota', false],
    [400, { error: { message: 'blocked', code: 'moderation_blocked' } }, 'content_policy', false],
    [400, { error: { message: 'bad size' } }, 'bad_request', false],
    [503, { error: { message: 'down' } }, 'unavailable', true],
  ];
  for (const [status, json, kind, retryable] of cases) {
    const srv = await fakeOpenAi(() => ({ status, json }));
    try {
      const p = new OpenAiProvider({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'k', baseUrl: srv.url });
      await assert.rejects(
        p.generateImage({ model: 'gpt-image-1', prompt: 'x', width: 1024, height: 1024, quality: null, references: [], inputFidelity: null, timeoutMs: 5000 }),
        (e: unknown) => e instanceof ProviderError && e.kind === kind && e.retryable === retryable,
      );
    } finally {
      srv.close();
    }
  }
});

test('OpenAI adapter: timeouts are retryable and flagged as possibly billed', async () => {
  const server = http.createServer(() => { /* never responds */ });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  try {
    const p = new OpenAiProvider({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'k', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` });
    await assert.rejects(
      p.generateImage({ model: 'gpt-image-1', prompt: 'x', width: 1024, height: 1024, quality: null, references: [], inputFidelity: null, timeoutMs: 300 }),
      (e: unknown) => e instanceof ProviderError && e.kind === 'timeout' && e.retryable && e.billingUncertain,
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('OpenAI adapter: analysis uses strict JSON schema output', async () => {
  let body: Record<string, any> = {};
  const srv = await fakeOpenAi((_req, b) => {
    body = JSON.parse(b.toString());
    return { status: 200, json: { model: 'gpt-4o-mini', choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30 } } };
  });
  try {
    const p = new OpenAiProvider({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'k', baseUrl: srv.url });
    const r = await p.analyze({ model: 'gpt-4o-mini', system: 'sys', parts: [{ type: 'text', text: 'hi' }, { type: 'image', inputId: 'i1', mime: 'image/png', data: Buffer.from('x') }], jsonSchema: { type: 'object' }, schemaName: 's', timeoutMs: 5000 });
    assert.equal(body.response_format.type, 'json_schema');
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.messages[1].content[1].type, 'image_url');
    assert.deepEqual(r.json, { a: 1 });
    assert.equal(r.usage?.inputTokens, 120);
  } finally {
    srv.close();
  }
});

test('production provider factory builds only real providers (no mock fallback)', () => {
  const factory = createProviderFactory();
  assert.equal(factory({ id: 'o', type: 'openai', name: 'OpenAI', apiKey: 'sk-test' }).isMock, false);
  assert.throws(() => factory({ id: 'm', type: 'mock', name: 'Mock' }), (e: unknown) => e instanceof ProviderError && /Unknown provider type "mock"/.test(e.message));
});

test('fitImageForStorage: keeps PNGs under the limit, re-encodes larger ones below it', async () => {
  const noisy = await sharp(randomBytes(600 * 600 * 3), { raw: { width: 600, height: 600, channels: 3 } }).png().toBuffer();
  const same = await fitImageForStorage(noisy, noisy.length + 1);
  assert.equal(same.buffer, noisy);
  assert.equal(same.reencoded, null);

  const limit = Math.floor(noisy.length / 2);
  const fit = await fitImageForStorage(noisy, limit);
  assert.ok(fit.buffer.length <= limit, `${fit.buffer.length} <= ${limit}`);
  assert.ok(fit.reencoded);
  const meta = await sharp(fit.buffer).metadata();
  assert.equal(meta.format, fit.ext === 'jpg' ? 'jpeg' : fit.ext);
  assert.equal(meta.width, fit.width);

  const alpha = await sharp({ create: { width: 300, height: 300, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).png().toBuffer();
  const tiny = await fitImageForStorage(Buffer.concat([alpha]), 64).catch((e: Error) => e);
  assert.ok(tiny instanceof Error || tiny.mime !== 'image/jpeg', 'transparent images are never flattened into JPEG');
});
