import { registrationHash } from '../registration';
import { randomUUID } from 'node:crypto';
import { dailyLimit, DEFAULT_ONBOARDING, type BotConfig, ACTIVE_SESSION_STATUSES, IMAGE_EXTENSIONS, PROCESSING_SESSION_STATUSES, errorMessage, sniffMedia, SERVICE_IDS, SERVICES, DEFAULT_ROUTING, type ServiceCategory, type DesignLocale, type InputKind, type Limits } from '../../shared';
import type { Clock, InlineButton, JobQueue, Logger, ObjectStorage, RateLimiter, Store, TelegramApi } from '../ports';
import type { SessionRec, StoredFile, TelegramUserRec } from '../records';
import { designActions, designCopy, designLocale, designMenu, STAGE_LABELS, msg, onboardingCopy } from './messages';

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
  namespace?: string;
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

  private async reply(chatId: number, text: string, buttons?: InlineButton[][]): Promise<void> {
    try {
      await this.d.telegram.sendMessage(chatId, text, buttons ? { buttons } : undefined);
    } catch (e) {
      this.d.logger.warn({ chatId, err: errorMessage(e) }, 'telegram reply failed');
    }
  }

  /** Entry point. Throws only on infrastructure failures (so the webhook can answer 500 and Telegram retries). */
  async handleUpdate(update: TgUpdate): Promise<'processed' | 'duplicate' | 'ignored'> {
    const type = update.message ? 'message' : update.callback_query ? 'callback_query' : update.edited_message ? 'edited_message' : 'other';
    const updateKey = this.d.namespace ? this.d.namespace + ':' + update.update_id : update.update_id;
    const claim = await this.d.store.claimTelegramUpdate(updateKey, type, this.now());
    if (claim === 'duplicate') return 'duplicate';
    await this.d.store.noteTelegramActivity(this.now());
    try {
      let result: 'processed' | 'ignored' = 'ignored';
      if (update.message) result = await this.onMessage(update.message);
      else if (update.callback_query) result = await this.onCallback(update.callback_query);
      await this.d.store.completeTelegramUpdate(updateKey, true, null);
      return result;
    } catch (e) {
      this.d.logger.error({ updateId: update.update_id, err: errorMessage(e) }, 'telegram update failed');
      await this.d.store.completeTelegramUpdate(updateKey, false, errorMessage(e).slice(0, 500)).catch(() => undefined);
      const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
      if (chatId) await this.reply(chatId, msg.internalError);
      return 'processed';
    }
  }

  private locale(user: { languageCode?: string | null }, config: BotConfig, content = '') {
    return config.language && config.language !== 'automatic' ? config.language : designLocale(user.languageCode, content);
  }

  private contact(config: BotConfig, locale: DesignLocale): InlineButton[][] {
    const value = config.supportContact;
    return value ? [[{ text: onboardingCopy[locale].contact, callbackData: '', url: value.startsWith('@') ? `https://t.me/${value.slice(1)}` : value }]] : [];
  }

  private async identify(from: TgUser | undefined, chat: TgChat) {
    if (!from || from.is_bot || !Number.isSafeInteger(from.id) || from.id <= 0) return null;
    if (chat.type !== 'private' || chat.id !== from.id) {
      await this.reply(chat.id, msg.notPrivate);
      return null;
    }
    const profile = profileOf(from, chat.id);
    const existing = await this.d.store.findTelegramUser(from.id);
    if (existing?.status === 'blocked') {
      await this.reply(chat.id, msg.blocked);
      return null;
    }
    if (!(await this.d.rateLimiter.hit(`tg:${from.id}`, RATE_LIMIT.count, RATE_LIMIT.windowSec))) {
      if (await this.d.rateLimiter.hit(`tg-notice:${from.id}`, 1, RATE_LIMIT.windowSec)) await this.reply(chat.id, msg.rateLimited);
      return null;
    }
    return { profile, existing, config: (await this.d.store.getBotSettings()).config };
  }

  private async access(identity: NonNullable<Awaited<ReturnType<TelegramBot['identify']>>>): Promise<TelegramUserRec | null> {
    const { profile, config, existing } = identity;
    const locale = this.locale(profile, config);
    let user = existing || config.newUserPolicy !== 'invitation_only'
      ? await this.d.store.upsertTelegramUser(profile, config.newUserPolicy === 'auto_approve' ? 'active' : 'pending', this.now())
      : null;
    if (user?.status === 'pending' && config.newUserPolicy === 'auto_approve') user = await this.d.store.activatePendingTelegramUser(user.id);
    if (user?.status === 'blocked') return null;
    if (user?.status !== 'active') {
      const copy = onboardingCopy[locale];
      const approval = config.newUserPolicy === 'require_approval';
      const buttons = [[{ text: approval ? copy.request : copy.enter, callbackData: approval ? 'registration:approval' : 'registration:key' }]];
      await this.reply(profile.chatId, approval ? [copy.unregistered, copy.pending].join('\n\n') : copy.unregistered, [...buttons, ...this.contact(config, locale)]);
      return null;
    }
    return user;
  }

  private async onMessage(m: TgMessage): Promise<'processed' | 'ignored'> {
    const identity = await this.identify(m.from, m.chat);
    if (!identity) return 'ignored';
    const { profile, config, existing } = identity;
    const cmd = parseCommand(m.text);
    const locale = this.locale(profile, config, m.text);
    const copy = onboardingCopy[locale];
    const deepLink = cmd?.cmd === 'start' && cmd.args.startsWith('reg_');
    if (deepLink || cmd?.cmd === 'register' || (existing?.status === 'pending' && existing.awaitingAuthorizationKey && !cmd && m.text)) {
      const value = deepLink ? cmd!.args.slice(4) : cmd?.args ?? m.text?.trim() ?? '';
      if (!value && cmd?.cmd === 'register') {
        const pending = await this.d.store.upsertTelegramUser(profile, 'pending', this.now());
        await this.d.store.setAwaitingAuthorizationKey(pending.id, true);
        await this.reply(profile.chatId, copy.prompt);
        return 'processed';
      }
      const valid = deepLink ? /^[A-Za-z0-9_-]{32}$/.test(value) : /^[0-9a-f]{32}$/i.test(value);
      const redeemed = valid ? await this.d.store.redeemRegistration(registrationHash(deepLink ? value : value.toUpperCase()), deepLink ? 'token' : 'key', profile, this.now()) : null;
      if (redeemed) await this.reply(profile.chatId, [config.welcomeMessage ?? copy.welcome, copy.success].join('\n\n'), designMenu(locale, true));
      else await this.reply(profile.chatId, copy.invalid, this.contact(config, locale));
      return 'processed';
    }
    const user = await this.access(identity);
    if (!user) return 'ignored';
    if (cmd) {
      switch (cmd.cmd) {
        case 'new': await this.cmdNew(user); break;
        case 'done': await this.cmdDone(user); break;
        case 'concepts': await this.cmdServices(user, cmd.args); break;
        case 'variants': await this.cmdVariants(user, cmd.args); break;
        case 'cancel': await this.cmdCancel(user); break;
        case 'status': await this.cmdStatus(user); break;
        case 'account': await this.cmdAccount(user, config); break;
        case 'help': await this.reply(user.chatId, copy.help, this.contact(config, locale)); break;
        case 'history': await this.cmdHistory(user, Number.parseInt(cmd.args, 10) || 1); break;
        default: await this.reply(user.chatId, cmd.cmd === 'start' ? config.welcomeMessage ?? copy.welcome : copy.help, designMenu(locale));
      }
      return 'processed';
    }
    await this.onInput(user, m);
    return 'processed';
  }

  private async cmdAccount(user: TelegramUserRec, config: BotConfig) {
    const { limits } = await this.d.store.getBotSettings();
    const limit = dailyLimit(user.limitOverride, limits.dailyGenerationQuota);
    const today = await this.d.store.countUserJobs(user.id, { createdSince: startOfUtcDay(this.now()) });
    const copy = onboardingCopy[this.locale(user, config)];
    await this.reply(user.chatId, [copy.authorized, `${copy.today}: ${today} / ${limit || copy.unlimited}`, `${copy.remaining}: ${limit ? Math.max(0, limit - today) : copy.unlimited}`].join('\n'));
  }

  private async canStart(user: TelegramUserRec): Promise<boolean> {
    if ((await this.d.store.getTelegramUser(user.id))?.status !== 'active') {
      await this.reply(user.chatId, msg.blocked);
      return false;
    }
    return !await this.maintenance(user.chatId);
  }

  private async createSession(user: TelegramUserRec, options: Omit<Parameters<Store['createSession']>[0], 'telegramUserId' | 'chatId' | 'now' | 'telegramNamespace'>) {
    return this.d.store.withUserQuota(user.id, async () => {
      if (!await this.canStart(user)) return undefined;
      return this.d.store.createSession({ ...options, telegramUserId: user.id, chatId: user.chatId, now: this.now(), telegramNamespace: this.d.namespace });
    });
  }

  private async maintenance(chatId: number) {
    const { config } = await this.d.store.getBotSettings();
    if (config.acceptRequests !== false) return false;
    await this.reply(chatId, config.maintenanceMessage ?? DEFAULT_ONBOARDING.maintenanceMessage);
    return true;
  }

  // ------------------------------------------------------------------ limits

  private async checkGenerationLimits(user: TelegramUserRec, limits: Limits, upcomingJobs: number): Promise<string | null> {
    const since = startOfUtcDay(this.now());
    const quota = dailyLimit(user.limitOverride, limits.dailyGenerationQuota);
    if (quota > 0) {
      const today = await this.d.store.countUserJobs(user.id, { createdSince: since });
      if (today + upcomingJobs > quota) return msg.quotaReached(quota);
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

  async cmdNew(user: TelegramUserRec, requestedService?: ServiceCategory, parent?: { id: string; variation: boolean; locale?: DesignLocale }, requestedConceptId?: string): Promise<void> {
    if (await this.maintenance(user.chatId)) return;
    const existing = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
    if (existing) {
      if (requestedService && !existing.revisionOf) {
        await this.d.store.transitionSession(existing.id, ['COLLECTING'], 'COLLECTING', { requestedService, requestedConceptId: requestedConceptId ?? null });
        return this.reply(user.chatId, `${SERVICES[requestedService].label[designLocale(user.languageCode)]}\n${designCopy(existing.locale).intro}`, this.requestButtons(existing));
      }
      return this.reply(user.chatId, msg.sessionExists(existing.inputCount));
    }
    const { limits } = await this.d.store.getBotSettings();
    const active = await this.d.store.countSessions(user.id, ACTIVE_SESSION_STATUSES);
    if (active >= limits.maxActiveSessionsPerUser) return this.reply(user.chatId, msg.activeLimit);
    const limitMsg = await this.checkGenerationLimits(user, limits, 1);
    if (limitMsg) return this.reply(user.chatId, limitMsg);
    const { config } = await this.d.store.getBotSettings();
    const locale = config.language && config.language !== 'automatic' ? config.language : parent?.locale ?? this.locale(user, config);
    const session = await this.createSession(user, { requestedService, requestedConceptId, revisionOf: parent?.id, variation: parent?.variation, locale });
    if (session === undefined) return;
    if (!session) {
      const again = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
      return this.reply(user.chatId, msg.sessionExists(again?.inputCount ?? 0));
    }
    if (parent?.variation) return this.cmdDone(user, session.id);
    const copy = designCopy(locale);
    await this.reply(user.chatId, parent ? copy.revision : requestedService ? `${SERVICES[requestedService].label[locale]}\n${copy.intro}` : copy.intro, this.requestButtons(session));
  }

  async cmdDone(user: TelegramUserRec, expectedSessionId?: string): Promise<void> {
    if (await this.maintenance(user.chatId)) return;
    const session = await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
    if (expectedSessionId && session?.id !== expectedSessionId) return;
    if (!session) {
      const processing = await this.d.store.findSessionByStatus(user.id, PROCESSING_SESSION_STATUSES);
      return this.reply(user.chatId, processing ? msg.alreadyProcessing : msg.noSession);
    }
    if (session.inputCount === 0 && !session.variation) return this.reply(user.chatId, msg.emptySession);
    const [{ limits }, { routing }] = await Promise.all([this.d.store.getBotSettings(), this.d.store.getAiSettings()]);
    const limitMsg = await this.checkGenerationLimits(user, limits, 1);
    if (limitMsg) return this.reply(user.chatId, limitMsg);
    if (routing?.mode === 'manual' && !session.requestedService && !session.revisionOf) return this.cmdServices(user);

    // Atomic: only one /done can win; the input snapshot is frozen in the same write.
    const finalized = await this.d.store.withUserQuota(user.id, async () => (await this.canStart(user)) ? this.d.store.finalizeSession(session.id, this.now()) : undefined);
    if (finalized === undefined) return;
    if (!finalized) return this.reply(user.chatId, msg.alreadyProcessing);
    try {
      await this.d.queue.enqueueAnalysis(finalized.id, `analysis-${finalized.id}-1`);
    } catch (e) {
      // Session stays FINALIZING; the recovery loop re-enqueues it.
      this.d.logger.error({ sessionId: finalized.id, err: errorMessage(e) }, 'enqueue analysis failed');
      return this.reply(user.chatId, msg.queueDelayed);
    }
    await this.reply(user.chatId, designCopy(session.locale).submitted);
  }

  async cmdCancel(user: TelegramUserRec, expectedSessionId?: string): Promise<void> {
    const session = await this.d.store.findSessionByStatus(user.id, ['COLLECTING', 'WAITING_FOR_CLARIFICATION']);
    if (expectedSessionId && session?.id !== expectedSessionId) return;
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
    if (s.status === 'FAILED') lines.push('Please start a new request with /new.');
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

  private async cmdServices(user: TelegramUserRec, requestedCategory?: string) {
    const locale = designLocale(user.languageCode);
    const category = SERVICE_IDS.find((id) => id === requestedCategory);
    if (category) return this.cmdServiceConcepts(user, category);
    const buttons = SERVICE_IDS.map((id) => [{ text: SERVICES[id].label[locale], callbackData: `service:${id}` }]);
    await this.reply(user.chatId, designCopy(locale).browse, buttons);
  }

  private async cmdServiceConcepts(user: TelegramUserRec, category: ServiceCategory) {
    const locale = designLocale(user.languageCode);
    const active = (await this.d.store.listActiveConceptsWithVersions()).filter(({ concept }) => concept.metadata?.category === category);
    const buttons = [[{ text: designCopy(locale).generate, callbackData: `service:${category}` }], ...active.slice(0, 30).map(({ concept }) => [{ text: concept.name, callbackData: `concept:${concept.id}` }])];
    await this.reply(user.chatId, SERVICES[category].label[locale], buttons);
  }

  private async cmdVariants(user: TelegramUserRec, imageId: string) {
    if (imageId) return this.openDesign(user, imageId, 'similar');
    const { items } = await this.d.store.listSessionsForUser(user.id, ['COMPLETED', 'PARTIALLY_COMPLETED'], 0, 1);
    const images = items[0] ? await this.d.store.listImages({ sessionId: items[0].id }) : [];
    if (!images.length) return this.reply(user.chatId, msg.historyEmpty);
    const locale = designLocale(user.languageCode);
    await this.reply(user.chatId, designCopy(locale).similar, images.map((image, index) => [{ text: `${designCopy(locale).similar} ${index + 1}`, callbackData: `similar:${image.id}` }]));
  }

  private requestButtons(session: SessionRec) {
    const copy = designCopy(session.locale);
    return [[{ text: copy.generate, callbackData: `generate:${session.id}` }, { text: copy.cancel, callbackData: `cancel:${session.id}` }]];
  }

  private async openDesign(user: TelegramUserRec, id: string, action: 'edit' | 'similar' | 'download') {
    const image = /^[a-f0-9]{24}$/i.test(id) ? await this.d.store.getImage(id) : null;
    if (!image || image.isTest || image.telegramUserId !== user.id) return this.reply(user.chatId, msg.historyNotFound);
    if (action === 'download') {
      const data = await this.d.storage.get(image);
      const extension = image.mime === 'image/jpeg' ? 'jpg' : image.mime === 'image/webp' ? 'webp' : 'png';
      return void await this.d.telegram.sendDocument(user.chatId, data, `PIXEL-${image.width}x${image.height}.${extension}`, designCopy(designLocale(user.languageCode)).download);
    }
    const { routing = DEFAULT_ROUTING } = await this.d.store.getAiSettings();
    if (await this.d.store.countDesignRevisions(id) >= routing.revisionLimit) return this.reply(user.chatId, 'The revision limit for this design has been reached.');
    const original = image.sessionId ? await this.d.store.getSession(image.sessionId) : null;
    await this.cmdNew(user, undefined, { id, variation: action === 'similar', locale: original?.locale });
  }

  private async onCallback(q: TgCallbackQuery): Promise<'processed' | 'ignored'> {
    const chat = q.message?.chat ?? { id: q.from.id, type: 'private' };
    await this.d.telegram.answerCallback(q.id).catch(() => undefined);
    const identity = await this.identify(q.from, chat);
    if (!identity || !q.data) return 'ignored';
    const { config, profile, existing } = identity;
    if (q.data.startsWith('registration:') && existing?.status !== 'active') {
      const user = await this.d.store.upsertTelegramUser(profile, 'pending', this.now());
      const copy = onboardingCopy[this.locale(profile, config)];
      if (q.data === 'registration:key' && config.newUserPolicy !== 'auto_approve') {
        await this.d.store.setAwaitingAuthorizationKey(user.id, true);
        await this.reply(chat.id, copy.prompt);
      } else if (q.data === 'registration:approval' && config.newUserPolicy === 'require_approval') {
        await this.reply(chat.id, copy.pending);
      }
      return 'processed';
    }
    const user = await this.access(identity);
    if (!user) return 'ignored';
    const [kind, arg, extra] = q.data.split(':');
    if (extra !== undefined) return 'ignored';
    const id = arg && /^[a-f0-9]{24}$/i.test(arg) ? arg : null;
    if (kind === 'menu') {
      if (arg === 'new') await this.cmdNew(user);
      else if (arg === 'history') await this.cmdHistory(user, 1);
      else if (arg === 'services') await this.cmdServices(user);
      else if (arg === 'account') await this.cmdAccount(user, config);
      else if (arg === 'help') await this.reply(user.chatId, onboardingCopy[this.locale(user, config)].help, this.contact(config, this.locale(user, config)));
      else return 'ignored';
      return 'processed';
    }
    if (kind === 'concept' && id) {
      const concept = await this.d.store.getConcept(id);
      if (concept?.enabled && !concept.archived && concept.publishedVersionId && concept.metadata?.category) await this.cmdNew(user, concept.metadata.category, undefined, id);
      return 'processed';
    }
    if (kind === 'service' && SERVICE_IDS.some((service) => service === arg)) {
      await this.cmdNew(user, arg as ServiceCategory);
      return 'processed';
    }
    if ((kind === 'generate' || kind === 'cancel') && id) {
      if (kind === 'generate') await this.cmdDone(user, id);
      else await this.cmdCancel(user, id);
      return 'processed';
    }
    if ((kind === 'edit' || kind === 'similar' || kind === 'download') && id) {
      await this.openDesign(user, id, kind);
      return 'processed';
    }
    if (kind === 'histp') {
      await this.cmdHistory(user, Number(arg) || 1);
      return 'processed';
    }
    if (kind === 'hist' && id) {
      const session = await this.d.store.getSession(id);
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
          await this.d.telegram.sendDocument(user.chatId, buf, `${img.id}.${img.mime === 'image/jpeg' ? 'jpg' : img.mime === 'image/webp' ? 'webp' : 'png'}`, cap, { buttons: designActions(img.id, session.locale) });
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
    if (mode !== 'clarify' && await this.maintenance(user.chatId)) return;
    const { limits, config } = await this.d.store.getBotSettings();
    const locale = this.locale(user, config, m.text ?? m.caption ?? '');
    if (!session) {
      const processing = await this.d.store.findSessionByStatus(user.id, PROCESSING_SESSION_STATUSES);
      if (processing) return this.reply(user.chatId, msg.lateInput);
      const active = await this.d.store.countSessions(user.id, ACTIVE_SESSION_STATUSES);
      if (active >= limits.maxActiveSessionsPerUser) return this.reply(user.chatId, msg.activeLimit);
      const supported = !!(m.text || m.photo?.length || m.voice || m.audio || m.document);
      const concepts = supported ? await this.d.store.listActiveConceptsWithVersions() : [];
      if (!concepts.some(({ concept }) => concept.metadata?.category)) return this.reply(user.chatId, msg.noSessionForInput);
      const limit = await this.checkGenerationLimits(user, limits, 1);
      if (limit) return this.reply(user.chatId, limit);
      const created = await this.createSession(user, { locale });
      if (created === undefined) return;
      session = created ?? await this.d.store.findSessionByStatus(user.id, ['COLLECTING']);
      if (!session) return this.reply(user.chatId, msg.activeLimit);
    }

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
    if (slot.seq === 1) {
      await this.d.store.updateSession(session.id, { locale });
      await this.reply(user.chatId, designCopy(locale).received, this.requestButtons({ ...session, locale }));
    }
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
