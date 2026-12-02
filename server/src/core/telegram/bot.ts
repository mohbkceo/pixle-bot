import { randomUUID } from 'node:crypto';
import { ACTIVE_SESSION_STATUSES, IMAGE_EXTENSIONS, PROCESSING_SESSION_STATUSES, errorMessage, sniffMedia, type InputKind, type Limits } from '../../shared';
import type { Clock, JobQueue, Logger, ObjectStorage, RateLimiter, Store, TelegramApi } from '../ports';
import type { SessionRec, StoredFile, TelegramUserRec } from '../records';
import { STAGE_LABELS, msg } from './messages';

/* Minimal Telegram Bot API update shapes (only the fields we use). */
export interface TgUser { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string; language_code?: string }
export interface TgChat { id: number; type: string }
export interface TgPhotoSize { file_id: string; file_unique_id: string; width: number; height: number; file_size?: number }
export interface TgFileBase { file_id: string; file_unique_id: string; file_size?: number; mime_type?: string }
export interface TgMessage {
  message_id: number;
  date: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: TgPhotoSize[];
  voice?: TgFileBase & { duration: number };
  audio?: TgFileBase & { duration: number; file_name?: string };
  document?: TgFileBase & { file_name?: string };
  video?: TgFileBase;
  video_note?: TgFileBase;
  sticker?: TgFileBase;
  animation?: TgFileBase;
  media_group_id?: string;
}
export interface TgCallbackQuery { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: TgChat } }
export interface TgUpdate { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: TgCallbackQuery }

export interface BotDeps {
  store: Store;
  storage: ObjectStorage;
  telegram: TelegramApi;
  queue: JobQueue;
  logger: Logger;
  clock: Clock;
  rateLimiter: RateLimiter;
}

const HISTORY_PAGE = 5;
const TELEGRAM_DOWNLOAD_LIMIT = 20 * 1024 * 1024; // Bot API getFile limit
const RATE_LIMIT = { count: 30, windowSec: 60 };

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function profileOf(from: TgUser, chatId: number) {
  const displayName = [from.first_name, from.last_name].filter(Boolean).join(' ').trim() || from.username || `User ${from.id}`;
  return { telegramId: from.id, chatId, username: from.username ?? null, displayName: displayName.slice(0, 120), languageCode: from.language_code ?? null };
}

/** Parses "/cmd@botname args". Returns null for non-commands. Standalone "done" counts as /done. */
export function parseCommand(text: string | undefined): { cmd: string; args: string } | null {
  if (!text) return null;
  const t = text.trim();
  if (/^done$/i.test(t)) return { cmd: 'done', args: '' };
  const m = /^\/([a-z_]+)(?:@\w+)?(?:\s+(.*))?$/is.exec(t);
  if (!m) return null;
  return { cmd: m[1]!.toLowerCase(), args: (m[2] ?? '').trim() };
}

/**
 * Telegram update handler. Runs synchronously inside the webhook (or the polling runner) and
 * performs only cheap work: persistence, attachment download and queueing. No AI calls here.
 */
export class TelegramBot {
  constructor(private readonly d: BotDeps) {}

  private now(): Date {
    return this.d.clock.now();
  }

  private async reply(chatId: number, text: string, buttons?: Array<Array<{ text: string; callbackData: string }>>): Promise<void> {
    try {
      await this.d.telegram.sendMessage(chatId, text, buttons ? { buttons } : undefined);
    } catch (e) {
      this.d.logger.warn({ chatId, err: errorMessage(e) }, 'telegram reply failed');
    }
  }

  /** Entry point. Throws only on infrastructure failures (so the webhook can answer 500 and Telegram retries). */
  async handleUpdate(update: TgUpdate): Promise<'processed' | 'duplicate' | 'ignored'> {
    const type = update.message ? 'message' : update.callback_query ? 'callback_query' : update.edited_message ? 'edited_message' : 'other';
    const claim = await this.d.store.claimTelegramUpdate(update.update_id, type, this.now());
    if (claim === 'duplicate') return 'duplicate';
    await this.d.store.noteTelegramActivity(this.now());
    try {
      let result: 'processed' | 'ignored' = 'ignored';
      if (update.message) result = await this.onMessage(update.message);
      else if (update.callback_query) result = await this.onCallback(update.callback_query);
      await this.d.store.completeTelegramUpdate(update.update_id, true, null);
      return result;
    } catch (e) {
      this.d.logger.error({ updateId: update.update_id, err: errorMessage(e) }, 'telegram update failed');
      await this.d.store.completeTelegramUpdate(update.update_id, false, errorMessage(e).slice(0, 500)).catch(() => undefined);
      const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
      if (chatId) await this.reply(chatId, msg.internalError);
      return 'processed';
    }
  }

  private async authorize(from: TgUser | undefined, chat: TgChat): Promise<TelegramUserRec | null> {
    if (!from || from.is_bot) return null;
    if (chat.type !== 'private') {
      await this.reply(chat.id, msg.notPrivate);
      return null;
    }
    const settings = await this.d.store.getBotSettings();
    const user = await this.d.store.upsertTelegramUser(profileOf(from, chat.id), settings.config.newUserPolicy === 'auto_approve' ? 'active' : 'pending', this.now());
    if (user.status === 'blocked') {
      await this.reply(chat.id, msg.blocked);
      return null;
    }
    if (user.status === 'pending') {
      await this.reply(chat.id, msg.pending);
      return null;
    }
    if (!(await this.d.rateLimiter.hit(`tg:${user.telegramId}`, RATE_LIMIT.count, RATE_LIMIT.windowSec))) {
      // Notify once per window, then drop silently.
      if (await this.d.rateLimiter.hit(`tg-notice:${user.telegramId}`, 1, RATE_LIMIT.windowSec)) await this.reply(chat.id, msg.rateLimited);
      return null;
    }
    return user;
  }

  private async onMessage(m: TgMessage): Promise<'processed' | 'ignored'> {
    const user = await this.authorize(m.from, m.chat);
    if (!user) return 'ignored';
    const cmd = parseCommand(m.text);
    if (cmd) {
      switch (cmd.cmd) {
        case 'new': await this.cmdNew(user); break;
        case 'done': await this.cmdDone(user); break;
        case 'cancel': await this.cmdCancel(user); break;
        case 'status': await this.cmdStatus(user); break;
        case 'history': await this.cmdHistory(user, Number.parseInt(cmd.args, 10) || 1); break;
        default: {
          const s = await this.d.store.getBotSettings();
          await this.reply(user.chatId, msg.help(cmd.cmd === 'start' ? s.config.welcomeMessage : null));
        }
      }
      return 'processed';
    }
    await this.onInput(user, m);
    return 'processed';
  }

  // ------------------------------------------------------------------ limits

  private async checkGenerationLimits(user: TelegramUserRec, limits: Limits, upcomingJobs: number): Promise<string | null> {
    const since = startOfUtcDay(this.now());
    if (limits.dailyGenerationQuota > 0) { // 0 = no daily quota
      const today = await this.d.store.countUserJobs(user.id, { createdSince: since });
      if (today + upcomingJobs > limits.dailyGenerationQuota) return msg.quotaReached(limits.dailyGenerationQuota);
    }
    const pending = await this.d.store.countUserJobs(user.id, { statuses: ['PENDING', 'PROCESSING', 'RETRYING'] });
    if (pending + upcomingJobs > limits.maxPendingGenerationsPerUser) return msg.pendingLimit(limits.maxPendingGenerationsPerUser);
    if (limits.dailyCostBudgetUsd !== null) {
      const spent = await this.d.store.sumUserCost(user.id, since);
      if (spent >= limits.dailyCostBudgetUsd) return msg.budgetReached;
    }
    return null;
  }

  // ------------------------------------------------------------------ commands

  async cmdNew(user: TelegramUserRec): Promise<void> {
    const existing = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
    if (existing) return this.reply(user.chatId, msg.sessionExists(existing.inputCount));
    const { limits } = await this.d.store.getBotSettings();
    const active = await this.d.store.countSessions(user.id, ACTIVE_SESSION_STATUSES);
    if (active >= limits.maxActiveSessionsPerUser) return this.reply(user.chatId, msg.activeLimit);
    const limitMsg = await this.checkGenerationLimits(user, limits, 1);
    if (limitMsg) return this.reply(user.chatId, limitMsg);
    const session = await this.d.store.createSession({ telegramUserId: user.id, chatId: user.chatId, now: this.now() });
    if (!session) {
      const again = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
      return this.reply(user.chatId, msg.sessionExists(again?.inputCount ?? 0));
    }
    await this.reply(user.chatId, msg.sessionStarted);
  }

  async cmdDone(user: TelegramUserRec): Promise<void> {
    const session = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
    if (!session) {
      const processing = await this.d.store.findSessionByStatus(user.id, PROCESSING_SESSION_STATUSES);
      return this.reply(user.chatId, processing ? msg.alreadyProcessing : msg.noSession);
    }
    if (session.inputCount === 0) return this.reply(user.chatId, msg.emptySession);
    const { limits } = await this.d.store.getBotSettings();
    const concepts = (await this.d.store.listActiveConceptsWithVersions()).length;
    const limitMsg = await this.checkGenerationLimits(user, limits, concepts);
    if (limitMsg) return this.reply(user.chatId, limitMsg);

    // Atomic: only one /done can win; the input snapshot is frozen in the same write.
    const finalized = await this.d.store.finalizeSession(session.id, this.now());
    if (!finalized) return this.reply(user.chatId, msg.alreadyProcessing);
    try {
      await this.d.queue.enqueueAnalysis(finalized.id, `analysis-${finalized.id}-1`);
    } catch (e) {
      // Session stays FINALIZING; the recovery loop re-enqueues it.
      this.d.logger.error({ sessionId: finalized.id, err: errorMessage(e) }, 'enqueue analysis failed');
      return this.reply(user.chatId, msg.queueDelayed);
    }
    await this.reply(user.chatId, msg.finalized(finalized.finalInputCount ?? finalized.inputCount, concepts));
  }

  async cmdCancel(user: TelegramUserRec): Promise<void> {
    const session = await this.d.store.findSessionByStatus(user.id, ['COLLECTING', 'WAITING_FOR_CLARIFICATION']);
    if (!session) {
      const processing = await this.d.store.findSessionByStatus(user.id, PROCESSING_SESSION_STATUSES);
      return this.reply(user.chatId, processing ? msg.cannotCancel : msg.noSession);
    }
    const cancelled = await this.d.store.transitionSession(session.id, [session.status], 'CANCELLED', { cancelledAt: this.now() });
    if (!cancelled) return this.reply(user.chatId, msg.cannotCancel);
    await this.reply(user.chatId, msg.cancelled(cancelled.inputCount));
  }

  async cmdStatus(user: TelegramUserRec): Promise<void> {
    const s = await this.d.store.findLatestSession(user.id);
    if (!s) return this.reply(user.chatId, msg.noSession);
    const lines = [`Request ${s.id.slice(-6)} — ${STAGE_LABELS[s.status]}`];
    if (s.status === 'COLLECTING') lines.push(`Inputs received: ${s.inputCount}. Send /done when ready.`);
    if (s.status === 'WAITING_FOR_CLARIFICATION' && s.clarification) lines.push(`Question: ${s.clarification.question}`);
    const batches = await this.d.store.listBatches(s.id);
    const latest = batches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (latest) {
      const jobs = await this.d.store.listJobs({ batchId: latest.id });
      const count = (st: string[]) => jobs.filter((j) => st.includes(j.status)).length;
      lines.push(`Concepts: ${jobs.length} · Completed: ${count(['SUCCEEDED'])} · Failed: ${count(['FAILED', 'CANCELLED'])} · Pending: ${count(['PENDING', 'PROCESSING', 'RETRYING'])}`);
    }
    if (s.status === 'FAILED' && s.failureReason) lines.push(`Reason: ${s.failureReason.slice(0, 200)}`);
    await this.reply(user.chatId, lines.join('\n'));
  }

  async cmdHistory(user: TelegramUserRec, page: number): Promise<void> {
    const p = Math.max(1, page);
    const { items, total } = await this.d.store.listSessionsForUser(user.id, ['COMPLETED', 'PARTIALLY_COMPLETED'], (p - 1) * HISTORY_PAGE, HISTORY_PAGE);
    if (total === 0) return this.reply(user.chatId, msg.historyEmpty);
    const pages = Math.ceil(total / HISTORY_PAGE);
    const lines = [`Your generations (page ${p}/${pages}):`];
    const buttons: Array<Array<{ text: string; callbackData: string }>> = [];
    for (const s of items) {
      const imgs = await this.d.store.listImages({ sessionId: s.id });
      const date = (s.completedAt ?? s.createdAt).toISOString().slice(0, 16).replace('T', ' ');
      lines.push(`• ${s.id.slice(-6)} — ${date} UTC — ${imgs.length} image(s)`);
      if (imgs.length) buttons.push([{ text: `Get images ${s.id.slice(-6)}`, callbackData: `hist:${s.id}` }]);
    }
    const nav: Array<{ text: string; callbackData: string }> = [];
    if (p > 1) nav.push({ text: '◀ Newer', callbackData: `histp:${p - 1}` });
    if (p < pages) nav.push({ text: 'Older ▶', callbackData: `histp:${p + 1}` });
    if (nav.length) buttons.push(nav);
    await this.reply(user.chatId, lines.join('\n'), buttons);
  }

  private async onCallback(q: TgCallbackQuery): Promise<'processed' | 'ignored'> {
    const chat = q.message?.chat ?? { id: q.from.id, type: 'private' };
    await this.d.telegram.answerCallback(q.id).catch(() => undefined);
    const user = await this.authorize(q.from, chat);
    if (!user || !q.data) return 'ignored';
    const [kind, arg] = q.data.split(':');
    if (kind === 'histp') {
      await this.cmdHistory(user, Number(arg) || 1);
      return 'processed';
    }
    if (kind === 'hist' && arg) {
      const session = await this.d.store.getSession(arg);
      // Ownership check: users can only retrieve their own results.
      if (!session || session.telegramUserId !== user.id) {
        await this.reply(user.chatId, msg.historyNotFound);
        return 'processed';
      }
      const images = await this.d.store.listImages({ sessionId: session.id });
      for (const img of images) {
        const job = await this.d.store.getJob(img.jobId);
        const buf = await this.d.storage.get(img);
        const cap = `${job?.concept.conceptName ?? 'Image'} · ${img.dimensions.aspectRatio} (from history)`;
        try {
          await this.d.telegram.sendDocument(user.chatId, buf, `${img.id}.png`, cap);
        } catch (e) {
          this.d.logger.warn({ imageId: img.id, err: errorMessage(e) }, 'history resend failed');
        }
      }
      return 'processed';
    }
    return 'ignored';
  }

  // ------------------------------------------------------------------ inputs

  private async onInput(user: TelegramUserRec, m: TgMessage): Promise<void> {
    let session: SessionRec | null = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
    let mode: 'collect' | 'clarify' = 'collect';
    if (!session) {
      session = await this.d.store.findSessionByStatus(user.id, ['WAITING_FOR_CLARIFICATION']);
      if (session) mode = 'clarify';
    }
    if (!session) {
      const processing = await this.d.store.findSessionByStatus(user.id, PROCESSING_SESSION_STATUSES);
      return this.reply(user.chatId, processing ? msg.lateInput : msg.noSessionForInput);
    }
    const { limits } = await this.d.store.getBotSettings();

    // Classify and (for files) download + validate BEFORE reserving a slot.
    let kind: InputKind;
    let file: StoredFile | null = null;
    const text = m.text ?? null;
    if (m.text) kind = 'text';
    else if (m.photo?.length || m.voice || m.audio || m.document) {
      const res = await this.ingestFile(user, session, m, limits);
      if (!res) return;
      kind = res.kind;
      file = res.file;
    } else {
      const what = m.video || m.video_note ? 'video' : m.sticker ? 'a sticker' : m.animation ? 'an animation' : 'this message type';
      return this.reply(user.chatId, msg.unsupported(what));
    }

    const slot = await this.d.store.reserveInputSlot(session.id, mode === 'collect' ? 'COLLECTING' : 'WAITING_FOR_CLARIFICATION', limits.maxInputsPerSession + (mode === 'clarify' ? 10 : 0));
    if (!slot.ok) {
      if (file) await this.d.storage.delete(file).catch(() => undefined);
      return this.reply(user.chatId, slot.reason === 'limit' ? msg.inputLimit(limits.maxInputsPerSession) : msg.lateInput);
    }
    await this.d.store.addInput({
      sessionId: session.id,
      telegramUserId: user.id,
      seq: slot.seq,
      kind,
      telegramMessageId: m.message_id,
      telegramDate: new Date(m.date * 1000),
      text,
      caption: m.caption ?? null,
      file,
      transcript: null,
      extractedText: null,
      isClarification: mode === 'clarify',
    });

    if (mode === 'clarify') {
      const s = await this.d.store.transitionSession(session.id, ['WAITING_FOR_CLARIFICATION'], 'ANALYZING', {
        finalInputCount: slot.seq,
        analysisAttempt: session.analysisAttempt + 1,
        analysisLeaseUntil: null,
      });
      if (s) {
        await this.d.queue.enqueueAnalysis(s.id, `analysis-${s.id}-${s.analysisAttempt}`);
        await this.reply(user.chatId, msg.clarificationReceived);
      }
      return;
    }
    if (slot.seq === 1) await this.reply(user.chatId, msg.firstInputAck);
    else await this.d.telegram.setReaction(user.chatId, m.message_id, '👍').catch(() => undefined);
  }

  private async ingestFile(user: TelegramUserRec, session: SessionRec, m: TgMessage, limits: Limits): Promise<{ kind: InputKind; file: StoredFile } | null> {
    const maxBytes = Math.min(limits.maxAttachmentBytes, TELEGRAM_DOWNLOAD_LIMIT);
    const maxMb = Math.round((maxBytes / 1024 / 1024) * 10) / 10;
    const photo = m.photo?.length ? [...m.photo].sort((a, b) => b.width * b.height - a.width * a.height)[0] : undefined;
    const ref = photo ?? m.voice ?? m.audio ?? m.document!;
    const declaredKind: 'photo' | 'voice' | 'audio' | 'document' = photo ? 'photo' : m.voice ? 'voice' : m.audio ? 'audio' : 'document';
    if (ref.file_size && ref.file_size > maxBytes) {
      await this.reply(user.chatId, msg.tooLarge(maxMb));
      return null;
    }
    let data: Buffer;
    try {
      const f = await this.d.telegram.getFile(ref.file_id);
      if (f.fileSize && f.fileSize > maxBytes) {
        await this.reply(user.chatId, msg.tooLarge(maxMb));
        return null;
      }
      data = await this.d.telegram.downloadFile(f.filePath, maxBytes);
    } catch (e) {
      const tooLarge = /too large|exceeds/i.test(errorMessage(e));
      this.d.logger.warn({ err: errorMessage(e), userId: user.id }, 'attachment download failed');
      await this.reply(user.chatId, tooLarge ? msg.tooLarge(maxMb) : msg.downloadFailed);
      return null;
    }

    // Content-based validation (never trust declared MIME types or file names).
    const sniffed = sniffMedia(data);
    let kind: InputKind;
    if (declaredKind === 'photo') {
      if (sniffed.category !== 'image') return this.rejectFile(user, 'this image format');
      kind = 'photo';
    } else if (declaredKind === 'voice' || declaredKind === 'audio') {
      if (sniffed.category !== 'audio') return this.rejectFile(user, 'this audio format');
      kind = declaredKind;
    } else if (sniffed.category === 'image') kind = 'image_document';
    else if (sniffed.category === 'audio') kind = 'audio';
    else if (sniffed.category === 'pdf' || sniffed.category === 'text') kind = 'document';
    else return this.rejectFile(user, `the file "${(m.document?.file_name ?? 'file').slice(0, 60)}"`);

    const ext = sniffed.category === 'image' ? IMAGE_EXTENSIONS[sniffed.mime] : sniffed.category === 'pdf' ? 'pdf' : sniffed.category === 'text' ? 'txt' : sniffed.mime.split('/')[1];
    const storageKey = `inputs/${session.id}/${m.message_id}-${randomUUID().slice(0, 8)}.${ext}`;
    const asset = await this.d.storage.put(storageKey, data, sniffed.mime);
    return {
      kind,
      file: {
        storageKey,
        asset,
        mime: sniffed.mime,
        bytes: data.length,
        originalName: (m.document?.file_name ?? m.audio?.file_name ?? null)?.slice(0, 200) ?? null,
        telegramFileId: ref.file_id,
        durationSec: m.voice?.duration ?? m.audio?.duration ?? null,
        width: photo?.width ?? null,
        height: photo?.height ?? null,
      },
    };
  }

  private async rejectFile(user: TelegramUserRec, what: string): Promise<null> {
    await this.reply(user.chatId, msg.unsupported(what));
    return null;
  }
}
