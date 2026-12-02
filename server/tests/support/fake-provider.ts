import sharp from 'sharp';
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
} from '../../src/ai/types';
import type { ProviderError } from '../../src/ai/types';

/**
 * AUTOMATED-TEST FAKE PROVIDER (test suite only; never part of the server build).
 *
 * Produces deterministic placeholder output so the pipeline can be exercised without credentials.
 * Every image it renders is visibly stamped "MOCK" and usage events record isMock = true. Tests
 * inject it explicitly through TestHarness; production code cannot construct or select it.
 */
export interface MockHooks {
  /** Return an error to make the call fail (failure injection for tests). */
  failImage?: (req: ImageRequest) => ProviderError | null;
  failAnalysis?: (req: AnalysisRequest) => ProviderError | null;
  failTranscription?: (req: TranscriptionRequest) => ProviderError | null;
  /** Override the structured analysis output. */
  analysisOutput?: (req: AnalysisRequest) => unknown;
  delayMs?: number;
  onImage?: (req: ImageRequest) => void;
}

const COLORS = ['#2f6f73', '#8a5a44', '#4b5d9c', '#7a6a2f', '#6b3f73', '#3f6b4b'];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}

function escapeXml(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

export class MockProvider implements AiProvider {
  readonly id: string;
  readonly type = 'mock';
  readonly name: string;
  readonly isMock = true;
  private readonly hooks: MockHooks;

  constructor(cfg: ProviderConfigInput, hooks: MockHooks = {}) {
    this.id = cfg.id;
    this.name = cfg.name;
    this.hooks = hooks;
  }

  capabilities(): ProviderCapabilities {
    return { analysis: true, vision: true, pdfInput: false, transcription: true, image: true };
  }

  imageCapabilities(model: string): ImageCapabilities {
    return {
      model,
      sizing: { mode: 'any', maxEdge: 2048 },
      qualityLevels: ['standard', 'high'],
      qualityMap: { standard: 'standard', high: 'high' },
      referenceImages: { supported: true, max: 8 },
      inputFidelity: { supported: false, values: [], note: 'Mock provider ignores reference fidelity.' },
      outputFormats: ['png'],
      notes: ['MOCK provider for development and tests. Output is a labelled placeholder, not AI-generated.'],
    };
  }

  private async delay(): Promise<void> {
    if (this.hooks.delayMs) await new Promise((r) => setTimeout(r, this.hooks.delayMs));
  }

  async testConnection(): Promise<ConnectionTestResult> {
    return { ok: true, message: 'Mock provider (development only) — no external connection made.', latencyMs: 0, models: ['mock-analysis', 'mock-transcribe', 'mock-image'] };
  }

  async analyze(req: AnalysisRequest): Promise<AnalysisResult> {
    await this.delay();
    const err = this.hooks.failAnalysis?.(req);
    if (err) throw err;
    const texts = req.parts.filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => p.text);
    const images = req.parts.filter((p) => p.type === 'image') as Array<{ inputId: string }>;
    const json = this.hooks.analysisOutput?.(req) ?? {
      description: `[mock analysis] ${texts.join(' ').replace(/\s+/g, ' ').slice(0, 400)}`,
      contentRequirements: [],
      visualReferences: images.map((i) => ({ inputId: i.inputId, role: 'reference image', useAsReference: true })),
      constraints: [],
      dimensionPhrases: [],
      contradictions: [],
      missingRequirements: [],
      warnings: ['Analysis produced by the MOCK provider.'],
    };
    const chars = texts.join('').length;
    return { json, model: req.model, durationMs: 1, usage: { inputTokens: Math.ceil(chars / 4), outputTokens: 50 } };
  }

  async transcribe(req: TranscriptionRequest): Promise<TranscriptionResult> {
    await this.delay();
    const err = this.hooks.failTranscription?.(req);
    if (err) throw err;
    return {
      text: `[mock transcription of ${req.filename}, ${req.audio.length} bytes]`,
      model: req.model,
      durationMs: 1,
      usage: { inputTokens: null, outputTokens: null, audioSeconds: null },
    };
  }

  async generateImage(req: ImageRequest): Promise<ImageResult> {
    await this.delay();
    this.hooks.onImage?.(req);
    const err = this.hooks.failImage?.(req);
    if (err) throw err;
    const color = COLORS[hash(req.prompt) % COLORS.length]!;
    const fontSize = Math.max(16, Math.round(Math.min(req.width, req.height) / 12));
    const label = escapeXml((req.label ?? 'image').slice(0, 40));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${req.width}" height="${req.height}">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="#111"/></linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <rect x="4%" y="4%" width="92%" height="92%" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="2"/>
      <text x="50%" y="46%" font-family="sans-serif" font-size="${fontSize}" fill="#fff" text-anchor="middle" font-weight="700">MOCK</text>
      <text x="50%" y="58%" font-family="sans-serif" font-size="${Math.round(fontSize / 2)}" fill="#fff" text-anchor="middle">${label} · ${req.width}x${req.height}</text>
    </svg>`;
    const image = await sharp(Buffer.from(svg)).png().toBuffer();
    return {
      image,
      mime: 'image/png',
      model: req.model,
      durationMs: 1,
      providerRequestId: `mock-${hash(req.prompt + req.width)}`,
      usage: { inputTokens: Math.ceil(req.prompt.length / 4), imageInputTokens: req.references.length * 100, outputTokens: 1000, imageCount: 1 },
    };
  }
}
