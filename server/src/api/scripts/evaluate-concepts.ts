import { parseArgs } from 'node:util';
import { evaluateRouting } from '../../presets/pixel/evaluation';

parseArgs({ options: { 'routing-only': { type: 'boolean' } } });
const report = evaluateRouting();
console.log(JSON.stringify(report, null, 2));
console.error(`${report.cases} cases · ${report.classificationCorrect} classified · ${report.relevanceCorrect} relevant · ${report.outputModeCorrect} modes · ${report.dimensionCorrect} dimension checks · ${report.incorrectMatches.length} mismatches`);
if (report.incorrectMatches.length || report.errors.length) process.exitCode = 1;
