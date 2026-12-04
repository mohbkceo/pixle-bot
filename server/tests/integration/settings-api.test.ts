import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createApp } from '../../src/api/app';
import { AdminUser, AIProviderConfig, BotSettings, hashPassword, IntegrationSetting, TelegramUser, UserRegistration } from '../../src/database';
import { createRuntime } from '../../src/infra';
import { CloudinaryStorage } from '../../src/infra/storage';

const mongo = process.env.PIXEL_SETTINGS_TEST_MONGO;
const redis = process.env.PIXEL_SETTINGS_TEST_REDIS;

test('settings API, MongoDB transactions, and shared runtime credentials', {
  skip: !mongo || !redis ? 'Set PIXEL_SETTINGS_TEST_MONGO and PIXEL_SETTINGS_TEST_REDIS to disposable local services' : false,
}, async (t) => {
  const database = 'pixel_settings_test_' + randomUUID().replace(/-/g, '');
  const uri = new URL(mongo!);
  assert.equal(uri.hostname, '127.0.0.1', 'Only a local MongoDB instance is supported');
  assert.equal(new URL(redis!).hostname, '127.0.0.1', 'Only a local Redis instance is supported');
  uri.pathname = '/' + database;
  Object.assign(process.env, {
    NODE_ENV: 'test', LOG_LEVEL: 'fatal', MONGODB_URI: uri.toString(), REDIS_URL: redis,
    PUBLIC_BASE_URL: 'https://pixel-settings.test', COOKIE_SECURE: 'false',
    CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
    TELEGRAM_BOT_TOKEN: '', TELEGRAM_WEBHOOK_SECRET: '', TELEGRAM_API_BASE: 'https://telegram-settings.test',
    CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
  });
  const nativeFetch = globalThis.fetch;
  const webhooks = new Map<string, string>();
  const validOpenAi = new Set(['primary-test-key', 'rotated-test-key', 'extra-test-key']);
  const validatedKeys: string[] = [];
  const telegramReplies: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'telegram-settings.test') {
      const [, credential, method] = url.pathname.split('/');
      const token = credential!.slice(3);
      if (!['1001:first-test-token', '1001:second-test-token', '1002:new-test-bot'].includes(token)) return Response.json({ ok: false, error_code: 401 });
      const id = Number(token.split(':')[0]);
      const payload = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      if (method === 'setWebhook') webhooks.set(token, payload.secret_token);
      if (method === 'deleteWebhook') webhooks.delete(token);
      if (method === 'sendMessage') telegramReplies.push(payload.text);
      const result = method === 'getMe' ? { id, username: 'PIXEL_' + id + '_bot', first_name: 'PIXEL' }
        : method === 'sendMessage' ? { message_id: telegramReplies.length } : true;
      return Response.json({ ok: true, result });
    }
    if (url.hostname === 'api.openai.com') {
      const key = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /i, '') ?? '';
      validatedKeys.push(key);
      if (!validOpenAi.has(key)) return Response.json({ error: { message: 'Invalid key' } }, { status: 401 });
      return Response.json({ data: ['gpt-4o-mini', 'gpt-image-1', 'gpt-4o-mini-transcribe', 'text-embedding-3-large', 'gpt-5-pro', 'o3-mini', 'gpt-4o-realtime-preview'].map((id) => ({ id })) });
    }
    if (url.hostname === '127.0.0.1') return nativeFetch(input, init);
    throw new Error('Unexpected external request to ' + url.hostname);
  });
  const checkedClouds: string[] = [];
  t.mock.method(CloudinaryStorage.prototype, 'ping', async function (this: CloudinaryStorage) {
    const credentials = (this as unknown as { credentials: { cloud_name: string; api_secret: string } }).credentials;
    checkedClouds.push(credentials.cloud_name);
    return credentials.api_secret.startsWith('valid-');
  });

  const runtime = await createRuntime('settings-tests');
  const server = createApp(runtime).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.equal(mongoose.connection.name, database);
    await mongoose.connection.dropDatabase();
    await runtime.close();
  });
  const address = server.address() as { port: number };
  const base = 'http://127.0.0.1:' + address.port + '/api/v1';
  let cookie = '';
  async function request(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'nb-admin', Cookie: cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await response.json() as { data: {
      newUserPolicy: string; me: { id: number; username: string }; revision: number;
      link: string; key: string; length: number; user: { displayName: string }; models: Record<string, string[]>;
    } };
    return { status: response.status, json, headers: response.headers };
  }
  const password = 'disposable-local-password';
  await AdminUser.create({ email: 'admin@example.test', name: 'Test admin', role: 'owner', passwordHash: await hashPassword(password) });
  await AdminUser.create({ email: 'viewer@example.test', name: 'Test viewer', role: 'viewer', passwordHash: await hashPassword(password) });

  await t.test('admin auth, migration compatibility, and webhook-backed registrations', async () => {
    assert.equal((await request('/settings/general')).status, 401);
    const viewer = await request('/auth/login', 'POST', { email: 'viewer@example.test', password });
    cookie = viewer.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await request('/settings/general', 'PATCH', { acceptRequests: false })).status, 403);
    const login = await request('/auth/login', 'POST', { email: 'admin@example.test', password });
    assert.equal(login.status, 200);
    cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    assert.equal((await request('/ready')).status, 200);
    assert.equal((await request('/settings/general')).json.data.newUserPolicy, 'invitation_only');
    assert.equal((await request('/settings/general', 'PATCH', { newUserPolicy: 'require_approval' })).status, 200);

    const telegramToken = '1001:first-test-token';
    assert.equal((await request('/settings/telegram/test', 'POST', { token: telegramToken })).json.data.me.username, 'PIXEL_1001_bot');
    const saved = await request('/settings/telegram', 'PATCH', { token: telegramToken });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(webhooks.has(telegramToken), true);
    assert.equal((await request('/settings/telegram')).json.data.revision, 1);
    assert.ok(!JSON.stringify(saved.json).includes(telegramToken));

    let update = 0;
    function message(id: number, text: string, callback = false) {
      const user = { id, first_name: 'Visitor', username: 'visitor' + id };
      const chat = { id, type: 'private' };
      return request('/telegram/webhook', 'POST', {
        update_id: ++update,
        ...(callback ? { callback_query: { id: String(update), from: user, data: text, message: { message_id: update, chat } } }
          : { message: { message_id: update, date: 1, chat, from: user, text } }),
      }, { 'x-telegram-bot-api-secret-token': webhooks.get(telegramToken)! });
    }

    async function invite(displayName: string, limitOverride: unknown = { mode: 'default' }) {
      const response = await request('/registrations', 'POST', { displayName, limitOverride });
      assert.equal(response.status, 201, JSON.stringify(response.json));
      assert.match(response.json.data.link, /^https:\/\/t\.me\/PIXEL_1001_bot\?start=reg_[A-Za-z0-9_-]{32}$/);
      assert.match(response.json.data.key, /^[A-F0-9]{32}$/);
      return response.json.data as { link: string; key: string };
    }
    const start = (link: string) => '/start ' + new URL(link).searchParams.get('start');
    const invitation = await invite('First user', { mode: 'custom', value: 10 });
    assert.equal((await request('/registrations')).json.data.length, 1);
    assert.equal(await TelegramUser.countDocuments(), 0);
    await Promise.all([message(501, start(invitation.link)), message(502, '/register ' + invitation.key)]);
    const winners = await TelegramUser.find({ telegramId: { $in: [501, 502] } }).lean();
    assert.equal(winners.length, 1);
    assert.equal(winners[0]!.status, 'active');
    assert.equal(winners[0]!.adminDisplayName, 'First user');
    assert.deepEqual(winners[0]!.limitOverride, { mode: 'custom', value: 10 });
    assert.equal(await UserRegistration.countDocuments({ status: 'redeemed' }), 1);

    const duplicateA = await invite('Duplicate A');
    const duplicateB = await invite('Duplicate B');
    await Promise.all([message(510, start(duplicateA.link)), message(510, '/register ' + duplicateB.key)]);
    assert.equal(await TelegramUser.countDocuments({ telegramId: 510 }), 1);
    assert.equal(await UserRegistration.countDocuments({ displayName: /^Duplicate /, status: 'redeemed' }), 1);

    const manual = await invite('Manual key', { mode: 'unlimited' });
    await message(503, 'registration:key', true);
    await message(503, manual.key.toLowerCase());
    assert.deepEqual((await TelegramUser.findOne({ telegramId: 503 }).lean())?.limitOverride, { mode: 'unlimited' });
    await message(504, '/register ' + manual.key);
    assert.equal(await TelegramUser.exists({ telegramId: 504 }), null);
    await message(504, '/register 00000000000000000000000000000000');
    assert.match(telegramReplies.at(-1)!, /invalid, expired or already used/);

    const replace = await invite('Replace key');
    const replaceId = String((await UserRegistration.findOne({ displayName: 'Replace key' }))!._id);
    assert.equal((await request('/registrations/' + replaceId + '/link', 'POST', {})).json.data.link, replace.link);
    const replacement = (await request('/registrations/' + replaceId + '/replace-key', 'POST', {})).json.data;
    await message(505, '/register ' + replace.key);
    await message(505, start(replace.link));
    assert.equal(await TelegramUser.exists({ telegramId: 505 }), null);
    await message(506, '/register ' + replacement.key);
    assert.equal((await TelegramUser.findOne({ telegramId: 506 }).lean())?.status, 'active');

    const expired = await invite('Expired');
    await UserRegistration.updateOne({ displayName: 'Expired' }, { $set: { expiresAt: new Date(0) } });
    await message(507, start(expired.link));
    const cancelled = await invite('Cancelled');
    const cancelledId = String((await UserRegistration.findOne({ displayName: 'Cancelled' }))!._id);
    assert.equal((await request('/registrations/' + cancelledId + '/cancel', 'POST', {})).status, 200);
    await message(508, '/register ' + cancelled.key);
    assert.equal(await TelegramUser.countDocuments({ telegramId: { $in: [507, 508] } }), 0);

    await message(509, '/start');
    const pendingId = String((await TelegramUser.findOne({ telegramId: 509 }))!._id);
    assert.equal((await request('/users/' + pendingId + '/status', 'POST', { status: 'active' })).status, 200);
    assert.equal((await request('/users/' + pendingId, 'PATCH', { displayName: 'Updated name', limitOverride: { mode: 'default' } })).status, 200);
    await message(509, '/start');
    assert.equal((await request('/users/' + pendingId)).json.data.user.displayName, 'Updated name');
    assert.equal((await request('/users/' + pendingId + '/status', 'POST', { status: 'blocked' })).status, 200);
    const blocked = await invite('Blocked attempt');
    await message(509, start(blocked.link));
    assert.equal((await TelegramUser.findById(pendingId))?.status, 'blocked');
    assert.equal((await UserRegistration.findOne({ displayName: 'Blocked attempt' }))?.status, 'pending');
    assert.equal((await request('/users/' + pendingId + '/status', 'POST', { status: 'active' })).status, 200);
    assert.equal((await request('/settings/general', 'PATCH', { newUserPolicy: 'invitation_only' })).status, 200);
    await message(509, '/account');
    const beforePublic = await TelegramUser.countDocuments();
    await message(511, '/start');
    assert.equal(await TelegramUser.countDocuments(), beforePublic);
    await request('/settings/general', 'PATCH', { newUserPolicy: 'auto_approve' });
    await message(511, '/start');
    assert.equal((await TelegramUser.findOne({ telegramId: 511 }))?.status, 'active');
    await request('/settings/general', 'PATCH', { newUserPolicy: 'invitation_only' });
    await message(509, '/account');
    assert.match(telegramReplies.at(-1)!, /Authorized/);

    assert.equal((await request('/settings/telegram', 'PATCH', { token: '1001:invalid-test-token' })).status, 400);
    const replacementToken = '1001:second-test-token';
    assert.equal((await request('/settings/telegram', 'PATCH', { token: replacementToken })).status, 200);
    assert.equal((await runtime.integrations.sessionTelegram()).constructor.name, 'TelegramHttpClient');
    assert.equal((await request('/settings/telegram', 'PATCH', { token: '1002:new-test-bot' })).status, 409);
    assert.equal((await request('/settings/general', 'PATCH', { acceptRequests: false })).status, 200);
    assert.equal((await request('/settings/telegram', 'PATCH', { token: '1002:new-test-bot', confirmBotId: 1002 })).status, 200);
    assert.equal((await request('/settings/telegram')).json.data.me.id, 1002);
    await assert.rejects(runtime.integrations.sessionTelegram(), /no longer active/);
    assert.ok(await runtime.integrations.sessionTelegram('1002'));
    const encrypted = await IntegrationSetting.findOne({ service: 'telegram' }).select('+encrypted');
    assert.match(encrypted!.encrypted, /^v1:/);
    assert.ok(!encrypted!.encrypted.includes('new-test-bot'));
  });

  await t.test('OpenAI role selection, encrypted replacement, and independent model keys', async () => {
    const roles = {
      image: { model: 'gpt-image-1', override: false },
      analysis: { model: 'gpt-4o-mini', override: false },
      transcription: { model: 'gpt-4o-mini-transcribe', override: false },
    };
    const tested = await request('/settings/openai/test', 'POST', { apiKey: 'primary-test-key' });
    assert.deepEqual(tested.json.data.models, { image: ['gpt-image-1'], analysis: ['gpt-4o-mini'], transcription: ['gpt-4o-mini-transcribe'] });
    const first = await request('/settings/openai', 'PATCH', { apiKey: 'primary-test-key', roles });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    let settings = await runtime.store.getAiSettings();
    const main = settings.roles.image!.providerId;
    assert.equal(settings.roles.analysis!.providerId, main);
    assert.equal(settings.roles.transcription!.providerId, main);
    const record = await AIProviderConfig.findById(main).select('+apiKeyEnc');
    assert.match(record!.apiKeyEnc!, /^v1:/);
    assert.ok(!JSON.stringify((await request('/settings/openai')).json).includes('primary-test-key'));
    assert.equal((await request('/settings/openai', 'PATCH', { apiKey: 'invalid-test-key', roles })).status, 400);
    assert.equal(await runtime.store.getProviderSecret(main), 'primary-test-key');
    assert.equal((await request('/settings/openai', 'PATCH', {
      apiKey: 'rotated-test-key', roles: { ...roles, analysis: { ...roles.analysis, override: true, apiKey: 'extra-test-key' } },
    })).status, 200);
    settings = await runtime.store.getAiSettings();
    assert.notEqual(settings.roles.analysis!.providerId, main);
    for (const task of ['image', 'analysis', 'transcription'] as const) {
      await (await runtime.ai.forTask(task)).provider.testConnection();
      assert.equal(validatedKeys.at(-1), task === 'analysis' ? 'extra-test-key' : 'rotated-test-key');
    }
    const retained = await request('/settings/openai', 'PATCH', { apiKey: '', roles: { ...roles, analysis: { ...roles.analysis, override: true, apiKey: '' } } });
    assert.equal(retained.status, 200, JSON.stringify(retained.json));
    assert.equal((await request('/settings/openai', 'PATCH', { apiKey: '', roles })).status, 200);
    assert.equal((await runtime.store.getAiSettings()).roles.analysis!.providerId, main);
    assert.equal(await runtime.store.getProviderSecret(main), 'rotated-test-key');
  });

  await t.test('Cloudinary credential revisions activate in both runtimes and preserve the original cloud', async () => {
    const input = { cloudName: 'original', apiKey: 'cloud-key', apiSecret: 'valid-cloud-secret' };
    assert.equal((await request('/settings/cloudinary/test', 'POST', input)).status, 200);
    assert.equal((await request('/settings/cloudinary', 'PATCH', input)).json.data.revision, 1);
    const secondRuntime = await createRuntime('settings-worker-tests');
    try {
      assert.ok(await secondRuntime.storage.ping());
      assert.equal((await request('/settings/cloudinary', 'PATCH', { apiSecret: 'rejected-secret' })).status, 400);
      assert.equal((await request('/settings/cloudinary', 'PATCH', { ...input, cloudName: 'another' })).status, 409);
      assert.equal((await request('/settings/cloudinary', 'PATCH', { apiKey: '', apiSecret: 'valid-replacement' })).json.data.revision, 2);
      assert.equal((await secondRuntime.integrations.read('cloudinary')).value?.apiSecret, 'valid-replacement');
      assert.ok(await secondRuntime.storage.ping());
      assert.equal(checkedClouds.at(-1), 'original');
      const response = await request('/settings/cloudinary');
      assert.ok(!JSON.stringify(response.json).includes('cloud-key'));
      assert.ok(!JSON.stringify(response.json).includes('valid-replacement'));
    } finally {
      await secondRuntime.queue.close();
      await secondRuntime.redis.quit();
    }
    assert.equal((await BotSettings.findOne({ key: 'global' }))?.limits.dailyGenerationQuota, 30);
  });

  await t.test('migration dry-run and repeat apply leave configured values intact', async () => {
    const migrate = (...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../../src/api/scripts/migrate-settings.ts', import.meta.url)), ...args], { env: process.env });
    await BotSettings.updateOne({ key: 'global' }, { $set: { 'limits.dailyGenerationQuota': 73 }, $unset: { 'config.language': 1 } });
    const dryRun = JSON.parse((await migrate()).stdout);
    assert.equal(dryRun.mode, 'dry-run');
    assert.equal(dryRun.dailyGenerationQuota, 73);
    assert.ok(dryRun.missing.includes('config.language'));
    assert.equal((await BotSettings.findOne({ key: 'global' }))?.config.language, undefined);
    await migrate('--apply');
    assert.deepEqual(JSON.parse((await migrate('--apply')).stdout).missing, []);
    const migrated = await BotSettings.findOne({ key: 'global' });
    assert.equal(migrated?.config.language, 'automatic');
    assert.equal(migrated?.config.newUserPolicy, 'invitation_only');
    assert.equal(migrated?.limits.dailyGenerationQuota, 73);
  });
});
