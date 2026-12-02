import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDimensionMentions, reduceRatio, resolveFromTexts, effectiveDpi, toMillimetres } from '../../src/shared';

const opts = { defaultAspectRatio: '1:1', missingPolicy: 'default' as const };
const resolve = (...texts: string[]) => resolveFromTexts(texts.map((text, i) => ({ inputId: `in${i}`, text })), opts);

test('reduces ratios mathematically', () => {
  assert.equal(reduceRatio(50, 70).label, '5:7');
  assert.equal(reduceRatio(1080, 1350).label, '4:5');
  assert.equal(reduceRatio(1080, 1920).label, '9:16');
  assert.equal(reduceRatio(210, 297).label, '70:99');
  assert.equal(reduceRatio(8.5, 11).label, '17:22');
  assert.equal(reduceRatio(1.91, 1).label, '191:100');
});

test('physical unit conversion', () => {
  assert.equal(toMillimetres(50, 'cm'), 500);
  assert.equal(toMillimetres(2, 'in'), 50.8);
  assert.equal(toMillimetres(210, 'mm'), 210);
  assert.equal(toMillimetres(100, 'px'), null);
});

test('parses explicit physical sizes, preserving original measurements', () => {
  const r = resolve('Poster please, 50cm x 70cm');
  assert.equal(r.status, 'resolved');
  if (r.status !== 'resolved') return;
  assert.equal(r.dimensions.aspectRatio, '5:7');
  assert.equal(r.dimensions.orientation, 'portrait');
  assert.equal(r.dimensions.originalUnit, 'cm');
  assert.equal(r.dimensions.originalWidth, 50);
  assert.deepEqual(r.dimensions.physical, { widthMm: 500, heightMm: 700 });
  assert.equal(r.dimensions.pixels, null);
});

test('parses compact forms: 50x70cm, 1080x1350px, 1080×1920, 210mm x 297mm', () => {
  const cases: Array<[string, string, string]> = [
    ['50x70cm', '5:7', 'cm'],
    ['1080x1350px', '4:5', 'px'],
    ['size 1080×1920', '9:16', 'px'],
    ['210mm x 297mm', '70:99', 'mm'],
    ['8.5 by 11 inches', '17:22', 'in'],
  ];
  for (const [text, ratio, unit] of cases) {
    const r = resolve(text);
    assert.equal(r.status, 'resolved', text);
    if (r.status !== 'resolved') continue;
    assert.equal(r.dimensions.aspectRatio, ratio, text);
    assert.equal(r.dimensions.originalUnit, unit, text);
  }
});

test('unitless large numbers are pixels; unitless small numbers keep ratio only with a warning', () => {
  const a = resolve('1080x1350');
  assert.equal(a.status === 'resolved' && a.dimensions.originalUnit, 'px');
  const b = resolve('make it 50x70');
  assert.equal(b.status, 'resolved');
  if (b.status !== 'resolved') return;
  assert.equal(b.dimensions.aspectRatio, '5:7');
  assert.equal(b.dimensions.originalUnit, 'unknown');
  assert.ok(b.warnings.some((w) => w.includes('no unit')));
});

test('recognizes ratios and named formats', () => {
  const cases: Array<[string, string]> = [
    ['aspect ratio 9:16', '9:16'],
    ['16:9 please', '16:9'],
    ['4:5', '4:5'],
    ['an Instagram Story about coffee', '9:16'],
    ['Square Instagram post', '1:1'],
    ['print it A4 portrait', '70:99'],
    ['A4 landscape', '99:70'],
    ['ig portrait', '4:5'],
    ['youtube thumbnail', '16:9'],
  ];
  for (const [text, ratio] of cases) {
    const r = resolve(text);
    assert.equal(r.status, 'resolved', text);
    if (r.status === 'resolved') assert.equal(r.dimensions.aspectRatio, ratio, text);
  }
});

test('does not mistake times or subjects for formats', () => {
  assert.equal(parseDimensionMentions('meet at 10:30 tomorrow', { inputId: null, order: 0 }).length, 0);
  assert.equal(parseDimensionMentions('a portrait of my grandmother', { inputId: null, order: 0 }).length, 0);
  assert.equal(parseDimensionMentions('the event starts at 16:10', { inputId: null, order: 0 }).length, 0);
});

test('agreeing mentions merge, the most specific wins', () => {
  const r = resolve('format 4:5', 'exactly 1080x1350 px');
  assert.equal(r.status, 'resolved');
  if (r.status !== 'resolved') return;
  assert.equal(r.dimensions.aspectRatio, '4:5');
  assert.deepEqual(r.dimensions.pixels, { width: 1080, height: 1350 });
  assert.equal(r.dimensions.source.kind, 'explicit');
});

test('later equally/more specific instruction is treated as a correction', () => {
  const r = resolve('make it 9:16', 'actually 50x70cm');
  assert.equal(r.status, 'resolved');
  if (r.status !== 'resolved') return;
  assert.equal(r.dimensions.aspectRatio, '5:7');
  assert.ok(r.warnings.some((w) => w.includes('replaced')));
});

test('later LESS specific conflicting instruction is materially ambiguous -> clarification', () => {
  const r = resolve('50x70cm poster', 'Instagram story');
  assert.equal(r.status, 'needs_clarification');
  if (r.status === 'needs_clarification') assert.equal(r.candidates.length, 2);
});

test('conflicting mentions inside the same message -> clarification', () => {
  const r = resolve('one in 1:1 and also 16:9');
  assert.equal(r.status, 'needs_clarification');
});

test('later orientation instruction flips a named format', () => {
  const r = resolve('A4 poster', 'in landscape');
  assert.equal(r.status, 'resolved');
  if (r.status === 'resolved') {
    assert.equal(r.dimensions.orientation, 'landscape');
    assert.deepEqual(r.dimensions.physical, { widthMm: 297, heightMm: 210 });
  }
});

test('orientation only -> standard 2:3 / 3:2', () => {
  const r = resolve('vertical poster for my bakery');
  assert.equal(r.status === 'resolved' && r.dimensions.aspectRatio, '2:3');
});

test('missing dimensions: default or ask, by policy', () => {
  const d = resolveFromTexts([{ inputId: 'a', text: 'a cat' }], opts);
  assert.equal(d.status === 'resolved' && d.dimensions.source.kind, 'default');
  assert.equal(d.status === 'resolved' && d.dimensions.aspectRatio, '1:1');
  const a = resolveFromTexts([{ inputId: 'a', text: 'a cat' }], { ...opts, missingPolicy: 'ask' });
  assert.equal(a.status, 'needs_clarification');
});

test('effective DPI is computed, not invented', () => {
  assert.equal(effectiveDpi(1024, { widthMm: 500 }), 52);
  assert.equal(effectiveDpi(1024, null), null);
});
