import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(root, 'data'));
// Local-only by default: in production Caddy sits in front and adds HTTPS.
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);

const server = await createApp({ dataDir });
server.listen(port, host, async () => {
  console.log(`JustWrite on http://${host}:${port} (data in ${dataDir})`);
  if ((await server.auth.userCount()) === 0) {
    console.log('No users yet. Create one with:  npm run add-user -- <username>');
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
