import type {
  AiProvider,
  AnalysisRequest,
  AnalysisResult,
  ConnectionTestResult,
  ImageCapabilities,
  ImageRequest,
  ImageResult,
  ProviderCapabilities,
  ProviderConfigInput,
  TranscriptionRequest,
  TranscriptionResult,
} from '../types';
import { ProviderError } from '../types';

/**
 * OpenAI adapter (Chat Completions for multimodal analysis, Audio Transcriptions, Images API).
 * Uses Node's built-in fetch/FormData — no SDK dependency.
 *
 * Image model capability table (verified against OpenAI API reference, 2026):
 *  - gpt-image-1 / gpt-image-1.5: fixed sizes 1024x1024, 1536x1024, 1024x1536; `input_fidelity` low|high.
 *  - gpt-image-1-mini: fixed sizes; no `input_fidelity`.
 *  - gpt-image-2 family (2, 2.5-*, 2.6-*): flexible sizes (edges multiple of 16, max edge 3840,
 *    ratio <= 3:1, 0.65–8.3 MP); `input_fidelity` is rejected (reference fidelity is always high).
 * Unknown gpt-image-* models get the conservative fixed-size profile without input_fidelity.
 */

const FIXED_SIZES = [
  { width: 1024, height: 1024 },
  { width: 1536, height: 1024 },
  { width: 1024, height: 1536 },
];

export function openAiImageCapabilities(model: string): ImageCapabilities | null {
  const m = model.trim().toLowerCase();
  if (!/^(gpt-image-|chatgpt-image)/.test(m)) return null;
  const base = {
    model,
    qualityLevels: ['low', 'medium', 'high'],
    qualityMap: { standard: 'medium', high: 'high' } as const,
    referenceImages: { supported: true, max: 16 },
    outputFormats: ['png', 'jpeg', 'webp'],
  };
  if (/^gpt-image-[2-9]/.test(m)) {
    return {
      ...base,
      sizing: { mode: 'flexible', maxEdge: 3840, multipleOf: 16, maxRatio: 3, minPixels: 655_360, maxPixels: 8_294_400 },
      inputFidelity: { supported: false, values: [], note: 'This model always applies high fidelity to reference images; the parameter is not sent.' },
      notes: ['Any valid resolution: edges multiple of 16, max 3840px, ratio up to 3:1.'],
    };
  }
  const fidelity = /^gpt-image-1(\.5)?$|^gpt-image-1(\.5)?-\d{4}/.test(m);
  return {
    ...base,
    sizing: { mode: 'fixed', sizes: FIXED_SIZES },
    inputFidelity: fidelity
      ? { supported: true, values: ['low', 'high'], note: 'Mapped from Reference Fidelity: Low → low, Medium/High → high.' }
      : { supported: false, values: [], note: 'Not supported by this model; fidelity is expressed through prompt wording only.' },
    notes: ['Native sizes are 1:1, 3:2 and 2:3. Other ratios are produced by a recorded crop or pad step.'],
  };
}

function classifyHttp(status: number, body: { error?: { message?: string; code?: string; type?: string } } | null, billable: boolean): ProviderError {
  const msg = body?.error?.message?.slice(0, 500) || `HTTP ${status}`;
  const code = body?.error?.code ?? body?.error?.type ?? '';
  if (status === 401 || status === 403) return new ProviderError('auth', `Authentication failed: ${msg}`, { status });
  if (status === 429) {
    if (/insufficient_quota|billing/.test(code + msg)) return new ProviderError('quota', `Quota exhausted: ${msg}`, { status });
    return new ProviderError('rate_limit', `Rate limited: ${msg}`, { status });
  }
  if (/moderation|content_policy|safety/.test(code + msg)) return new ProviderError('content_policy', `Rejected by provider safety system: ${msg}`, { status });
  if (status === 400 || status === 404 || status === 422) return new ProviderError('bad_request', msg, { status });
  if (status >= 500) return new ProviderError('unavailable', `Provider error: ${msg}`, { status, billingUncertain: billable });
  return new ProviderError('unknown', msg, { status });
}

export class OpenAiProvider implements AiProvider {
  readonly id: string;
  readonly type = 'openai';
  readonly name: string;
  readonly isMock = false;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly organization: string | null;

  constructor(cfg: ProviderConfigInput) {
    if (!cfg.apiKey) throw new ProviderError('auth', 'OpenAI provider has no API key configured', { retryable: false });
    this.id = cfg.id;
    this.name = cfg.name;
    this.apiKey = cfg.apiKey;
    this.baseUrl = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.organization = cfg.organization ?? null;
  }

  capabilities(): ProviderCapabilities {
    return { analysis: true, vision: true, pdfInput: true, transcription: true, image: true };
  }

  imageCapabilities(model: string): ImageCapabilities | null {
    return openAiImageCapabilities(model);
  }

  private headers(json: boolean): Record<string, string> {
    const h: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` };
    if (json) h['Content-Type'] = 'application/json';
    if (this.organization) h['OpenAI-Organization'] = this.organization;
    return h;
  }

  private async request<T>(path: string, init: { method: string; body?: string | FormData; json?: boolean; timeoutMs: number; billable: boolean }): Promise<{ data: T; requestId: string | null }> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method,
        headers: this.headers(init.json ?? false),
        body: init.body,
        signal: AbortSignal.timeout(init.timeoutMs),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new ProviderError('timeout', `Request timed out after ${init.timeoutMs} ms`, { billingUncertain: init.billable });
      }
      throw new ProviderError('unavailable', `Network error contacting provider: ${(e as Error)?.message?.replaceAll(this.apiKey, '[redacted]') ?? 'unknown'}`, { billingUncertain: init.billable });
    }
    const requestId = res.headers.get('x-request-id');
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      if (!res.ok) throw classifyHttp(res.status, null, init.billable);
      throw new ProviderError('invalid_response', 'Provider returned non-JSON response');
    }
    if (!res.ok) {
      const failure = body as { error?: { message?: string; code?: string; type?: string } } | null;
      if (typeof failure?.error?.message === 'string') failure.error.message = failure.error.message.replaceAll(this.apiKey, '[redacted]');
      throw classifyHttp(res.status, failure, init.billable);
    }
    return { data: body as T, requestId };
  }

  async testConnection(timeoutMs = 15000): Promise<ConnectionTestResult> {
    const t0 = Date.now();
    try {
      const { data } = await this.request<{ data: Array<{ id: string }> }>('/models', { method: 'GET', timeoutMs, billable: false });
      const models = (data.data ?? []).map((m) => m.id).sort();
      return { ok: true, message: `Connected. ${models.length} models available.`, latencyMs: Date.now() - t0, models };
    } catch (e) {
      return { ok: false, message: (e as Error).message, latencyMs: Date.now() - t0 };
    }
  }

  async analyze(req: AnalysisRequest): Promise<AnalysisResult> {
    const t0 = Date.now();
    const content = req.parts.map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'image') return { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data.toString('base64')}`, detail: 'auto' } };
      return { type: 'file', file: { filename: p.filename, file_data: `data:application/pdf;base64,${p.data.toString('base64')}` } };
    });
    const body = {
      model: req.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content },
      ],
      response_format: { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.jsonSchema } },
      max_completion_tokens: 4000,
    };
    const { data } = await this.request<{
      model: string;
      choices: Array<{ message: { content: string | null; refusal?: string | null }; finish_reason: string }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }>('/chat/completions', { method: 'POST', body: JSON.stringify(body), json: true, timeoutMs: req.timeoutMs, billable: true });
    const choice = data.choices?.[0];
    if (choice?.message?.refusal) throw new ProviderError('content_policy', `Model refused: ${choice.message.refusal.slice(0, 300)}`);
    if (!choice?.message?.content) throw new ProviderError('invalid_response', 'Analysis returned no content');
    let json: unknown;
    try {
      json = JSON.parse(choice.message.content);
    } catch {
      throw new ProviderError('invalid_response', 'Analysis output was not valid JSON', { retryable: true });
    }
    return {
      json,
      model: data.model ?? req.model,
      durationMs: Date.now() - t0,
      usage: data.usage ? { inputTokens: data.usage.prompt_tokens ?? null, outputTokens: data.usage.completion_tokens ?? null } : null,
    };
  }

  async transcribe(req: TranscriptionRequest): Promise<TranscriptionResult> {
    const t0 = Date.now();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(req.audio)], { type: req.mime }), req.filename);
    form.append('model', req.model);
    form.append('response_format', 'json');
    const { data } = await this.request<{
      text: string;
      usage?: { type?: string; input_tokens?: number; output_tokens?: number; seconds?: number };
    }>('/audio/transcriptions', { method: 'POST', body: form, timeoutMs: req.timeoutMs, billable: true });
    if (typeof data.text !== 'string') throw new ProviderError('invalid_response', 'Transcription returned no text');
    const u = data.usage;
    return {
      text: data.text,
      model: req.model,
      durationMs: Date.now() - t0,
      usage: u
        ? {
            inputTokens: u.type === 'tokens' ? (u.input_tokens ?? null) : null,
            outputTokens: u.type === 'tokens' ? (u.output_tokens ?? null) : null,
            audioSeconds: u.type === 'duration' ? (u.seconds ?? null) : null,
          }
        : null,
    };
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    const t0 = Date.now();
    const caps = openAiImageCapabilities(req.model);
    if (!caps) throw new ProviderError('unsupported', `Model "${req.model}" is not a supported OpenAI image model`);
    const size = `${req.width}x${req.height}`;
    type ImagesResponse = {
      data: Array<{ b64_json?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { text_tokens?: number; image_tokens?: number } };
    };
    let result: { data: ImagesResponse; requestId: string | null };

    if (req.references.length > 0 && caps.referenceImages.supported) {
      const form = new FormData();
      form.append('model', req.model);
      form.append('prompt', req.prompt);
      form.append('size', size);
      form.append('n', '1');
      if (req.quality) form.append('quality', req.quality);
      if (req.inputFidelity && caps.inputFidelity.supported) form.append('input_fidelity', req.inputFidelity);
      req.references.slice(0, caps.referenceImages.max).forEach((r, i) => {
        const ext = r.mime === 'image/jpeg' ? 'jpg' : r.mime === 'image/webp' ? 'webp' : 'png';
        form.append('image[]', new Blob([new Uint8Array(r.data)], { type: r.mime }), `reference-${i + 1}.${ext}`);
      });
      result = await this.request<ImagesResponse>('/images/edits', { method: 'POST', body: form, timeoutMs: req.timeoutMs, billable: true });
    } else {
      const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, size, n: 1, output_format: 'png' };
      if (req.quality) body.quality = req.quality;
      result = await this.request<ImagesResponse>('/images/generations', { method: 'POST', body: JSON.stringify(body), json: true, timeoutMs: req.timeoutMs, billable: true });
    }

    const b64 = result.data.data?.[0]?.b64_json;
    if (!b64) throw new ProviderError('invalid_response', 'Image response contained no image data', { billingUncertain: true });
    const u = result.data.usage;
    const imageIn = u?.input_tokens_details?.image_tokens ?? null;
    const textIn = u?.input_tokens_details?.text_tokens ?? (u?.input_tokens != null && imageIn == null ? u.input_tokens : null);
    return {
      image: Buffer.from(b64, 'base64'),
      mime: 'image/png',
      model: req.model,
      durationMs: Date.now() - t0,
      providerRequestId: result.requestId,
      usage: { inputTokens: textIn, imageInputTokens: imageIn, outputTokens: u?.output_tokens ?? null, imageCount: 1 },
    };
  }
}
