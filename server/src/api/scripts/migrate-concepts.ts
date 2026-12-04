import { parseArgs } from 'node:util';
import { migrateConcepts } from '../../core/preset-management';
import { failScript, withConceptStore } from './concept-script-runtime';

async function main() {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' } } });
  if (values['dry-run'] && values.apply) throw new Error('Choose either --dry-run or --apply');
  console.log(JSON.stringify(await withConceptStore(!!values.apply, (store) => migrateConcepts(store, !!values.apply)), null, 2));
}
main().catch(failScript);
