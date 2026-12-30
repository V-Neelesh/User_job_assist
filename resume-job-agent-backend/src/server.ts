import { env } from './config/env.ts';
import app from './app.ts';
import { getDatabaseStatus, initDatabase } from './db/database.ts';

async function startServer(): Promise<void> {
  const connected = await initDatabase();
  const dbStatus = getDatabaseStatus();

  if (connected) {
    console.log(
      `MySQL connected (${dbStatus.host}:${dbStatus.port}/${dbStatus.database})`,
    );
  } else {
    console.warn(
      `MySQL unavailable (${dbStatus.lastError}); using local JSON fallback storage.`,
    );
  }

  app.listen(env.port, () => {
    console.log(`Server listening on port ${env.port}`);
  });
}

startServer().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
