import type { DimensionSource, LengthUnit, NormalizedDimensions, Orientation } from './types';

/**
 * Dimension & aspect-ratio extraction.
 *
 * The user's inputs are the ONLY source of dimensions (Concepts never define a ratio).
 * Parsing is deterministic and done in code — AI analysis output can only contribute
 * candidate phrases, which are re-parsed here, so a model can never inject an
 * arbitrary ratio that does not appear in the user's own words.
 *
 * Specificity levels (higher = more specific):
 *   3 explicit   — "50x70cm", "1080x1350px", "210mm x 297mm"
 *   2 ratio      — "9:16", "aspect ratio 5:7"
 *   1 named      — "Instagram Story", "A4 portrait", "square post"
 *   0 orientation— "portrait orientation", "in landscape"
 *
 * Precedence rule (documented in README §Dimensions):
 *   1. All size mentions agree (within 1.5%) -> use the most specific one (latest on ties).
 *   2. They conflict -> the chronologically LAST mention wins as a correction, but only if it is
 *      at least as specific as every earlier conflicting mention and no conflicting mention
 *      shares its input. Otherwise the conflict is materially ambiguous -> ask the user.
 *   3. An orientation mention later than the chosen size swaps width/height (e.g. "A4" then
 *      "landscape orientation"); an earlier one is overridden with a warning.
 *   4. Nothing found -> configured default ratio (or ask, depending on policy).
 */

export type MentionKind = 'explicit' | 'ratio' | 'named_format' | 'orientation';

export interface DimensionMention {
  inputId: string | null;
  /** Chronological index of the input in the session. */
  order: number;
  /** Character offset inside the input text. */
  position: number;
  matchedText: string;
  kind: MentionKind;
  specificity: 0 | 1 | 2 | 3;
  ratioWidth: number | null;
  ratioHeight: number | null;
  orientation: Orientation | null;
  original: { width: number; height: number; unit: LengthUnit } | null;
  pixels: { width: number; height: number } | null;
  physical: { widthMm: number; heightMm: number } | null;
  note?: string;
}

export interface ResolveOptions {
  defaultAspectRatio: string;
  missingPolicy: 'default' | 'ask';
}

export type DimensionResolution =
  | { status: 'resolved'; dimensions: NormalizedDimensions; warnings: string[] }
  | { status: 'needs_clarification'; question: string; candidates: string[]; warnings: string[] };

const RATIO_TOLERANCE = 0.015;

const COMMON_RATIOS = new Set([
  '1:1', '4:5', '5:4', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '5:7', '7:5', '21:9', '9:21',
  '1:2', '2:1', '3:1', '1:3', '16:10', '10:16', '5:3', '3:5', '1.91:1', '1:1.91', '4:1', '1:4',
  '2.35:1', '2.39:1', '1.85:1',
]);

const NUM = String.raw`(\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(cm|mm|millimet(?:er|re)s?|centimet(?:er|re)s?|inch(?:es)?|in\b|"|px|pixels?)?`;
const SEP = String.raw`\s*(?:x|×|\*|by)\s*`;
const EXPLICIT_RE = new RegExp(String.raw`(?<![\w.])${NUM}\s*${UNIT}${SEP}${NUM}\s*${UNIT}`, 'giu');
const RATIO_RE = /(?<![\w.:])(\d{1,2}(?:[.,]\d{1,2})?)\s*:\s*(\d{1,2}(?:[.,]\d{1,2})?)(?![\w:])/giu;

interface NamedFormat {
  re: RegExp;
  build: (m: RegExpExecArray) => Omit<DimensionMention, 'inputId' | 'order' | 'position' | 'matchedText' | 'kind' | 'specificity'>;
}

const px = (w: number, h: number) => ({
  ratioWidth: w,
  ratioHeight: h,
  orientation: orientationOf(w, h),
  original: { width: w, height: h, unit: 'px' as LengthUnit },
  pixels: { width: w, height: h },
  physical: null,
});

const ISO_A_MM: Record<string, [number, number]> = {
  '0': [841, 1189], '1': [594, 841], '2': [420, 594], '3': [297, 420], '4': [210, 297], '5': [148, 210], '6': [105, 148],
};

const NAMED_FORMATS: NamedFormat[] = [
  { re: /\b(?:instagram|insta|ig|facebook|fb)\s+(?:story|stories|reels?)\b/giu, build: () => px(1080, 1920) },
  { re: /\b(?:tiktok|youtube\s+shorts?|reels?\s+format|story\s+format)\b/giu, build: () => px(1080, 1920) },
  { re: /\b(?:instagram|insta|ig)\s+(?:post\s+)?portrait\b|\bportrait\s+(?:instagram|insta|ig)\s+post\b/giu, build: () => px(1080, 1350) },
  { re: /\b(?:instagram|insta|ig)\s+(?:post\s+)?landscape\b/giu, build: () => px(1080, 566) },
  {
    re: /\bsquare\s+(?:instagram\s+|insta\s+|ig\s+)?(?:post|format|image|picture|canvas|aspect|ratio|crop|photo|poster)\b|\b(?:instagram|insta|ig)\s+(?:square|post)\b|\b(?:make\s+it|in|as\s+a)\s+square\b/giu,
    build: () => px(1080, 1080),
  },
  { re: /\byoutube\s+thumbnail\b/giu, build: () => px(1280, 720) },
  { re: /\b(?:full\s*hd|1080p)\b/giu, build: () => px(1920, 1080) },
  { re: /\b(?:4k|uhd)\b/giu, build: () => px(3840, 2160) },
  {
    re: /\bwidescreen\b/giu,
    build: () => ({ ratioWidth: 16, ratioHeight: 9, orientation: 'landscape', original: null, pixels: null, physical: null }),
  },
  {
    re: /\bA([0-6])(?:\s+(?:size|paper|format|sheet))?(?:\s*[,(-]?\s*(portrait|landscape|vertical|horizontal))?\b/gu,
    build: (m) => {
      const [w, h] = ISO_A_MM[m[1] ?? '4'] ?? [210, 297];
      const land = /landscape|horizontal/i.test(m[2] ?? '');
      const W = land ? h : w;
      const H = land ? w : h;
      return {
        ratioWidth: W, ratioHeight: H, orientation: orientationOf(W, H),
        original: { width: W, height: H, unit: 'mm' }, pixels: null, physical: { widthMm: W, heightMm: H },
      };
    },
  },
  {
    re: /\b(?:us\s+)?letter\s+(?:size|paper|format)\b/giu,
    build: () => ({
      ratioWidth: 8.5, ratioHeight: 11, orientation: 'portrait',
      original: { width: 8.5, height: 11, unit: 'in' }, pixels: null, physical: { widthMm: 215.9, heightMm: 279.4 },
    }),
  },
];

const ORIENTATION_RE =
  /\b(?:in\s+)?(portrait|vertical|landscape|horizontal)\s+(?:orientation|format|mode|layout)\b|\bin\s+(portrait|landscape)\b|\b(vertical|horizontal)\s+(?:image|poster|banner|flyer|picture|visual)\b/giu;

function toNum(s: string): number {
  return Number(s.replace(',', '.'));
}

function normUnit(u: string | undefined): LengthUnit | null {
  if (!u) return null;
  const s = u.toLowerCase();
  if (s.startsWith('mm') || s.startsWith('millim')) return 'mm';
  if (s.startsWith('cm') || s.startsWith('centim')) return 'cm';
  if (s === '"' || s.startsWith('in')) return 'in';
  if (s.startsWith('px') || s.startsWith('pixel')) return 'px';
  return null;
}

export function orientationOf(w: number, h: number): Orientation {
  const r = w / h;
  if (Math.abs(r - 1) <= RATIO_TOLERANCE) return 'square';
  return r > 1 ? 'landscape' : 'portrait';
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Reduce a (possibly decimal) ratio to the smallest integer pair, e.g. 50x70 -> 5:7, 8.5x11 -> 17:22. */
export function reduceRatio(w: number, h: number): { w: number; h: number; label: string } {
  let scale = 1;
  while ((!Number.isInteger(Math.round(w * scale * 1e6) / 1e6) || !Number.isInteger(Math.round(h * scale * 1e6) / 1e6)) && scale < 1e4) {
    scale *= 10;
  }
  const W = Math.round(w * scale);
  const H = Math.round(h * scale);
  const g = gcd(W, H) || 1;
  return { w: W / g, h: H / g, label: `${W / g}:${H / g}` };
}

export function toMillimetres(value: number, unit: LengthUnit): number | null {
  switch (unit) {
    case 'mm': return value;
    case 'cm': return value * 10;
    case 'in': return value * 25.4;
    default: return null;
  }
}

function overlaps(ranges: Array<[number, number]>, start: number, end: number): boolean {
  return ranges.some(([s, e]) => start < e && end > s);
}

/** Extract every dimension-related mention from a single text input. */
export function parseDimensionMentions(text: string, ctx: { inputId: string | null; order: number }): DimensionMention[] {
  const out: DimensionMention[] = [];
  const consumed: Array<[number, number]> = [];
  const base = { inputId: ctx.inputId, order: ctx.order };

  for (const m of text.matchAll(EXPLICIT_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const w = toNum(m[1]!);
    const h = toNum(m[3]!);
    if (!(w > 0 && h > 0)) continue;
    let unit = normUnit(m[4]) ?? normUnit(m[2]);
    let note: string | undefined;
    if (!unit) {
      if (w >= 300 && h >= 300) {
        unit = 'px';
        note = `"${m[0].trim()}" has no unit; interpreted as pixels.`;
      } else {
        unit = 'unknown';
        note = `"${m[0].trim()}" has no unit; only its ratio is used.`;
      }
    }
    const wMm = toMillimetres(w, unit);
    const hMm = toMillimetres(h, unit);
    out.push({
      ...base,
      position: start,
      matchedText: m[0].trim(),
      kind: 'explicit',
      specificity: 3,
      ratioWidth: w,
      ratioHeight: h,
      orientation: orientationOf(w, h),
      original: { width: w, height: h, unit },
      pixels: unit === 'px' ? { width: Math.round(w), height: Math.round(h) } : null,
      physical: wMm !== null && hMm !== null ? { widthMm: wMm, heightMm: hMm } : null,
      ...(note ? { note } : {}),
    });
    consumed.push([start, end]);
  }

  for (const f of NAMED_FORMATS) {
    f.re.lastIndex = 0;
    for (const m of text.matchAll(f.re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (overlaps(consumed, start, end)) continue;
      out.push({ ...base, position: start, matchedText: m[0].trim(), kind: 'named_format', specificity: 1, ...f.build(m as RegExpExecArray) });
      consumed.push([start, end]);
    }
  }

  for (const m of text.matchAll(RATIO_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(consumed, start, end)) continue;
    const a = m[1]!.replace(',', '.');
    const b = m[2]!.replace(',', '.');
    const key = `${a}:${b}`;
    const before = text.slice(Math.max(0, start - 25), start).toLowerCase();
    const after = text.slice(end, end + 4).toLowerCase();
    const hasContext = /(ratio|aspect|format|proportion|size)\W*$/.test(before) || /(ratio|aspect|format|proportion)/.test(before);
    const looksLikeTime = /\b(at|from|until|till|by)\s*$/.test(before) || /^\s*(am|pm|h\b)/.test(after);
    if (looksLikeTime || (!COMMON_RATIOS.has(key) && !hasContext)) continue;
    const w = Number(a);
    const h = Number(b);
    if (!(w > 0 && h > 0)) continue;
    out.push({
      ...base, position: start, matchedText: m[0].trim(), kind: 'ratio', specificity: 2,
      ratioWidth: w, ratioHeight: h, orientation: orientationOf(w, h), original: null, pixels: null, physical: null,
    });
    consumed.push([start, end]);
  }

  ORIENTATION_RE.lastIndex = 0;
  for (const m of text.matchAll(ORIENTATION_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (overlaps(consumed, start, end)) continue;
    const word = (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase();
    const orientation: Orientation = word === 'portrait' || word === 'vertical' ? 'portrait' : 'landscape';
    out.push({
      ...base, position: start, matchedText: m[0].trim(), kind: 'orientation', specificity: 0,
      ratioWidth: null, ratioHeight: null, orientation, original: null, pixels: null, physical: null,
    });
    consumed.push([start, end]);
  }

  return out.sort((x, y) => x.position - y.position);
}

function ratioOf(m: DimensionMention): number {
  return (m.ratioWidth ?? 1) / (m.ratioHeight ?? 1);
}

function sameRatio(a: number, b: number): boolean {
  return Math.abs(a - b) / Math.max(a, b) <= RATIO_TOLERANCE;
}

function chrono(a: DimensionMention, b: DimensionMention): number {
  return a.order - b.order || a.position - b.position;
}

function describe(m: DimensionMention): string {
  const r = reduceRatio(m.ratioWidth ?? 1, m.ratioHeight ?? 1).label;
  return `"${m.matchedText}" (${r})`;
}

function parseRatioLabel(label: string): { w: number; h: number } | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(label);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? { w, h } : null;
}

export function buildDimensions(
  m: Pick<DimensionMention, 'ratioWidth' | 'ratioHeight' | 'original' | 'pixels' | 'physical'>,
  source: DimensionSource,
): NormalizedDimensions {
  const w = m.ratioWidth ?? 1;
  const h = m.ratioHeight ?? 1;
  const r = reduceRatio(w, h);
  return {
    originalWidth: m.original?.width ?? null,
    originalHeight: m.original?.height ?? null,
    originalUnit: m.original?.unit ?? null,
    aspectRatio: r.label,
    ratioWidth: r.w,
    ratioHeight: r.h,
    ratioValue: w / h,
    orientation: orientationOf(w, h),
    physical: m.physical,
    pixels: m.pixels,
    source,
  };
}

function swapped(m: DimensionMention): DimensionMention {
  return {
    ...m,
    ratioWidth: m.ratioHeight,
    ratioHeight: m.ratioWidth,
    orientation: m.orientation === 'portrait' ? 'landscape' : m.orientation === 'landscape' ? 'portrait' : m.orientation,
    original: m.original ? { width: m.original.height, height: m.original.width, unit: m.original.unit } : null,
    pixels: m.pixels ? { width: m.pixels.height, height: m.pixels.width } : null,
    physical: m.physical ? { widthMm: m.physical.heightMm, heightMm: m.physical.widthMm } : null,
  };
}

/** Apply the documented precedence rules to all mentions of a session. */
export function resolveDimensions(mentionsIn: DimensionMention[], opts: ResolveOptions): DimensionResolution {
  const mentions = [...mentionsIn].sort(chrono);
  const warnings: string[] = [];
  for (const m of mentions) if (m.note) warnings.push(m.note);

  const sizes = mentions.filter((m) => m.kind !== 'orientation');
  const orientations = mentions.filter((m) => m.kind === 'orientation');

  if (sizes.length === 0) {
    const lastOrientation = orientations.at(-1);
    if (lastOrientation && lastOrientation.orientation !== 'square') {
      const conflicting = orientations.some((o) => o.orientation !== lastOrientation.orientation);
      if (conflicting) warnings.push('Conflicting orientation instructions; the latest one was used.');
      const portrait = lastOrientation.orientation === 'portrait';
      warnings.push(`Only an orientation was given; using the standard ${portrait ? '2:3' : '3:2'} ${lastOrientation.orientation} ratio.`);
      return {
        status: 'resolved',
        warnings,
        dimensions: buildDimensions(
          { ratioWidth: portrait ? 2 : 3, ratioHeight: portrait ? 3 : 2, original: null, pixels: null, physical: null },
          { kind: 'default', matchedText: lastOrientation.matchedText, inputId: lastOrientation.inputId, rule: 'orientation-only: standard 2:3 / 3:2' },
        ),
      };
    }
    if (opts.missingPolicy === 'ask') {
      return {
        status: 'needs_clarification',
        question: 'What size or aspect ratio should the images be? For example "1080x1350", "9:16", "A4 portrait" or "50x70cm".',
        candidates: [],
        warnings,
      };
    }
    const def = parseRatioLabel(opts.defaultAspectRatio) ?? { w: 1, h: 1 };
    warnings.push(`No size or aspect ratio was given; using the default ${opts.defaultAspectRatio}.`);
    return {
      status: 'resolved',
      warnings,
      dimensions: buildDimensions(
        { ratioWidth: def.w, ratioHeight: def.h, original: null, pixels: null, physical: null },
        { kind: 'default', matchedText: null, inputId: null, rule: 'no dimensions found: configured default' },
      ),
    };
  }

  const last = sizes.at(-1)!;
  const lastRatio = ratioOf(last);
  const conflicting = sizes.filter((m) => !sameRatio(ratioOf(m), lastRatio));
  let chosen: DimensionMention;
  let rule: string;

  if (conflicting.length === 0) {
    // All agree: most specific wins, latest on ties.
    chosen = sizes.reduce((best, m) => (m.specificity >= best.specificity ? m : best));
    rule = sizes.length > 1 ? 'all mentions agree: most specific used' : 'single mention';
  } else {
    const sameInput = conflicting.some((m) => m.order === last.order);
    const maxConflictSpec = Math.max(...conflicting.map((m) => m.specificity));
    if (sameInput || last.specificity < maxConflictSpec) {
      const unique = new Map<string, DimensionMention>();
      for (const m of [...conflicting, last]) unique.set(reduceRatio(m.ratioWidth ?? 1, m.ratioHeight ?? 1).label, m);
      const candidates = [...unique.values()].map(describe);
      return {
        status: 'needs_clarification',
        question: `I found conflicting size instructions: ${candidates.join(' and ')}. Which one should I use? Reply with the size or ratio you want.`,
        candidates,
        warnings,
      };
    }
    // Later, at-least-as-specific mention is treated as a correction.
    const agreeing = sizes.filter((m) => sameRatio(ratioOf(m), lastRatio));
    chosen = agreeing.reduce((best, m) => (m.specificity >= best.specificity ? m : best));
    rule = 'conflict: latest mention at least as specific as earlier ones treated as a correction';
    warnings.push(`Earlier size instruction ${conflicting.map(describe).join(', ')} was replaced by the later ${describe(last)}.`);
  }

  // Orientation adjustments.
  const lastOrientation = orientations.at(-1);
  const lastSizeOfChosenRatio = sizes.filter((m) => sameRatio(ratioOf(m), ratioOf(chosen))).sort(chrono).at(-1)!;
  if (lastOrientation && chosen.orientation !== 'square' && lastOrientation.orientation !== chosen.orientation) {
    if (chrono(lastOrientation, lastSizeOfChosenRatio) > 0 && chosen.kind !== 'explicit') {
      chosen = swapped(chosen);
      rule += '; later orientation instruction applied';
      warnings.push(`Applied the later instruction ${'"' + lastOrientation.matchedText + '"'}: switched to ${chosen.orientation}.`);
    } else {
      warnings.push(`Orientation instruction "${lastOrientation.matchedText}" conflicts with ${describe(chosen)}; the size was kept.`);
    }
  } else if (lastOrientation && chosen.orientation === 'square' && lastOrientation.orientation !== 'square') {
    warnings.push(`Orientation instruction "${lastOrientation.matchedText}" ignored because the requested format is square.`);
  }

  // Borrow pixel/physical detail from an agreeing, more detailed mention.
  const detail = sizes.find((m) => sameRatio(ratioOf(m), ratioOf(chosen)) && (m.pixels || m.physical));
  if (detail && !chosen.pixels && !chosen.physical) {
    chosen = { ...chosen, pixels: detail.pixels, physical: detail.physical, original: detail.original };
  }

  const kind: DimensionSource['kind'] = chosen.kind === 'named_format' ? 'named_format' : chosen.kind === 'ratio' ? 'ratio' : 'explicit';
  return {
    status: 'resolved',
    warnings,
    dimensions: buildDimensions(chosen, { kind, matchedText: chosen.matchedText, inputId: chosen.inputId, rule }),
  };
}

/** Convenience: parse all texts (in chronological order) and resolve. */
export function resolveFromTexts(
  texts: Array<{ inputId: string | null; text: string }>,
  opts: ResolveOptions,
): DimensionResolution & { mentions: DimensionMention[] } {
  const mentions = texts.flatMap((t, i) => parseDimensionMentions(t.text, { inputId: t.inputId, order: i }));
  return { ...resolveDimensions(mentions, opts), mentions };
}

/** Effective print resolution of a pixel image at the requested physical size. */
export function effectiveDpi(pixelWidth: number, physical: { widthMm: number } | null): number | null {
  if (!physical || physical.widthMm <= 0) return null;
  return Math.round(pixelWidth / (physical.widthMm / 25.4));
}
