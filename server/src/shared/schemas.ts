import { onboardingSchema } from './settings';
import { z } from 'zod';
import { commercialBriefSchema, conceptMetadataSchema, OUTPUT_MODES, REFERENCE_ROLES, SERVICE_IDS, slugSchema } from './commercial';

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);

export const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(200),
});

export const qualitySettingsSchema = z.object({
  qualityPreset: z.enum(['standard', 'high']),
  referenceFidelity: z.enum(['low', 'medium', 'high']),
  upscaling: z.boolean(),
});

export const conceptCreateSchema = z.object({
  name: trimmed(1, 80),
  description: z.string().trim().max(300).default(''),
  prompt: z.string().trim().max(20000).optional(),
  quality: qualitySettingsSchema.optional(),
  slug: slugSchema.optional(),
  metadata: conceptMetadataSchema.optional(),
});

export const conceptUpdateSchema = z
  .object({
    name: trimmed(1, 80).optional(),
    description: z.string().trim().max(300).optional(),
    quality: qualitySettingsSchema.optional(),
    inheritGenerationDefaults: z.boolean().optional(),
    metadata: conceptMetadataSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const versionCreateSchema = z.object({
  prompt: z.string().trim().min(1, 'Prompt is required').max(20000),
  label: z.string().trim().max(80).optional(),
  fromVersionId: objectIdSchema.optional(),
});

export const versionUpdateSchema = z
  .object({ prompt: z.string().trim().min(1).max(20000).optional(), label: z.string().trim().max(80).optional() })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const PROVIDER_TYPES = ['openai'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const providerCreateSchema = z.object({
  name: trimmed(1, 60),
  type: z.enum(PROVIDER_TYPES),
  baseUrl: z.string().trim().url().max(300).optional().or(z.literal('').transform(() => undefined)),
  apiKey: z.string().trim().min(1).max(500).optional(),
  organization: z.string().trim().max(100).optional(),
  rateLimitPerMinute: z.number().int().min(1).max(10000).nullable().default(null),
  enabled: z.boolean().default(true),
});

export const providerUpdateSchema = z
  .object({
    name: trimmed(1, 60).optional(),
    baseUrl: z.string().trim().url().max(300).nullable().optional(),
    apiKey: z.string().trim().min(1).max(500).optional(),
    organization: z.string().trim().max(100).nullable().optional(),
    rateLimitPerMinute: z.number().int().min(1).max(10000).nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

const roleSchema = z.object({ providerId: objectIdSchema, model: trimmed(1, 100) });
export const modelRolesSchema = z.object({
  analysis: roleSchema.nullable(),
  transcription: roleSchema.nullable(),
  image: roleSchema.nullable(),
});

const price = z.number().min(0).max(100000).nullable().optional();
export const modelPricingSchema = z.object({
  model: trimmed(1, 100),
  pricing: z.object({
    currency: z.literal('USD'),
    inputTokensPerMillion: price,
    imageInputTokensPerMillion: price,
    outputTokensPerMillion: price,
    perImage: price,
    perAudioMinute: price,
    reference: z.string().trim().min(1).max(200),
  }),
});

export const engineSettingsSchema = z.object({
  maxConcurrentJobs: z.number().int().min(1).max(20),
  maxRetries: z.number().int().min(0).max(5),
  retryBackoffMs: z.number().int().min(1000).max(300000),
  requestTimeoutMs: z.number().int().min(10000).max(600000),
  globalInstructions: z.string().trim().max(4000).nullable(),
});

export const limitsSchema = z.object({
  maxInputsPerSession: z.number().int().min(1).max(200),
  maxAttachmentBytes: z.number().int().min(100 * 1024).max(20 * 1024 * 1024),
  maxActiveSessionsPerUser: z.number().int().min(1).max(10),
  maxPendingGenerationsPerUser: z.number().int().min(1).max(200),
  dailyGenerationQuota: z.number().int().min(0).max(10000),
  dailyCostBudgetUsd: z.number().min(0).max(100000).nullable(),
});

export const botConfigSchema = onboardingSchema.extend({
  newUserPolicy: z.enum(['auto_approve', 'require_approval', 'invitation_only']),
  missingDimensionsPolicy: z.enum(['default', 'ask']),
  defaultAspectRatio: z.string().regex(/^\d{1,2}:\d{1,2}$/, 'Use a ratio like 1:1'),
  welcomeMessage: z.string().trim().max(1000).nullable(),
});

export const usageQuerySchema = z.object({
  range: z.enum(['today', '7d', '30d', 'custom']).default('7d'),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  model: z.string().max(100).optional(),
  conceptId: objectIdSchema.optional(),
  telegramUserId: objectIdSchema.optional(),
});

export const generationListQuerySchema = paginationSchema.extend({
  status: z.string().max(40).optional(),
  telegramUserId: objectIdSchema.optional(),
  search: z.string().trim().max(100).optional(),
});

/** Structured output requested from the multimodal analysis model. Treated as untrusted. */
export const analysisOutputSchema = z.object({
  description: z.string().max(8000),
  contentRequirements: z.array(z.string().max(1000)).max(50),
  visualReferences: z
    .array(z.object({ inputId: z.string().max(64), role: z.string().max(300), roles: z.array(z.enum(REFERENCE_ROLES)).min(1).max(9).optional(), useAsReference: z.boolean() }))
    .max(20),
  constraints: z.array(z.string().max(1000)).max(50),
  dimensionPhrases: z.array(z.string().max(200)).max(20),
  contradictions: z.array(z.string().max(500)).max(20),
  missingRequirements: z.array(z.string().max(500)).max(20),
  warnings: z.array(z.string().max(500)).max(20),
  commercial: commercialBriefSchema.optional(),
});
export type AnalysisOutput = z.infer<typeof analysisOutputSchema>;

const nullableText = { type: ['string', 'null'] };
const textList = { type: 'array', items: { type: 'string' } };
const stringEnum = (values: readonly string[]) => ({ type: 'string', enum: values });
const commercialProperties = {
  businessName: nullableText, businessActivity: nullableText, preferredStyle: nullableText, installationEnvironment: nullableText,
  requestedServices: { type: 'array', items: stringEnum(SERVICE_IDS) },
  primaryService: { type: ['string', 'null'], enum: [...SERVICE_IDS, null] },
  preferredMaterials: textList, preferredColors: textList,
  exactTexts: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['value', 'language', 'role'],
    properties: { value: { type: 'string' }, language: stringEnum(['ar', 'fr', 'en', 'other']), role: stringEnum(['brand', 'headline', 'slogan', 'contact', 'service', 'other']) },
  } },
  outputMode: stringEnum([...OUTPUT_MODES, 'auto']), brandAssets: textList, explicitRequirements: textList,
  inferredPreferences: textList, missingEssentialInformation: textList, classificationConfidence: { type: 'number' },
};

/** JSON schema equivalent of analysisOutputSchema for provider-side structured output. */
export const analysisOutputJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'contentRequirements', 'visualReferences', 'constraints', 'dimensionPhrases', 'contradictions', 'missingRequirements', 'warnings', 'commercial'],
  properties: {
    commercial: { type: 'object', additionalProperties: false, required: Object.keys(commercialProperties), properties: commercialProperties },
    description: { type: 'string', description: 'One consolidated description of the image the user wants.' },
    contentRequirements: { type: 'array', items: { type: 'string' }, description: 'Concrete things that must appear (text, products, people, colours).' },
    visualReferences: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['inputId', 'role', 'roles', 'useAsReference'],
        properties: {
          inputId: { type: 'string', description: 'The id of the image input as given in the material.' },
          role: { type: 'string', description: 'What this image is (product photo, style example, logo, ...).' },
          roles: { type: 'array', items: stringEnum(REFERENCE_ROLES) },
          useAsReference: { type: 'boolean', description: 'Whether it should be passed to the image model as a reference.' },
        },
      },
    },
    constraints: { type: 'array', items: { type: 'string' }, description: 'Things to avoid or strict rules.' },
    dimensionPhrases: { type: 'array', items: { type: 'string' }, description: 'Verbatim phrases from the user material that describe size, format, ratio or orientation.' },
    contradictions: { type: 'array', items: { type: 'string' } },
    missingRequirements: { type: 'array', items: { type: 'string' } },
    warnings: { type: 'array', items: { type: 'string' } },
  },
} as const;

export type ConceptCreateInput = z.infer<typeof conceptCreateSchema>;
export type ConceptUpdateInput = z.infer<typeof conceptUpdateSchema>;
export type VersionCreateInput = z.infer<typeof versionCreateSchema>;
export type ProviderCreateInput = z.infer<typeof providerCreateSchema>;
export type ProviderUpdateInput = z.infer<typeof providerUpdateSchema>;
export type ModelRoles = z.infer<typeof modelRolesSchema>;
export type EngineSettings = z.infer<typeof engineSettingsSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type BotConfig = z.infer<typeof botConfigSchema>;
export type UsageQuery = z.infer<typeof usageQuerySchema>;

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  maxConcurrentJobs: 3,
  maxRetries: 2,
  retryBackoffMs: 5000,
  requestTimeoutMs: 180000,
  globalInstructions: null,
};

export const DEFAULT_LIMITS: Limits = {
  maxInputsPerSession: 30,
  maxAttachmentBytes: 10 * 1024 * 1024,
  maxActiveSessionsPerUser: 1,
  maxPendingGenerationsPerUser: 20,
  dailyGenerationQuota: 30,
  dailyCostBudgetUsd: null,
};

export const DEFAULT_BOT_CONFIG: BotConfig = {
  newUserPolicy: 'auto_approve',
  missingDimensionsPolicy: 'default',
  defaultAspectRatio: '1:1',
  welcomeMessage: null,
};
