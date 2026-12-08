import express from 'express';
import { createRequestHandler } from './app.ts';
import { loadConfig } from './config.ts';
import { warmupInnertube } from './lib/innertube.ts';

const config = loadConfig();
const app = express();
app.disable('x-powered-by');
app.use(createRequestHandler(config));

export default app;

if (!process.env.VERCEL) {
  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[intent-server] listening on http://${config.host}:${config.port}`,
    );
    // Pre-warm Innertube so the first local request can reuse its session.
    void warmupInnertube(config.youtubeCookie).catch((err: unknown) => {
      console.error('[intent-server] warmup failed:', err);
    });
  });

  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  function shutdown(signal: string): void {
    console.log(`[intent-server] received ${signal}, shutting down...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
