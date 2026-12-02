import { createRuntime } from '../infra';
import { createApp } from './app';

async function main() {
  const rt = await createRuntime('api');
  const app = createApp(rt);
  const server = app.listen({ port: rt.config.PORT, host: '::', ipv6Only: false }, () => {
    rt.log.info({ port: rt.config.PORT }, 'api listening');
  });

  const shutdown = async (signal: string) => {
    rt.log.info({ signal }, 'shutting down');
    server.close();
    await rt.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
