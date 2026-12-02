import type { NormalizedDimensions, QualityPreset } from '../shared';
import type { ImageCapabilities } from './types';

/**
 * Capability-aware size planning.
 *
 *  native — provider can render the requested ratio directly (±0.5% after rounding).
 *  crop   — render at the closest native size and remove a small, recorded margin. The model is
 *           told to keep all important content inside the centred safe area, so nothing
 *           important is cut. Used when ≤ MAX_CROP of the area is removed.
 *  pad    — render at the closest native size and extend the canvas with the image's edge
 *           colour. Used for extreme ratios where cropping would remove too much.
 * Images are never stretched.
 */
export const MAX_CROP_FRACTION = 0.2;

export interface SizePlan {
  strategy: 'native' | 'crop' | 'pad';
  /** Size requested from the provider. */
  requestWidth: number;
  requestHeight: number;
  /** Exact target ratio. */
  targetRatio: number;
  targetRatioLabel: string;
  /** Fraction of area removed (crop) or added (pad) relative to the generated image. */
  changedFraction: number;
  compositionNote: string | null;
}

const LONG_EDGE: Record<QualityPreset, number> = { standard: 1536, high: 2048 };

function roundTo(n: number, m: number): number {
  return Math.max(m, Math.round(n / m) * m);
}

function fitFraction(candidateRatio: number, target: number): { crop: number; pad: number } {
  // Crop: keep the largest target-ratio rectangle inside the candidate.
  const crop = candidateRatio > target ? 1 - target / candidateRatio : 1 - candidateRatio / target;
  // Pad: smallest target-ratio rectangle containing the candidate.
  const pad = candidateRatio > target ? candidateRatio / target - 1 : target / candidateRatio - 1;
  return { crop, pad };
}

function safeAreaNote(target: string, candidateRatio: number, targetRatio: number): string {
  const axis = candidateRatio > targetRatio ? 'left and right' : 'top and bottom';
  return `The image will be trimmed slightly at the ${axis} edges to an exact ${target} frame: keep all important subjects, faces and text well inside the central area, away from the ${axis} edges.`;
}

function padNote(candidateRatio: number, targetRatio: number): string {
  const axis = candidateRatio > targetRatio ? 'top and bottom' : 'left and right';
  return `The canvas will be extended at the ${axis} with the edge colour: keep the background near the ${axis} edges simple and uniform, and keep the full subject inside the frame.`;
}

export function planImageSize(dims: NormalizedDimensions, caps: ImageCapabilities, quality: QualityPreset): SizePlan {
  const target = dims.ratioValue;
  const label = dims.aspectRatio;
  const sizing = caps.sizing;

  if (sizing.mode === 'any' || sizing.mode === 'flexible') {
    const maxEdge = sizing.mode === 'any' ? sizing.maxEdge : sizing.maxEdge;
    const multiple = sizing.mode === 'flexible' ? sizing.multipleOf : 8;
    const maxRatio = sizing.mode === 'flexible' ? sizing.maxRatio : 8;
    const clamped = Math.min(Math.max(target, 1 / maxRatio), maxRatio);
    let long = Math.min(LONG_EDGE[quality], maxEdge);
    const dimsFor = (l: number) => {
      const w = clamped >= 1 ? l : l * clamped;
      const h = clamped >= 1 ? l / clamped : l;
      return { w: roundTo(w, multiple), h: roundTo(h, multiple) };
    };
    let { w, h } = dimsFor(long);
    if (sizing.mode === 'flexible') {
      // Respect pixel budget limits.
      while (w * h > sizing.maxPixels && long > multiple * 4) ({ w, h } = dimsFor((long -= multiple)));
      while (w * h < sizing.minPixels && long < sizing.maxEdge) ({ w, h } = dimsFor((long += multiple)));
    }
    const actual = w / h;
    const f = fitFraction(actual, target);
    if (clamped !== target) {
      return { strategy: 'pad', requestWidth: w, requestHeight: h, targetRatio: target, targetRatioLabel: label, changedFraction: f.pad, compositionNote: padNote(actual, target) };
    }
    return {
      strategy: f.crop <= 0.005 ? 'native' : 'crop',
      requestWidth: w,
      requestHeight: h,
      targetRatio: target,
      targetRatioLabel: label,
      changedFraction: f.crop,
      compositionNote: f.crop <= 0.005 ? null : safeAreaNote(label, actual, target),
    };
  }

  // Fixed sizes: prefer the candidate that loses the least by cropping.
  const scored = sizing.sizes.map((s) => ({ s, r: s.width / s.height, ...fitFraction(s.width / s.height, target) }));
  const bestCrop = scored.reduce((a, b) => (b.crop < a.crop ? b : a));
  if (bestCrop.crop <= 0.005) {
    return { strategy: 'native', requestWidth: bestCrop.s.width, requestHeight: bestCrop.s.height, targetRatio: target, targetRatioLabel: label, changedFraction: bestCrop.crop, compositionNote: null };
  }
  if (bestCrop.crop <= MAX_CROP_FRACTION) {
    return {
      strategy: 'crop', requestWidth: bestCrop.s.width, requestHeight: bestCrop.s.height, targetRatio: target, targetRatioLabel: label,
      changedFraction: bestCrop.crop, compositionNote: safeAreaNote(label, bestCrop.r, target),
    };
  }
  const bestPad = scored.reduce((a, b) => (b.pad < a.pad ? b : a));
  return {
    strategy: 'pad', requestWidth: bestPad.s.width, requestHeight: bestPad.s.height, targetRatio: target, targetRatioLabel: label,
    changedFraction: bestPad.pad, compositionNote: padNote(bestPad.r, target),
  };
}
