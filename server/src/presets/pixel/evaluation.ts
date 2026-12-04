import { DEFAULT_ROUTING, SERVICES, fallbackBrief, resolveFromTexts, type CommercialDesignBrief, type OutputMode, type ServiceCategory } from '../../shared';
import { routeConcepts, type Candidate } from '../../core/concept-router';
import { presentationRequirements } from '../../core/batch-plan';
import { snapshotConcept } from '../../core/concept-router';
import { PIXEL_PRESETS } from './index';

interface EvaluationCase {
  text: string;
  service: ServiceCategory;
  mode?: OutputMode;
  ratio?: string;
  clarify?: boolean;
  brief?: Partial<CommercialDesignBrief>;
  exclude?: 'disabled' | 'unpublished';
  expectedSlug?: string;
}

export const EVALUATION_CASES: EvaluationCase[] = [
  ...PIXEL_PRESETS.flatMap((preset) => preset.evaluationInputs.map((text) => ({ text, service: preset.metadata.category! }))),
  { text: 'Bâche publicitaire pour ANIS PIÈCES AUTO, noir et jaune, 400 × 100 cm.', service: 'advertising_banner', mode: 'flat_design', ratio: '4:1', expectedSlug: 'automotive-advertising-banner',
    brief: { businessActivity: 'pièces auto', preferredColors: ['noir', 'jaune'], exactTexts: [{ value: 'ANIS PIÈCES AUTO', language: 'fr', role: 'brand' }] } },
  { text: 'Plaque Lamsa Luxe en plexiglas blanc avec miroir doré et LED.', service: 'commercial_plaque', mode: 'photorealistic_mockup', expectedSlug: 'luxury-gold-mirror-plaque', brief: { preferredMaterials: ['plexiglas', 'miroir doré', 'LED'] } },
  { text: 'نحب واجهة عصرية لمحل ملابس نسائية بالذهبي والخشب.', service: 'storefront', expectedSlug: 'wood-slats-integrated-led', brief: { preferredMaterials: ['خشب'], preferredColors: ['ذهبي'] } },
  { text: 'Nhab une plaque plexiglas avec LED', service: 'commercial_plaque', exclude: 'disabled' },
  { text: 'Enseigne lumineuse avec lettres en relief', service: 'illuminated_sign', exclude: 'unpublished' },
  { text: 'Large-format print at 100 × 50 cm or 80 × 120 cm', service: 'large_format_print', clarify: true },
  { text: 'Bâche publicitaire avec logo joint. Maquette à plat 2:1.', service: 'advertising_banner', mode: 'flat_design', ratio: '2:1', brief: { brandAssets: ['fixture-logo'] } },
  { text: 'حروف بارزة على الحائط الأبيض مع صورة التركيب', service: 'dimensional_lettering', mode: 'photorealistic_mockup', brief: { installationEnvironment: 'White wall photo' } },
  { text: 'I need something commercial. Can you show a design direction?', service: 'general' },
  { text: 'Flat artwork for a storefront sign', service: 'storefront', mode: 'flat_design' },
  { text: 'Technical preview for an Alucobond facade', service: 'alucobond', mode: 'technical_preview' },
  { text: 'Photo of my storefront. Keep glazing, entrance and camera angle.', service: 'storefront', brief: { installationEnvironment: 'Storefront photo, preserve openings and perspective' } },
];

export function evaluationCandidates(): Candidate[] {
  return PIXEL_PRESETS.map((preset, index) => {
    const id = (index + 1).toString(16).padStart(24, '0');
    const versionId = (index + 100).toString(16).padStart(24, '0');
    const timestamp = new Date(0);
    return {
      concept: { id, name: preset.name, description: preset.description, slug: preset.slug, metadata: preset.metadata, enabled: true, archived: false,
        publishedVersionId: versionId, latestVersionNumber: 1, quality: preset.quality, generationCount: 0, createdAt: timestamp, updatedAt: timestamp },
      version: { id: versionId, conceptId: id, number: 1, label: 'Fixture', prompt: preset.prompt, status: 'published',
        derivedFromVersionId: null, publishedAt: timestamp, createdBy: null, createdAt: timestamp, updatedAt: timestamp },
    };
  });
}

export function evaluateRouting() {
  const report = {
    cases: EVALUATION_CASES.length, classificationCorrect: 0, relevanceCorrect: 0, outputModeCorrect: 0, dimensionCorrect: 0,
    fallbackCount: 0, diversityFailures: 0, incorrectMatches: [] as Array<{ text: string; issues: string[] }>, errors: [] as string[],
    estimatedCostUsd: 0,
  };
  for (const example of EVALUATION_CASES) {
    try {
      const candidates = evaluationCandidates();
      const firstInCategory = candidates.find(({ concept }) => concept.metadata?.category === example.service);
      if (firstInCategory && example.exclude === 'disabled') firstInCategory.concept.enabled = false;
      if (firstInCategory && example.exclude === 'unpublished') firstInCategory.version = null;
      const brief = { ...fallbackBrief(example.text), ...example.brief };
      const { selected, decision } = routeConcepts(brief, candidates, DEFAULT_ROUTING, {}, example.text);
      const dimension = resolveFromTexts([{ inputId: 'fixture', text: example.text }], { defaultAspectRatio: SERVICES[example.service].ratio, missingPolicy: 'default' });
      const problems: string[] = [];
      if (decision.primaryService === example.service) report.classificationCorrect++;
      else problems.push(`classification=${decision.primaryService}`);
      const expectedMode = example.mode ?? SERVICES[example.service].mode;
      if (decision.outputMode === expectedMode) report.outputModeCorrect++;
      else problems.push(`output=${decision.outputMode}`);
      if (decision.fallbackUsed) report.fallbackCount++;
      const fallbackExpected = example.service === 'general' || (example.service === 'storefront' && expectedMode === 'flat_design');
      const relevant = selected.length > 0 && selected.length <= 3 && selected.every(({ concept }) =>
        concept.enabled && (!example.exclude || concept.id !== firstInCategory?.concept.id) &&
        (fallbackExpected ? concept.metadata?.category === 'general'
          : concept.metadata?.category === example.service || concept.metadata?.compatibleServices.includes(example.service)));
      if (relevant && (!example.expectedSlug || selected.some(({ concept }) => concept.slug === example.expectedSlug))) report.relevanceCorrect++;
      else problems.push(`selected=${selected.map(({ concept }) => concept.slug).join(',')}`);
      const styles = selected.map(({ concept }) => concept.metadata?.style);
      if (styles.length !== new Set(styles).size) {
        report.diversityFailures++;
        problems.push('duplicate creative style');
      }
      let actualRatio: string | null = null;
      if (dimension.status === 'resolved' && selected[0]) {
        const first = snapshotConcept(selected[0].concept, selected[0].version);
        actualRatio = presentationRequirements({ description: example.text, contentRequirements: [], constraints: [], visualReferences: [],
          warnings: [], missingRequirements: [], dimensions: dimension.dimensions }, decision.outputMode, decision.primaryService, first).dimensions.aspectRatio;
      }
      if (example.clarify ? dimension.status === 'needs_clarification'
        : dimension.status === 'resolved' && (!example.ratio || actualRatio === example.ratio)) report.dimensionCorrect++;
      else problems.push(`dimension=${actualRatio ?? dimension.status}`);
      if (problems.length) report.incorrectMatches.push({ text: example.text, issues: problems });
    } catch (error) {
      report.errors.push(`${example.text}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { ...report, classificationAccuracy: report.classificationCorrect / report.cases, conceptRelevance: report.relevanceCorrect / report.cases };
}
