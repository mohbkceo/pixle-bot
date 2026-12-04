import {
  DEFAULT_ROUTING, SERVICES, fallbackBrief, includesCommercialTerm, normalizeCommercialText,
  type CommercialDesignBrief, type ConceptSnapshot, type OutputMode, type RoutingSettings, type ServiceCategory,
} from '../shared';
import type { ConceptRec, ConceptVersionRec } from './records';

export interface CandidateDiagnostic {
  conceptId: string;
  slug: string | null;
  score: number | null;
  factors: Partial<Record<keyof RoutingSettings['weights'], number>>;
  exclusion?: string;
}
export interface RoutingDecision {
  configuration: RoutingSettings;
  primaryService: ServiceCategory;
  classificationConfidence: number;
  outputMode: OutputMode | null;
  fallbackUsed: boolean;
  selected: string[];
  candidates: CandidateDiagnostic[];
}
export type Candidate = { concept: ConceptRec; version: ConceptVersionRec | null };
export type SelectionOverride = { service?: ServiceCategory; conceptId?: string };

export function snapshotConcept(concept: ConceptRec, version: ConceptVersionRec): ConceptSnapshot {
  return {
    conceptId: concept.id, conceptName: concept.name, versionId: version.id, versionNumber: version.number,
    prompt: version.prompt, quality: concept.quality, metadata: concept.metadata, slug: concept.slug,
  };
}

const materialFamilies = [
  ['wood', 'timber', 'bois', 'خشب', 'الخشب'],
  ['acrylic', 'plexiglas', 'plexiglass', 'acrylique', 'أكريليك', 'بليكسي'],
  ['mirror gold', 'gold mirror', 'miroir doré', 'مرآة ذهبية', 'ذهبي مرآة'],
  ['stainless steel', 'inox', 'acier inoxydable', 'ستانلس ستيل'],
  ['aluminium', 'aluminum', 'ألمنيوم', 'الألمنيوم'],
  ['alucobond', 'aluminum composite', 'aluminium composite', 'ألوكوبوند'],
  ['vinyl', 'vinyle', 'فينيل'],
  ['led', 'lighting', 'إضاءة led'],
  ['glass', 'verre', 'زجاج'],
  ['steel', 'acier', 'فولاذ'],
  ['brass', 'laiton', 'نحاس أصفر'],
];

function canonicalMaterial(term: string): string {
  const exact = normalizeCommercialText(term);
  const family = materialFamilies.find((items) => items.some((item) => normalizeCommercialText(item) === exact))
    ?? materialFamilies.find((items) => items.some((item) => includesCommercialTerm(term, item)));
  return family?.[0] ?? exact;
}

const lexicalMatch = (values: readonly string[], terms: readonly string[]) => values.some((value) =>
  terms.some((term) => includesCommercialTerm(value, term) || includesCommercialTerm(term, value)));

export function routeConcepts(
  brief: CommercialDesignBrief,
  candidates: Candidate[],
  configuration: RoutingSettings = DEFAULT_ROUTING,
  override: SelectionOverride = {},
  rawText = '',
  requestedCount?: number,
): { selected: Array<{ concept: ConceptRec; version: ConceptVersionRec }>; decision: RoutingDecision } {
  const evidence = fallbackBrief(rawText);
  const explicitConcept = candidates.find(({ concept }) => concept.id === override.conceptId);
  const primary = override.service ?? explicitConcept?.concept.metadata?.category
    ?? (brief.classificationConfidence >= configuration.confidenceThreshold ? brief.primaryService ?? brief.requestedServices[0] : null)
    ?? evidence.primaryService ?? 'general';
  const requested = new Set([primary, ...(!override.service && !override.conceptId && brief.classificationConfidence >= configuration.confidenceThreshold ? brief.requestedServices : [])]);
  const mode = brief.outputMode !== 'auto' ? brief.outputMode
    : evidence.outputMode !== 'auto' ? evidence.outputMode : SERVICES[primary].mode;
  const available = candidates.filter(({ concept, version }) => concept.enabled && !concept.archived && version?.status === 'published' && version.id === concept.publishedVersionId);
  const legacyCompatibility = !available.some(({ concept }) => concept.metadata?.category);
  const legacy = configuration.mode === 'legacy' || (legacyCompatibility && available.some(({ concept }) => !concept.metadata?.category));
  const decision: RoutingDecision = {
    configuration, primaryService: primary, classificationConfidence: brief.classificationConfidence,
    outputMode: legacy && brief.outputMode === 'auto' && evidence.outputMode === 'auto' ? null : mode,
    fallbackUsed: false, selected: [], candidates: [],
  };
  const eligible: Array<{ concept: ConceptRec; version: ConceptVersionRec; score: number }> = [];
  let fallback: { concept: ConceptRec; version: ConceptVersionRec } | undefined;
  for (const { concept, version } of candidates) {
    const diagnostic: CandidateDiagnostic = { conceptId: concept.id, slug: concept.slug ?? null, score: null, factors: {} };
    decision.candidates.push(diagnostic);
    const metadata = concept.metadata;
    if (concept.archived || !concept.enabled) diagnostic.exclusion = 'disabled_or_archived';
    else if (!version || version.status !== 'published' || version.id !== concept.publishedVersionId) diagnostic.exclusion = 'unpublished';
    else if (override.conceptId && override.conceptId !== concept.id) diagnostic.exclusion = 'manual_override';
    else if (legacy && !override.conceptId && !override.service && !concept.preset) {
      diagnostic.score = 100;
      eligible.push({ concept, version, score: 100 });
    } else if (decision.outputMode && metadata && !metadata.outputModes.includes(decision.outputMode)) diagnostic.exclusion = 'output_mode';
    else if (configuration.mode === 'legacy' && concept.preset && !override.conceptId) diagnostic.exclusion = 'legacy_preset';
    else if (!override.conceptId && (!metadata?.automatic && !override.service)) diagnostic.exclusion = 'manual_only';
    else if (!override.conceptId && concept.slug === configuration.fallbackSlug) {
      fallback = { concept, version };
      diagnostic.exclusion = 'fallback_only';
    } else if (!override.conceptId && (!metadata || ![metadata.category, ...metadata.compatibleServices].some((service) => service && requested.has(service)))) {
      diagnostic.exclusion = 'service';
    } else {
      const materials = brief.preferredMaterials.map(canonicalMaterial);
      const supported = metadata?.materials.map(canonicalMaterial) ?? [];
      if (supported.length && materials.some((material) => !supported.includes(material))) {
        diagnostic.exclusion = 'material';
        continue;
      }
      const styleTerms = [metadata?.style ?? '', ...(metadata?.tags ?? []), ...Object.values(metadata?.keywords ?? {}).flat()].filter(Boolean);
      const directStyle = !!brief.preferredStyle && lexicalMatch([brief.preferredStyle], styleTerms);
      const conflictingStyle = brief.preferredStyle && brief.explicitRequirements.some((requirement) => includesCommercialTerm(requirement, brief.preferredStyle!))
        && candidates.some(({ concept: other, version: otherVersion }) => other.id !== concept.id && other.enabled && !other.archived
          && otherVersion?.status === 'published' && other.metadata?.category === primary
          && other.metadata.outputModes.includes(mode) && lexicalMatch([brief.preferredStyle!], [other.metadata.style, ...other.metadata.tags]));
      if (!directStyle && conflictingStyle && !override.conceptId) {
        diagnostic.exclusion = 'style';
        continue;
      }
      const style = brief.preferredStyle ? Number(directStyle)
        : rawText && Object.values(metadata?.keywords ?? {}).flat().some((term) => includesCommercialTerm(rawText, term)) ? 1 : undefined;
      const colorMatch = brief.preferredColors.length && metadata?.colors.length ? Number(lexicalMatch(brief.preferredColors, metadata.colors)) : undefined;
      const factors = {
        service: metadata?.category === primary ? 1 : 0.75,
        output: 1,
        ...(style === undefined ? {} : { style }),
        ...(materials.length ? { materials: supported.length ? 1 : 0.5 } : colorMatch === undefined ? {} : { materials: colorMatch }),
        ...(brief.businessActivity && metadata?.activities.length ? { activity: Number(lexicalMatch([brief.businessActivity], metadata.activities)) } : {}),
        priority: (metadata?.priority ?? 50) / 100,
      };
      const used = Object.entries(factors) as Array<[keyof typeof configuration.weights, number]>;
      const weight = used.reduce((total, [key]) => total + configuration.weights[key], 0);
      const score = weight ? Math.round(10000 * used.reduce((total, [key, value]) => total + value * configuration.weights[key], 0) / weight) / 100 : 0;
      diagnostic.score = score;
      diagnostic.factors = factors;
      eligible.push({ concept, version, score });
    }
  }
  const stable = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  eligible.sort((a, b) => b.score - a.score || stable(a.concept.slug ?? a.concept.name, b.concept.slug ?? b.concept.name) || stable(a.concept.id, b.concept.id));
  decision.candidates.sort((a, b) => stable(a.conceptId, b.conceptId));
  const chosenStyles = new Set<string>();
  const selected: Array<{ concept: ConceptRec; version: ConceptVersionRec }> = [];
  const limit = override.conceptId ? 1 : requestedCount ?? (legacy && !override.service ? eligible.length : Math.min(configuration.defaultCount, configuration.maxCount));
  for (const candidate of eligible) {
    if (selected.length >= limit) {
      const diagnostic = decision.candidates.find((entry) => entry.conceptId === candidate.concept.id);
      if (diagnostic) diagnostic.exclusion = 'selection_limit';
      continue;
    }
    const style = normalizeCommercialText(candidate.concept.metadata?.style || candidate.concept.name);
    if (!legacy && chosenStyles.has(style)) {
      const diagnostic = decision.candidates.find((entry) => entry.conceptId === candidate.concept.id);
      if (diagnostic) diagnostic.exclusion = 'duplicate_style';
      continue;
    }
    chosenStyles.add(style);
    selected.push({ concept: candidate.concept, version: candidate.version });
  }
  if (selected.length === 0 && fallback && !override.conceptId) {
    decision.fallbackUsed = true;
    selected.push(fallback);
  }
  decision.selected = selected.map(({ concept }) => concept.id);
  return { selected, decision };
}
