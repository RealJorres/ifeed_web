import { env } from './config/env.ts';
import { logger } from './config/logger.ts';
import { createApp } from './app.ts';
import { connectDb, disconnectDb } from './db.ts';
import { startSweeper } from './jobs/sweeper.ts';
import { backfillDeviceDefaults } from './modules/devices/service.ts';

try {
  await connectDb(env.MONGODB_URI);
  await backfillDeviceDefaults();
} catch (err) {
  logger.fatal({ err }, 'could not connect to MongoDB; check MONGODB_URI and Atlas network access');
  process.exit(1);
}

const server = createApp().listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'iFEED server listening');
});
const stopSweeper = startSweeper(logger);

function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  stopSweeper();
  server.close(() => {
    disconnectDb().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
