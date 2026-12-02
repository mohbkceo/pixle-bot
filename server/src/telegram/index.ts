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
  if (!rt.telegram || !rt.bot) throw new Error('TELEGRAM_BOT_TOKEN is required');
  const me = await rt.telegram.getMe();
  await rt.telegram.deleteWebhook();
  await rt.telegram.setMyCommands(BOT_COMMANDS);
  rt.log.info({ bot: me.username }, 'polling for updates (development mode)');

  let offset = 0;
  let running = true;
  process.on('SIGINT', () => (running = false));
  process.on('SIGTERM', () => (running = false));
  while (running) {
    try {
      const updates = await rt.telegram.getUpdates(offset, 25);
      for (const u of updates) {
        try {
          await rt.bot.handleUpdate(u);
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
