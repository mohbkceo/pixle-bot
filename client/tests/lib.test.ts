import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines } from '../src/lib/diff';
import { bytes, duration, money, pct, shortId } from '../src/lib/format';

test('prompt diff marks added, removed and unchanged lines', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nc\nd'), [
    { kind: 'same', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'same', text: 'c' },
    { kind: 'add', text: 'd' },
  ]);
  assert.deepEqual(diffLines('same', 'same'), [{ kind: 'same', text: 'same' }]);
});

test('formatters handle missing values and units', () => {
  assert.equal(money(null), '—');
  assert.equal(money(0.0123), '$0.0123');
  assert.equal(money(12.5), '$12.50');
  assert.equal(pct(0.256), '25.6%');
  assert.equal(duration(450), '450 ms');
  assert.equal(duration(12_300), '12.3 s');
  assert.equal(duration(125_000), '2 min 5 s');
  assert.equal(bytes(0), '—');
  assert.equal(bytes(2048), '2 KB');
  assert.equal(bytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(shortId('0123456789abcdef'), 'abcdef');
});
