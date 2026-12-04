import { loadConfig } from '../../config';
import { ConceptService, systemClock } from '../../core';
import { connectMongo, disconnectMongo, MongoStore, SecretBox } from '../../database';

export async function withConceptStore<T>(apply: boolean, run: (store: MongoStore, service: ConceptService) => Promise<T>) {
  const config = loadConfig();
  try {
    await connectMongo(config.MONGODB_URI, { buildIndexes: apply });
    const store = new MongoStore(new SecretBox(config.CREDENTIALS_ENCRYPTION_KEY));
    return await run(store, new ConceptService(store, systemClock));
  } finally {
    await disconnectMongo();
  }
}

export function failScript(error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
