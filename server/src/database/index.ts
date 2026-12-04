import mongoose from 'mongoose';
import { ALL_MODELS } from './models';

export * from './models';
export * from './mongo-store';
export * from './crypto';

/** Connects and builds indexes (uniqueness constraints are part of the correctness model). */
export async function connectMongo(uri: string, options: { buildIndexes: boolean } = { buildIndexes: true }): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, maxPoolSize: 20, autoIndex: options.buildIndexes, autoCreate: options.buildIndexes });
  if (options.buildIndexes) await Promise.all(ALL_MODELS.map((m) => (m as unknown as mongoose.Model<unknown>).createIndexes()));
  return conn;
}

export async function mongoPing(): Promise<boolean> {
  try {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
    await mongoose.connection.db.admin().ping();
    return true;
  } catch {
    return false;
  }
}

/** Production requires a writable transaction-capable deployment for atomic publication. */
export async function mongoReady(): Promise<boolean> {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
  try {
    const topology = await mongoose.connection.db.admin().command({ hello: 1 }, { timeoutMS: 3000, readPreference: 'primary' });
    return topology.msg === 'isdbgrid' || (typeof topology.setName === 'string' && topology.isWritablePrimary === true);
  } catch {
    return false;
  }
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}
