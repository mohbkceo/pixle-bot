import { z } from 'zod';

export const SERVICE_IDS = ['storefront', 'illuminated_sign', 'dimensional_lettering', 'glass_branding', 'alucobond', 'large_format_print', 'advertising_banner', 'commercial_plaque', 'general'] as const;
export type ServiceCategory = typeof SERVICE_IDS[number];
export const OUTPUT_MODES = ['photorealistic_mockup', 'flat_design', 'technical_preview'] as const;
export type OutputMode = typeof OUTPUT_MODES[number];
export const REFERENCE_ROLES = ['brand_logo', 'existing_storefront', 'installation_environment', 'product_photo', 'design_inspiration', 'existing_artwork', 'material_reference', 'typography_reference', 'unknown'] as const;
export type ReferenceRole = typeof REFERENCE_ROLES[number];
export type DesignLocale = 'ar' | 'fr' | 'en';

interface Service {
  label: Record<DesignLocale, string>;
  ratio: string;
  mode: OutputMode;
  keywords: string[];
}

export const SERVICES: Record<ServiceCategory, Service> = {
  storefront: { label: { en: 'Shopfronts', fr: 'Façades commerciales', ar: 'واجهات المحلات' }, ratio: '16:9', mode: 'photorealistic_mockup', keywords: ['storefront', 'shopfront', 'shop facade', 'store facade', 'façade', 'واجهة', 'واجهات المحلات', 'wajha'] },
  illuminated_sign: { label: { en: 'Illuminated Signs', fr: 'Enseignes lumineuses', ar: 'لافتات مضيئة' }, ratio: '3:2', mode: 'photorealistic_mockup', keywords: ['illuminated sign', 'lightbox', 'neon sign', 'halo sign', 'enseigne lumineuse', 'enseigne led', 'لافتة مضيئة', 'ولافتة مضيئة', 'صندوق مضيء', 'لافتات مضيئة', 'نيون'] },
  dimensional_lettering: { label: { en: '3D Lettering', fr: 'Lettres en relief', ar: 'حروف ثلاثية الأبعاد' }, ratio: '3:2', mode: 'photorealistic_mockup', keywords: ['dimensional lettering', 'raised letters', '3d letters', 'wall logo', 'lettres en relief', 'lettres découpées', 'حروف بارزة', 'حروف ثلاثية الأبعاد', 'horouf barza'] },
  glass_branding: { label: { en: 'Glass Decoration', fr: 'Habillage vitrine', ar: 'كسوة الواجهات الزجاجية' }, ratio: '3:2', mode: 'photorealistic_mockup', keywords: ['window graphics', 'window branding', 'frosted glass', 'one-way vision', 'habillage vitrine', 'vitrophanie', 'adhésif vitrine', 'زجاج', 'الزجاج', 'واجهة زجاجية', 'زجاج المحل'] },
  alucobond: { label: { en: 'Alucobond Cladding', fr: 'Habillage Alucobond', ar: 'كسوة Alucobond' }, ratio: '16:9', mode: 'photorealistic_mockup', keywords: ['alucobond', 'aluminium composite', 'aluminum composite', 'composite cladding', 'panneaux composites', 'ألوكوبوند', 'الكوبوند'] },
  large_format_print: { label: { en: 'Large-Format Printing', fr: 'Impression grand format', ar: 'طباعة بالحجم الكبير' }, ratio: '4:5', mode: 'flat_design', keywords: ['large format', 'large-format print', 'poster', 'product showcase', 'service catalogue', 'fire protection equipment', 'impression grand format', 'affiche', 'catalogue', 'الحماية من الحرائق', 'ملصق', 'كتالوج', 'طباعة كبيرة', 'طباعة بالحجم الكبير'] },
  advertising_banner: { label: { en: 'Advertising Banners', fr: 'Bâches publicitaires', ar: 'لافتات قماشية إعلانية' }, ratio: '3:1', mode: 'flat_design', keywords: ['advertising banner', 'vinyl banner', 'banner', 'bâche publicitaire', 'bâche', 'banderole', 'لافتة قماشية', 'بانر', 'نعلقو قدام المحل', 'bache publicitaire'] },
  commercial_plaque: { label: { en: 'Commercial Plaques', fr: 'Plaques commerciales', ar: 'لوحات تعريفية' }, ratio: '3:2', mode: 'photorealistic_mockup', keywords: ['commercial plaque', 'plaque', 'nameplate', 'office plaque', 'plaque plexiglas', 'plaque professionnelle', 'بلاكة', 'بلاكه', 'لوحة تعريفية', 'blaka'] },
  general: { label: { en: 'General Commercial Design', fr: 'Design commercial', ar: 'تصميم تجاري عام' }, ratio: '1:1', mode: 'flat_design', keywords: [] },
};

export const ratioSchema = z.string().regex(/^[1-9]\d?:[1-9]\d?$/);
const terms = z.array(z.string().trim().min(1).max(120)).max(50);
export const conceptMetadataSchema = z.object({
  category: z.enum(SERVICE_IDS).nullable().default(null),
  compatibleServices: z.array(z.enum(SERVICE_IDS)).max(SERVICE_IDS.length).default([]),
  style: z.string().trim().max(120).default(''),
  outputModes: z.array(z.enum(OUTPUT_MODES)).min(1).max(3).default([...OUTPUT_MODES]),
  materials: terms.default([]),
  colors: terms.default([]),
  activities: terms.default([]),
  tags: terms.default([]),
  keywords: z.object({ ar: terms, fr: terms, en: terms }).default({ ar: [], fr: [], en: [] }),
  automatic: z.boolean().default(false),
  priority: z.number().int().min(0).max(100).default(50),
  suggestedAspectRatio: ratioSchema.nullable().default(null),
}).strict();
export type ConceptMetadata = z.infer<typeof conceptMetadataSchema>;
export const slugSchema = z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const exactTextSchema = z.object({
  value: z.string().min(1).max(500),
  language: z.enum(['ar', 'fr', 'en', 'other']),
  role: z.enum(['brand', 'headline', 'slogan', 'contact', 'service', 'other']),
});
const detail = z.string().max(600).nullable();
const requirements = z.array(z.string().max(500)).max(20);
export const commercialBriefSchema = z.object({
  businessName: detail,
  businessActivity: detail,
  requestedServices: z.array(z.enum(SERVICE_IDS)).max(9),
  primaryService: z.enum(SERVICE_IDS).nullable(),
  preferredStyle: detail,
  preferredMaterials: terms,
  preferredColors: terms,
  exactTexts: z.array(exactTextSchema).max(20),
  installationEnvironment: detail,
  outputMode: z.enum([...OUTPUT_MODES, 'auto']),
  brandAssets: z.array(z.string().max(64)).max(20),
  explicitRequirements: requirements,
  inferredPreferences: requirements,
  missingEssentialInformation: requirements,
  classificationConfidence: z.number().min(0).max(1),
});
export type CommercialDesignBrief = z.infer<typeof commercialBriefSchema>;

export const routingSettingsSchema = z.object({
  mode: z.enum(['automatic', 'manual', 'legacy']),
  defaultCount: z.number().int().min(1).max(10),
  maxCount: z.number().int().min(1).max(10),
  confidenceThreshold: z.number().min(0).max(1),
  fallbackSlug: slugSchema,
  weights: z.object({
    service: z.number().min(0).max(100),
    output: z.number().min(0).max(100),
    style: z.number().min(0).max(100),
    materials: z.number().min(0).max(100),
    activity: z.number().min(0).max(100),
    priority: z.number().min(0).max(100),
  }).refine((weights) => Object.values(weights).some(Boolean), 'Set at least one positive weight'),
  referenceLimit: z.number().int().min(1).max(16),
  revisionLimit: z.number().int().min(0).max(20),
  validateQuality: z.boolean(),
  maxQualityRegenerations: z.number().int().min(0).max(1),
}).refine((value) => value.defaultCount <= value.maxCount, 'Default proposals must fit within the maximum');
export type RoutingSettings = z.infer<typeof routingSettingsSchema>;

export const DEFAULT_ROUTING: RoutingSettings = {
  mode: 'automatic', defaultCount: 3, maxCount: 3, confidenceThreshold: 0.55,
  fallbackSlug: 'general-commercial-design',
  weights: { service: 40, output: 20, style: 15, materials: 10, activity: 10, priority: 5 },
  referenceLimit: 6, revisionLimit: 3, validateQuality: false, maxQualityRegenerations: 0,
};

export function normalizeCommercialText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}|ـ/gu, '').toLowerCase().replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function includesCommercialTerm(text: string, term: string): boolean {
  const normalized = normalizeCommercialText(term);
  return !!normalized && ` ${normalizeCommercialText(text)} `.includes(` ${normalized} `);
}

export function inferService(text: string): ServiceCategory | null {
  const priority: ServiceCategory[] = ['commercial_plaque', 'advertising_banner', 'glass_branding', 'alucobond', 'illuminated_sign', 'dimensional_lettering', 'large_format_print', 'storefront'];
  return priority.find((id) => SERVICES[id].keywords.some((term) => includesCommercialTerm(text, term))) ?? null;
}

export function fallbackBrief(text: string): CommercialDesignBrief {
  const service = inferService(text);
  const modes = {
    technical_preview: ['technical preview', 'aperçu technique', 'معاينة تقنية'],
    flat_design: ['flat artwork', 'flat design', 'print ready', 'maquette à plat', 'visuel à plat', 'تصميم مسطح'],
    photorealistic_mockup: ['installed mockup', 'photorealistic mockup', 'mise en situation', 'محاكاة واقعية'],
  } satisfies Record<OutputMode, string[]>;
  const outputMode = OUTPUT_MODES.find((mode) => modes[mode].some((term) => includesCommercialTerm(text, term))) ?? 'auto';
  return {
    businessName: null, businessActivity: null, requestedServices: service ? [service] : [], primaryService: service,
    preferredStyle: null, preferredMaterials: [], preferredColors: [], exactTexts: [],
    installationEnvironment: null, outputMode, brandAssets: [], explicitRequirements: [], inferredPreferences: [],
    missingEssentialInformation: [], classificationConfidence: service ? 0.65 : 0,
  };
}
