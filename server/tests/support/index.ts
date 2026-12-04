import { randomUUID } from 'node:crypto';
import { createProviderFactory, type ProviderFactory } from '../../src/ai';
import { AiRuntime } from '../../src/core/ai-runtime';
import { ConceptService } from '../../src/core/concepts';
import { Orchestrator, RetryLaterError } from '../../src/core/orchestrator';
import { TelegramApiError, silentLogger, type Clock, type InlineButton, type JobQueue, type ObjectStorage, type RateLimiter, type StorageRef, type TelegramApi } from '../../src/core/ports';
import type { StoredAsset } from '../../src/core/records';
import { TelegramBot, type TgMessage, type TgUpdate } from '../../src/core/telegram/bot';
import { MockProvider, type MockHooks } from './fake-provider';
import { MemoryStore } from './memory-store';

export { MemoryStore } from './memory-store';
export { MockProvider, type MockHooks } from './fake-provider';

export type QueueTask =
  | { type: 'analysis'; id: string; key: string; attempt: number; maxAttempts: number }
  | { type: 'generation'; id: string; key: string; attempt: number; maxAttempts: number }
  | { type: 'delivery'; id: string; key: string; attempt: number; maxAttempts: number };

/** In-memory queue with BullMQ-like jobId de-duplication (a key is accepted once). */
export class MemoryQueue implements JobQueue {
  tasks: QueueTask[] = [];
  seen = new Set<string>();
  failNext = false;
  private push(t: QueueTask) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Redis unavailable (simulated)');
    }
    if (this.seen.has(t.key)) return;
    this.seen.add(t.key);
    this.tasks.push(t);
  }
  async enqueueAnalysis(id: string, key: string) { this.push({ type: 'analysis', id, key, attempt: 1, maxAttempts: 3 }); }
  async enqueueGeneration(id: string, key: string, maxAttempts: number) { this.push({ type: 'generation', id, key, attempt: 1, maxAttempts }); }
  async enqueueDelivery(id: string, key: string) { this.push({ type: 'delivery', id, key, attempt: 1, maxAttempts: 5 }); }
}

/**
 * In-memory storage. Like the Cloudinary adapter it returns asset metadata from put(), and get()
 * requires that metadata back, so tests prove the canonical reference is persisted and threaded.
 */
export class MemoryStorage implements ObjectStorage {
  objects = new Map<string, { data: Buffer; contentType: string; asset: StoredAsset }>();
  failPuts = 0;
  puts = 0;
  /** Simulates the backend's per-image limit (Cloudinary Free: 10 MB). */
  maxImageBytes?: number;
  /** Uploads larger than maxImageBytes are rejected like Cloudinary does. */
  enforceLimit = true;
  async put(key: string, data: Buffer, contentType: string): Promise<StoredAsset> {
    this.puts++;
    if (this.failPuts > 0) {
      this.failPuts--;
      throw new Error('Storage unavailable (simulated)');
    }
    if (this.enforceLimit && this.maxImageBytes && contentType.startsWith('image/') && data.length > this.maxImageBytes) {
      throw new Error(`File size too large. Got ${data.length}. Maximum is ${this.maxImageBytes}.`);
    }
    const resourceType = contentType.startsWith('image/') ? 'image' : contentType.startsWith('audio/') ? 'video' : 'raw';
    const asset: StoredAsset = { provider: 'memory', assetId: `asset-${this.puts}`, publicId: key, resourceType, deliveryType: 'authenticated', format: null, version: this.puts, bytes: data.length, width: null, height: null };
    this.objects.set(key, { data: Buffer.from(data), contentType, asset });
    return asset;
  }
  async get(ref: StorageRef) {
    const o = this.objects.get(ref.storageKey);
    if (!o) throw new Error(`Object not found: ${ref.storageKey}`);
    if (ref.asset?.publicId !== o.asset.publicId) throw new Error(`Asset metadata missing or stale for ${ref.storageKey}`);
    return Buffer.from(o.data);
  }
  async delete(ref: StorageRef) { this.objects.delete(ref.storageKey); }
}

export interface SentItem {
  kind: 'message' | 'photo' | 'document' | 'reaction';
  chatId: number;
  text: string;
  bytes?: number;
  buttons?: InlineButton[][];
}

export class FakeTelegram implements TelegramApi {
  sent: SentItem[] = [];
  files = new Map<string, Buffer>();
  failSends = 0;
  failStatus = 500;
  private nextId = 1000;
  private maybeFail() {
    if (this.failSends > 0) {
      this.failSends--;
      throw new TelegramApiError(this.failStatus, 'simulated failure');
    }
  }
  async sendMessage(chatId: number, text: string, opts?: { buttons?: InlineButton[][] }) {
    this.sent.push({ kind: 'message', chatId, text, ...(opts?.buttons ? { buttons: opts.buttons } : {}) });
    return { messageId: this.nextId++ };
  }
  async sendPhoto(chatId: number, photo: Buffer, _f: string, caption: string, options?: { buttons?: InlineButton[][] }) {
    this.maybeFail();
    this.sent.push({ kind: 'photo', chatId, text: caption, bytes: photo.length, buttons: options?.buttons });
    return { messageId: this.nextId++ };
  }
  async sendDocument(chatId: number, doc: Buffer, _f: string, caption: string, options?: { buttons?: InlineButton[][] }) {
    this.maybeFail();
    this.sent.push({ kind: 'document', chatId, text: caption, bytes: doc.length, buttons: options?.buttons });
    return { messageId: this.nextId++ };
  }
  async setReaction(chatId: number, _m: number, emoji: string) { this.sent.push({ kind: 'reaction', chatId, text: emoji }); }
  async answerCallback() {}
  async getFile(fileId: string) {
    const f = this.files.get(fileId);
    if (!f) throw new TelegramApiError(400, 'file not found');
    return { filePath: fileId, fileSize: f.length };
  }
  async downloadFile(path: string, maxBytes: number) {
    const f = this.files.get(path)!;
    if (f.length > maxBytes) throw new Error('File too large');
    return Buffer.from(f);
  }
  messages(chatId?: number) { return this.sent.filter((s) => s.kind === 'message' && (chatId === undefined || s.chatId === chatId)).map((s) => s.text); }
  images(chatId?: number) { return this.sent.filter((s) => (s.kind === 'photo' || s.kind === 'document') && (chatId === undefined || s.chatId === chatId)); }
}

export class AllowAllRateLimiter implements RateLimiter {
  async hit() { return true; }
}

export class ManualClock implements Clock {
  constructor(public t = new Date('2026-11-19T10:00:00Z').getTime()) {}
  now() { return new Date(this.t); }
  advance(ms: number) { this.t += ms; }
}

/** Wires the full core with in-memory adapters and the test-only fake AI provider. */
export class TestHarness {
  store = new MemoryStore();
  storage = new MemoryStorage();
  queue = new MemoryQueue();
  telegram = new FakeTelegram();
  clock: Clock;
  hooks: MockHooks;
  factory: ProviderFactory;
  ai: AiRuntime;
  orchestrator: Orchestrator;
  bot: TelegramBot;
  concepts: ConceptService;
  private updateId = 1;
  private messageId = 1;

  constructor(opts: { hooks?: MockHooks; clock?: Clock } = {}) {
    this.hooks = opts.hooks ?? {};
    this.clock = opts.clock ?? { now: () => new Date() };
    // The fake provider is injected explicitly here; the production factory only knows real providers.
    const production = createProviderFactory();
    this.factory = (cfg) => (cfg.type === 'mock' ? new MockProvider(cfg, this.hooks) : production(cfg));
    this.ai = new AiRuntime(this.store, this.factory, this.clock);
    const deps = { store: this.store, storage: this.storage, queue: this.queue, telegram: this.telegram, ai: this.ai, logger: silentLogger, clock: this.clock };
    this.orchestrator = new Orchestrator(deps);
    this.bot = new TelegramBot({ ...deps, rateLimiter: new AllowAllRateLimiter() });
    this.concepts = new ConceptService(this.store, this.clock);
  }

  /** Configure a mock provider for all three roles. */
  async useMockProvider(): Promise<string> {
    const p = await this.store.createProvider({ name: 'Mock (dev)', type: 'mock', enabled: true, baseUrl: null, organization: null, rateLimitPerMinute: null }, null);
    await this.store.saveAiSettings({
      roles: { analysis: { providerId: p.id, model: 'mock-analysis' }, transcription: { providerId: p.id, model: 'mock-transcribe' }, image: { providerId: p.id, model: 'mock-image' } },
      pricing: { 'mock-image': { currency: 'USD', perImage: 0.04, reference: 'test' }, 'mock-analysis': { currency: 'USD', inputTokensPerMillion: 1, outputTokensPerMillion: 2, reference: 'test' } },
    });
    return p.id;
  }

  async addConcept(name: string, prompt: string, enabled = true) {
    const c = await this.concepts.create({ name, description: '', prompt }, 'admin');
    const v = (await this.store.listVersions(c.id))[0]!;
    await this.concepts.publish(c.id, v.id, 'admin');
    if (enabled) await this.concepts.setEnabled(c.id, true, 'admin');
    return (await this.store.getConcept(c.id))!;
  }

  private base(fromId: number, extra: Partial<TgMessage>): TgUpdate {
    return {
      update_id: this.updateId++,
      message: { message_id: this.messageId++, date: Math.floor(Date.now() / 1000), chat: { id: fromId, type: 'private' }, from: { id: fromId, first_name: `User${fromId}` }, ...extra },
    };
  }
  text(fromId: number, text: string) { return this.bot.handleUpdate(this.base(fromId, { text })); }
  async photo(fromId: number, data: Buffer, caption?: string) {
    const fileId = `photo-${randomUUID()}`;
    this.telegram.files.set(fileId, data);
    return this.bot.handleUpdate(this.base(fromId, { photo: [{ file_id: fileId, file_unique_id: fileId, width: 64, height: 64, file_size: data.length }], ...(caption ? { caption } : {}) }));
  }
  async voice(fromId: number, data: Buffer, duration = 4) {
    const fileId = `voice-${randomUUID()}`;
    this.telegram.files.set(fileId, data);
    return this.bot.handleUpdate(this.base(fromId, { voice: { file_id: fileId, file_unique_id: fileId, duration, file_size: data.length, mime_type: 'audio/ogg' } }));
  }
  async document(fromId: number, data: Buffer, name: string) {
    const fileId = `doc-${randomUUID()}`;
    this.telegram.files.set(fileId, data);
    return this.bot.handleUpdate(this.base(fromId, { document: { file_id: fileId, file_unique_id: fileId, file_name: name, file_size: data.length } }));
  }
  rawUpdate(u: TgUpdate) { return this.bot.handleUpdate(u); }

  /** Process queued work like the BullMQ workers would (with retries), until the queue is empty. */
  async drain(opts: { maxSteps?: number; onTask?: (t: QueueTask) => void } = {}): Promise<number> {
    let steps = 0;
    while (this.queue.tasks.length && steps < (opts.maxSteps ?? 500)) {
      const t = this.queue.tasks.shift()!;
      opts.onTask?.(t);
      steps++;
      const ctx = { executionId: `${t.key}-a${t.attempt}`, finalAttempt: t.attempt >= t.maxAttempts };
      try {
        if (t.type === 'analysis') await this.orchestrator.runAnalysis(t.id, ctx);
        else if (t.type === 'generation') {
          const r = await this.orchestrator.runGeneration(t.id, ctx);
          if (r === 'retry') throw new RetryLaterError('retry');
        } else await this.orchestrator.runDelivery(t.id);
      } catch (e) {
        if (e instanceof RetryLaterError && t.attempt < t.maxAttempts) this.queue.tasks.push({ ...t, attempt: t.attempt + 1 });
        else if (!(e instanceof RetryLaterError)) throw e;
      }
    }
    return steps;
  }
}
