import { OpenAiProvider } from './providers/openai';
import type { AiProvider, ProviderConfigInput } from './types';
import { ProviderError } from './types';

export * from './types';
export * from './sizing';
export * from './postprocess';
export { OpenAiProvider, openAiImageCapabilities } from './providers/openai';

export type ProviderFactory = (cfg: ProviderConfigInput) => AiProvider;

/** Production factory: builds only the real AI integrations configured in AI Control. */
export function createProviderFactory(): ProviderFactory {
  return (cfg) => {
    if (cfg.type === 'openai') return new OpenAiProvider(cfg);
    throw new ProviderError('unsupported', `Unknown provider type "${cfg.type}"`, { retryable: false });
  };
}
