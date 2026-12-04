import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { parseCommand } from '../../src/core';
import { TestHarness } from '../support';

const U = 222;
const last = (h: TestHarness) => h.telegram.messages(U).at(-1) ?? '';
const userOf = (h: TestHarness) => [...h.store.users.values()].find((u) => u.telegramId === U)!;

test('command parsing: five commands, standalone "done" only', () => {
  assert.deepEqual(parseCommand('/new'), { cmd: 'new', args: '' });
  assert.deepEqual(parseCommand('/history@MyBot 2'), { cmd: 'history', args: '2' });
  assert.deepEqual(parseCommand('DONE'), { cmd: 'done', args: '' });
  assert.deepEqual(parseCommand('  done '), { cmd: 'done', args: '' });
  assert.equal(parseCommand("I'm done with the text"), null);
  assert.equal(parseCommand('hello'), null);
});

test('inputs before /new are not stored; /new twice does not overwrite', async () => {
  const h = new TestHarness();
  await h.text(U, 'a cat');
  assert.match(last(h), /Send \/new first/);
  assert.equal(h.store.inputs.size, 0);
  await h.text(U, '/new');
  await h.text(U, 'first');
  await h.text(U, '/new');
  assert.match(last(h), /already have an open request with 1 input/);
  assert.equal(h.store.sessions.size, 1);
});

test('"done" inside a longer message is collected as input, not a command', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.text(U, '/new');
  await h.text(U, 'I am done describing, make it blue');
  const s = (await h.store.findLatestSession(userOf(h).id))!;
  assert.equal(s.status, 'COLLECTING');
  assert.equal(s.inputCount, 1);
});

test('unsupported, oversized and spoofed files are rejected while the session continues', async () => {
  const h = new TestHarness();
  await h.store.saveBotSettings({ limits: { ...(await h.store.getBotSettings()).limits, maxAttachmentBytes: 200 * 1024 } });
  await h.text(U, '/new');
  await h.document(U, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), 'setup.png'); // .exe named .png
  assert.match(last(h), /not supported/);
  await h.document(U, Buffer.alloc(300 * 1024, 0x41), 'big.txt');
  assert.match(last(h), /too large/);
  await h.photo(U, Buffer.from('not really an image at all'));
  assert.match(last(h), /not supported/);
  await h.text(U, 'still here');
  const s = (await h.store.findLatestSession(userOf(h).id))!;
  assert.equal(s.status, 'COLLECTING');
  assert.equal(s.inputCount, 1);
  assert.equal(h.storage.objects.size, 0);
});

test('supported documents: PDF and text are classified by content', async () => {
  const h = new TestHarness();
  await h.text(U, '/new');
  await h.document(U, Buffer.from('%PDF-1.7 fake'), 'brief.pdf');
  await h.document(U, Buffer.from('Brief: logo top-left, 1080x1350'), 'brief.txt');
  await h.document(U, await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).png().toBuffer(), 'ref.bin');
  const kinds = [...h.store.inputs.values()].map((i) => i.kind).sort();
  assert.deepEqual(kinds, ['document', 'document', 'image_document']);
});

test('input limit per session is enforced on the backend', async () => {
  const h = new TestHarness();
  await h.store.saveBotSettings({ limits: { ...(await h.store.getBotSettings()).limits, maxInputsPerSession: 2 } });
  await h.text(U, '/new');
  await h.text(U, 'one');
  await h.text(U, 'two');
  await h.text(U, 'three');
  assert.match(last(h), /limit of 2 inputs/);
  assert.equal(h.store.inputs.size, 2);
});

test('/cancel while collecting; cannot cancel while processing; /done on empty session', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.text(U, '/new');
  await h.text(U, '/done');
  assert.match(last(h), /still empty/);
  await h.text(U, 'x');
  await h.text(U, '/cancel');
  assert.match(last(h), /cancelled\. 1 input/);
  await h.text(U, '/new');
  await h.text(U, 'y');
  await h.text(U, '/done');
  await h.text(U, '/cancel');
  assert.match(last(h), /cannot be cancelled/);
  await h.text(U, 'late input');
  assert.match(last(h), /already submitted/);
});

test('user access: blocked users and approval policy', async () => {
  const h = new TestHarness();
  await h.store.saveBotSettings({ config: { ...(await h.store.getBotSettings()).config, newUserPolicy: 'require_approval' } });
  await h.text(U, '/new');
  assert.match(last(h), /waiting for approval/);
  assert.equal(h.store.sessions.size, 0);
  await h.store.setTelegramUserStatus(userOf(h).id, 'active');
  await h.text(U, '/new');
  assert.match(last(h), /Describe what you want/);
  await h.store.setTelegramUserStatus(userOf(h).id, 'blocked');
  await h.text(U, 'hello');
  assert.match(last(h), /blocked/);
});

test('daily quota and active-session limits', async () => {
  const h = new TestHarness();
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.addConcept('B', 'b');
  await h.store.saveBotSettings({ limits: { ...(await h.store.getBotSettings()).limits, dailyGenerationQuota: 3 } });
  await h.text(U, '/new');
  await h.text(U, 'x');
  await h.text(U, '/new');
  assert.match(last(h), /already have an open request/);
  await h.text(U, '/done');
  await h.text(U, '/new');
  assert.match(last(h), /being processed/);
  await h.drain();
  await h.text(U, '/new');
  await h.text(U, 'y');
  await h.text(U, '/done'); // 2 used + 2 more > 3, once routing completes
  await h.drain();
  assert.match(last(h), /limit of 3 images/);
  const s = (await h.store.findLatestSession(userOf(h).id))!;
  assert.equal(s.status, 'FAILED', 'session reports the quota failure after routing');
  assert.equal((await h.store.listJobs({ sessionId: s.id })).length, 0);
});

test('/status reports real job counts and /history re-sends stored images without regenerating', async () => {
  let calls = 0;
  const h = new TestHarness({ hooks: { onImage: () => calls++ } });
  await h.useMockProvider();
  await h.addConcept('A', 'a');
  await h.addConcept('B', 'b');
  await h.text(U, '/new');
  await h.text(U, 'x');
  await h.text(U, '/done');
  await h.drain();
  await h.text(U, '/status');
  assert.match(last(h), /Concepts: 2 · Completed: 2 · Failed: 0 · Pending: 0/);
  await h.text(U, '/history');
  const hist = h.telegram.sent.filter((s) => s.kind === 'message').at(-1)!;
  assert.match(hist.text, /page 1\/1/);
  const cb = hist.buttons![0]![0]!.callbackData;
  const before = h.telegram.images(U).length;
  await h.rawUpdate({ update_id: 777, callback_query: { id: 'q', from: { id: U }, data: cb, message: { message_id: 1, chat: { id: U, type: 'private' } } } });
  assert.equal(h.telegram.images(U).length, before + 2);
  assert.equal(calls, 2, 'no regeneration');

  // Another user cannot fetch this session's images.
  await h.rawUpdate({ update_id: 778, callback_query: { id: 'q2', from: { id: 333 }, data: cb, message: { message_id: 2, chat: { id: 333, type: 'private' } } } });
  assert.match(h.telegram.messages(333).at(-1)!, /could not be found/);
});

test('group chats are refused', async () => {
  const h = new TestHarness();
  await h.rawUpdate({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: -5, type: 'group' }, from: { id: U }, text: '/new' } });
  assert.match(h.telegram.messages(-5)[0]!, /private chat/);
  assert.equal(h.store.sessions.size, 0);
});
