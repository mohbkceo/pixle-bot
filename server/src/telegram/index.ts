import { BOT_COMMANDS } from '../core';
import { createRuntime } from '../infra';

/**
 * LOCAL DEVELOPMENT ONLY: receives Telegram updates by long polling instead of the webhook.
 * It removes any registered webhook first (Telegram does not allow both). In production, use the
 * webhook endpoint served by the API (POST /api/v1/telegram/webhook) and do not run this process.
 */
async function main() {
  const rt = await createRuntime('telegram-polling');
  if (rt.config.NODE_ENV === 'production') throw new Error('Polling mode is for local development. Use the webhook in production.');
  let offset = 0;
  let namespace: string | undefined;
  let revision: number | undefined;
  let running = true;
  process.on('SIGINT', () => (running = false));
  process.on('SIGTERM', () => (running = false));
  while (running) {
    try {
      const telegram = await rt.integrations.telegram();
      if (!telegram) {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        continue;
      }
      if (telegram.revision !== revision) {
        if (telegram.namespace !== namespace) offset = 0;
        const me = await telegram.client.getMe();
        await telegram.client.deleteWebhook();
        await telegram.client.setMyCommands(BOT_COMMANDS);
        rt.log.info({ bot: me.username }, 'polling for updates (development mode)');
        namespace = telegram.namespace;
        revision = telegram.revision;
      }
      const bot = rt.bot(telegram.client, telegram.namespace);
      const updates = await telegram.client.getUpdates(offset, 25);
      for (const u of updates) {
        try {
          await bot.handleUpdate(u);
          offset = u.update_id + 1;
        } catch (e) {
          // Infrastructure failure: keep the offset so the update is fetched again.
          rt.log.error({ updateId: u.update_id, err: (e as Error).message }, 'update failed; will retry');
          await new Promise((r) => setTimeout(r, 3000));
          break;
        }
      }
    } catch (e) {
      rt.log.warn({ err: (e as Error).message }, 'getUpdates failed; retrying');
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  await rt.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
