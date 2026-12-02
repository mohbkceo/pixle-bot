import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { TelegramApiError } from '../../src/core';
// Imported by path: these modules have no third-party runtime dependencies.
import { SecretBox, hashPassword, verifyPassword, sha256 } from '../../src/database/crypto';
import { TelegramHttpClient } from '../../src/infra/telegram-client';

test('credentials are encrypted with AES-256-GCM and tamper-evident', () => {
  const box = new SecretBox(randomBytes(32).toString('base64'));
  const enc = box.encrypt('sk-live-secret-123');
  assert.ok(!enc.includes('sk-live'));
  assert.equal(box.decrypt(enc), 'sk-live-secret-123');
  const parts = enc.split(':');
  parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => box.decrypt(parts.join(':')));
  assert.throws(() => new SecretBox(Buffer.alloc(8).toString('base64')));
});

test('admin passwords use salted scrypt', async () => {
  const h1 = await hashPassword('correct horse battery');
  const h2 = await hashPassword('correct horse battery');
  assert.notEqual(h1, h2);
  assert.ok(h1.startsWith('scrypt$'));
  assert.equal(await verifyPassword('correct horse battery', h1), true);
  assert.equal(await verifyPassword('wrong', h1), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
  assert.equal(sha256('a').length, 64);
});

function fakeTelegram(handler: (path: string, body: Buffer, contentType: string) => { status: number; json?: unknown; raw?: Buffer }) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const r = handler(req.url ?? '', Buffer.concat(chunks), req.headers['content-type'] ?? '');
      res.writeHead(r.status, { 'content-type': r.raw ? 'application/octet-stream' : 'application/json' });
      res.end(r.raw ?? JSON.stringify(r.json));
    });
  });
  return new Promise<{ base: string; close: () => void }>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })),
  );
}

test('Telegram client: methods, multipart uploads, errors and download size cap', async () => {
  const calls: Array<{ path: string; body: string; ct: string }> = [];
  const srv = await fakeTelegram((path, body, ct) => {
    calls.push({ path, body: body.toString('latin1'), ct });
    if (path.endsWith('/sendMessage')) return { status: 200, json: { ok: true, result: { message_id: 42 } } };
    if (path.endsWith('/sendPhoto')) return { status: 200, json: { ok: true, result: { message_id: 43 } } };
    if (path.endsWith('/getFile')) return { status: 200, json: { ok: true, result: { file_path: 'photos/a.jpg', file_size: 10 } } };
    if (path.includes('/file/bot')) return { status: 200, raw: Buffer.alloc(5000, 7) };
    if (path.endsWith('/sendDocument')) return { status: 429, json: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } } };
    return { status: 403, json: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } };
  });
  try {
    const tg = new TelegramHttpClient('123:ABC', srv.base);
    assert.deepEqual(await tg.sendMessage(1, 'hi', { buttons: [[{ text: 'Go', callbackData: 'hist:1' }]] }), { messageId: 42 });
    assert.ok(calls[0]!.path === '/bot123:ABC/sendMessage');
    assert.ok(calls[0]!.body.includes('"inline_keyboard"'));
    assert.deepEqual(await tg.sendPhoto(1, Buffer.from('png'), 'x.png', 'cap'), { messageId: 43 });
    assert.ok(calls[1]!.ct.startsWith('multipart/form-data'));
    assert.ok(calls[1]!.body.includes('name="photo"; filename="x.png"'));

    await assert.rejects(tg.sendDocument(1, Buffer.from('x'), 'x.png', 'c'), (e: unknown) => e instanceof TelegramApiError && e.retryable && e.retryAfterSec === 7);
    await assert.rejects(tg.setReaction(1, 2, '👍'), (e: unknown) => e instanceof TelegramApiError && !e.retryable && e.status === 403);

    const f = await tg.getFile('abc');
    assert.equal(f.filePath, 'photos/a.jpg');
    assert.equal((await tg.downloadFile(f.filePath, 10_000)).length, 5000);
    await assert.rejects(tg.downloadFile(f.filePath, 1000), /too large/i);
  } finally {
    srv.close();
  }
});
