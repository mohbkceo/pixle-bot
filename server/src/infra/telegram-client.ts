import { TelegramApiError, type InlineButton, type TelegramApi, type TelegramSendResult } from '../core';
import type { TgUpdate } from '../core';

interface TgResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export interface WebhookInfo {
  url: string;
  has_custom_certificate: boolean;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  max_connections?: number;
  allowed_updates?: string[];
}

/** Telegram Bot API client using Node's fetch. The token never appears in logs (see logger redaction). */
export class TelegramHttpClient implements TelegramApi {
  private readonly base: string;
  private readonly fileBase: string;

  constructor(private readonly token: string, apiBase = 'https://api.telegram.org') {
    this.base = `${apiBase.replace(/\/+$/, '')}/bot${token}`;
    this.fileBase = `${apiBase.replace(/\/+$/, '')}/file/bot${token}`;
  }

  private async call<T>(method: string, body?: Record<string, unknown> | FormData, timeoutMs = 30000): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}/${method}`, {
        method: 'POST',
        ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new TelegramApiError(0, `network error calling ${method}: ${(e as Error).name}`);
    }
    let data: TgResponse<T>;
    try {
      data = (await res.json()) as TgResponse<T>;
    } catch {
      throw new TelegramApiError(res.status, `invalid response from ${method}`);
    }
    if (!data.ok) throw new TelegramApiError(data.error_code ?? res.status, data.description?.replaceAll(this.token, '[redacted]') ?? 'unknown error', data.parameters?.retry_after ?? null);
    return data.result as T;
  }

  private markup(buttons?: InlineButton[][]) {
    return buttons ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, ...(b.url ? { url: b.url } : { callback_data: b.callbackData.slice(0, 64) }) }))) } : undefined;
  }

  async sendMessage(chatId: number, text: string, opts?: { buttons?: InlineButton[][] }): Promise<TelegramSendResult> {
    const r = await this.call<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      text: text.slice(0, 4096),
      link_preview_options: { is_disabled: true },
      ...(opts?.buttons ? { reply_markup: this.markup(opts.buttons) } : {}),
    });
    return { messageId: r.message_id };
  }

  private async sendFile(method: 'sendPhoto' | 'sendDocument', field: 'photo' | 'document', chatId: number, data: Buffer, filename: string, caption: string, options?: { buttons?: InlineButton[][] }): Promise<TelegramSendResult> {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('caption', caption.slice(0, 1024));
    if (options?.buttons) form.append('reply_markup', JSON.stringify(this.markup(options.buttons)));
    form.append(field, new Blob([new Uint8Array(data)], { type: 'image/png' }), filename);
    const r = await this.call<{ message_id: number }>(method, form, 120000);
    return { messageId: r.message_id };
  }

  sendPhoto(chatId: number, photo: Buffer, filename: string, caption: string, opts?: { buttons?: InlineButton[][] }) {
    return this.sendFile('sendPhoto', 'photo', chatId, photo, filename, caption, opts);
  }

  sendDocument(chatId: number, doc: Buffer, filename: string, caption: string, opts?: { buttons?: InlineButton[][] }) {
    return this.sendFile('sendDocument', 'document', chatId, doc, filename, caption, opts);
  }

  async setReaction(chatId: number, messageId: number, emoji: string): Promise<void> {
    await this.call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji }] });
  }

  async answerCallback(callbackQueryId: string, text?: string): Promise<void> {
    await this.call('answerCallbackQuery', { callback_query_id: callbackQueryId, ...(text ? { text } : {}) });
  }

  async getFile(fileId: string): Promise<{ filePath: string; fileSize: number | null }> {
    const r = await this.call<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
    if (!r.file_path) throw new TelegramApiError(400, 'file is not downloadable (too large for the Bot API)');
    return { filePath: r.file_path, fileSize: r.file_size ?? null };
  }

  /** Streams the file and aborts as soon as it exceeds `maxBytes`. */
  async downloadFile(filePath: string, maxBytes: number): Promise<Buffer> {
    const res = await fetch(`${this.fileBase}/${filePath}`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok || !res.body) throw new TelegramApiError(res.status, 'file download failed');
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > maxBytes) throw new Error('File too large');
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('File too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }

  // --- administration helpers
  getMe() {
    return this.call<{ id: number; username: string; first_name: string; can_join_groups: boolean }>('getMe');
  }
  getWebhookInfo() {
    return this.call<WebhookInfo>('getWebhookInfo');
  }
  setWebhook(url: string, secretToken: string) {
    return this.call<boolean>('setWebhook', { url, secret_token: secretToken, allowed_updates: ['message', 'callback_query'], max_connections: 40, drop_pending_updates: false });
  }
  deleteWebhook() {
    return this.call<boolean>('deleteWebhook', { drop_pending_updates: false });
  }
  setMyCommands(commands: ReadonlyArray<{ command: string; description: string }>) {
    return this.call<boolean>('setMyCommands', { commands });
  }
  getUpdates(offset: number, timeoutSec: number) {
    return this.call<TgUpdate[]>('getUpdates', { offset, timeout: timeoutSec, allowed_updates: ['message', 'callback_query'] }, (timeoutSec + 15) * 1000);
  }
}
