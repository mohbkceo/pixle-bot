import { DEFAULT_QUALITY_SETTINGS, SERVICES, conceptMetadataSchema, type OutputMode, type QualitySettings, type ServiceCategory } from '../../shared';
import { storefront, illuminated, lettering, glass, cladding } from './signage';
import { print, banners, plaques, general } from './advertising';

export interface Direction {
  slug: string;
  name: string;
  style: string;
  materials: string[];
  activities: string[];
  keywords: [en: string, fr: string, ar: string];
  examples: [en: string, fr: string, ar: string];
  instructions: string;
  modes?: OutputMode[];
  compatible?: ServiceCategory[];
  ratio?: string;
  styleTags?: string[];
}

const universal = [
  'Use only the supplied brand identity and authorized wording. Preserve logos, spacing, spelling, French accents, Arabic shaping and right-to-left order. Leave unspecified factual details out.',
  'Explicit user requirements override all material, finish, color and format suggestions below. Honor the requested output mode and dimensions. Use one coherent composition with clear reading order and generous margins.',
  'In an installation view, preserve existing architectural geometry, scale and camera perspective. Show credible thickness, attachment, shadow and reflections for the requested materials. In flat artwork, remove the environment and simulated mounting. A technical preview is illustrative and contains no invented tolerances or construction claims.',
].join('\n');

const library = {
  storefront, illuminated_sign: illuminated, dimensional_lettering: lettering, glass_branding: glass,
  alucobond: cladding, large_format_print: print, advertising_banner: banners, commercial_plaque: plaques, general,
} satisfies Record<ServiceCategory, Direction[]>;

export const PIXEL_PRESETS = Object.entries(library).flatMap(([key, directions]) => {
  const category = key as ServiceCategory;
  return directions.map((direction, index) => {
    const service = SERVICES[category];
    const quality: QualitySettings = {
      ...DEFAULT_QUALITY_SETTINGS,
      referenceFidelity: service.mode === 'photorealistic_mockup' ? 'high' : 'medium',
    };
    return {
      id: `pixel:${direction.slug}`, slug: direction.slug, revision: 1, name: direction.name,
      description: direction.instructions.split('. ')[0]!.slice(0, 300),
      quality, evaluationInputs: direction.examples,
      prompt: `${direction.name}\n\n${direction.instructions}\n\n${universal}`,
      metadata: conceptMetadataSchema.parse({
        category, compatibleServices: direction.compatible ?? [], style: direction.style,
        outputModes: direction.modes ?? [service.mode, 'technical_preview'],
        materials: direction.materials, activities: direction.activities,
        tags: [...direction.style.split(' '), ...(direction.styleTags ?? [])],
        keywords: { en: [direction.keywords[0]], fr: [direction.keywords[1]], ar: [direction.keywords[2]] },
        automatic: true, priority: 65 - index * 5, suggestedAspectRatio: direction.ratio ?? service.ratio,
      }),
    };
  });
});
