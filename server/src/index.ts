import { createServer } from 'node:http';
import { createRequestHandler } from './app.ts';
import { loadConfig } from './config.ts';
import { warmupInnertube } from './lib/innertube.ts';

const config = loadConfig();
const handler = createRequestHandler(config);

const server = createServer((req, res) => {
  void handler(req, res);
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(config.port, config.host, () => {
  console.log(
    `[intent-server] listening on http://${config.host}:${config.port}`,
  );
  // Pre-warm Innertube session asynchronously so first user request is fast
  void warmupInnertube(config.youtubeCookie).catch((err: unknown) => {
    console.error('[intent-server] warmup failed:', err);
  });
});

function shutdown(signal: string): void {
  console.log(`[intent-server] received ${signal}, shutting down...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
