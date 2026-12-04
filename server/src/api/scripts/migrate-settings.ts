import { parseArgs } from 'node:util';
import { loadConfig } from '../../config';
import { BotSettings, connectMongo, disconnectMongo } from '../../database';
import { botConfigSchema, DEFAULT_BOT_CONFIG, DEFAULT_GENERATION, DEFAULT_LIMITS, DEFAULT_ONBOARDING, limitsSchema } from '../../shared';

async function main() {
  const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' } } });
  if (values['dry-run'] && values.apply) throw new Error('Choose either --dry-run or --apply');
  try {
    await connectMongo(loadConfig().MONGODB_URI, { buildIndexes: false });
    const existing = await BotSettings.findOne({ key: 'global' }).lean();
    const defaults = { ...DEFAULT_BOT_CONFIG, ...DEFAULT_ONBOARDING, newUserPolicy: existing ? 'auto_approve' : 'invitation_only' };
    const limitDefaults = { ...DEFAULT_LIMITS, dailyGenerationQuota: existing ? 50 : DEFAULT_LIMITS.dailyGenerationQuota };
    for (const field of ['config', 'limits'] as const) {
      if (existing && existing[field] !== undefined && (!existing[field] || typeof existing[field] !== 'object' || Array.isArray(existing[field]))) {
        throw new Error('Unexpected stored ' + field + '. Inspect it before migrating.');
      }
    }
    const config = botConfigSchema.safeParse({ ...defaults, ...existing?.config });
    const limits = limitsSchema.safeParse({ ...limitDefaults, ...existing?.limits });
    if (!config.success || !limits.success) {
      const fields = [config, limits].flatMap((result) => result.success ? [] : result.error.issues.map((issue) => issue.path.join('.')));
      throw new Error('Invalid existing values in: ' + fields.join(', '));
    }
    const missing = [
      ...Object.keys(defaults).filter((field) => existing?.config?.[field] === undefined).map((field) => 'config.' + field),
      ...Object.keys(limitDefaults).filter((field) => existing?.limits?.[field] === undefined).map((field) => 'limits.' + field),
    ];
    if (values.apply) {
      if (!existing) {
        await BotSettings.updateOne({ key: 'global' }, { $setOnInsert: { config: defaults, limits: limitDefaults, generation: DEFAULT_GENERATION } }, { upsert: true });
      } else {
        for (const path of missing) {
          const [collection, field] = path.split('.') as ['config' | 'limits', string];
          const defaultsForPath: Record<string, unknown> = collection === 'config' ? defaults : limitDefaults;
          await BotSettings.updateOne({ _id: existing._id, [path]: { $exists: false } }, { $set: { [path]: defaultsForPath[field] } });
        }
      }
    }
    console.log(JSON.stringify({ mode: values.apply ? 'apply' : 'dry-run', registrationPolicy: config.data.newUserPolicy, dailyGenerationQuota: limits.data.dailyGenerationQuota, missing }, null, 2));
  } finally {
    await disconnectMongo();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
