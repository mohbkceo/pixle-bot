import { parseArgs } from 'node:util';
import { seedPresets, validatePresets } from '../../core/preset-management';
import { PIXEL_PRESETS } from '../../presets/pixel';
import { failScript, withConceptStore } from './concept-script-runtime';

async function main() {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, publish: { type: 'boolean' }, enable: { type: 'boolean' } } });
  if (values['dry-run'] && values.apply) throw new Error('Choose either --dry-run or --apply');
  if ((values.publish || values.enable) && !values.apply) throw new Error('--publish and --enable require --apply');
  if (values.enable && !values.publish) throw new Error('--enable requires --publish');
  validatePresets();
  if (!values.apply) {
    console.log(JSON.stringify({ dryRun: true, count: PIXEL_PRESETS.length, presets: PIXEL_PRESETS.map(({ slug, revision, metadata }) => ({ slug, revision, category: metadata.category })) }, null, 2));
    return;
  }
  const result = await withConceptStore(true, (store, service) => seedPresets(store, service, { publish: !!values.publish, enable: !!values.enable }));
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
}
main().catch(failScript);
