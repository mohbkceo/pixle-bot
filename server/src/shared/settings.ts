import { z } from 'zod';

export const limitOverrideSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('default') }),
  z.object({ mode: z.literal('custom'), value: z.number().int().min(1).max(10000) }),
  z.object({ mode: z.literal('unlimited') }),
]);
export type LimitOverride = z.infer<typeof limitOverrideSchema>;
export const userSettingsSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  limitOverride: limitOverrideSchema,
});

export function dailyLimit(override: LimitOverride | undefined, global: number): number {
  if (override?.mode === 'unlimited') return 0;
  return override?.mode === 'custom' ? override.value : global;
}

export const onboardingSchema = z.object({
  acceptRequests: z.boolean().optional(),
  language: z.enum(['automatic', 'ar', 'fr', 'en']).optional(),
  maintenanceMessage: z.string().trim().min(1).max(1000).optional(),
  supportContact: z.string().trim().max(300).refine((value) => {
    if (/^@[A-Za-z0-9_]{5,32}$/.test(value)) return true;
    try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
  }, 'Enter a Telegram username or HTTPS URL').nullable().optional(),
});
export const DEFAULT_ONBOARDING = {
  acceptRequests: true,
  language: 'automatic',
  maintenanceMessage: 'PIXEL is temporarily paused. Please try again later.',
  supportContact: null,
} as const;
export const generationSettingsSchema = z.object({
  designsPerRequest: z.number().int().min(1).max(4),
  qualityPreset: z.enum(['standard', 'high']),
  referenceFidelity: z.enum(['flexible', 'balanced', 'strict']),
  aspectRatio: z.enum(['automatic', '1:1', '16:9', '9:16']),
  dailyGenerationQuota: z.number().int().min(0).max(10000),
});
export type GenerationSettings = z.infer<typeof generationSettingsSchema>;
export const DEFAULT_GENERATION: Omit<GenerationSettings, 'dailyGenerationQuota'> = {
  designsPerRequest: 3,
  qualityPreset: 'standard',
  referenceFidelity: 'balanced',
  aspectRatio: 'automatic',
};
