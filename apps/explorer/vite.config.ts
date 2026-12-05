import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {
  defaultClientConditions,
  defaultServerConditions,
  defineConfig,
  isRunnableDevEnvironment,
} from 'vite';

// The workspace packages resolve to their source, in the page and in the API,
// so the explorer runs without a build, as the CLI does.
const SOURCE_CONDITION = '@agent-backlog/source';

type BacklogApi = typeof import('./src/server/backlog-api.ts');

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/explorer',
  resolve: { conditions: [SOURCE_CONDITION, ...defaultClientConditions] },
  ssr: {
    resolve: { conditions: [SOURCE_CONDITION, ...defaultServerConditions] },
  },
  plugins: [
    {
      name: 'agent-backlog-api',
      apply: 'serve',
      // Nx runs this config while it builds the project graph, so the API and
      // the SQLite store it opens load when the dev server starts, through
      // Vite's SSR module runner, not when the config loads (#7244).
      async configureServer(server) {
        const ssr = server.environments.ssr;
        if (!isRunnableDevEnvironment(ssr)) {
          throw new Error('The backlog API needs a runnable SSR environment.');
        }
        const { serveBacklogApi } = await ssr.runner.import<BacklogApi>(
          '/src/server/backlog-api.ts',
        );
        await serveBacklogApi(server);
      },
    },
    react(),
    tailwindcss(),
  ],
  server: {
    port: Number(process.env.PORT) || 4741,
    host: '127.0.0.1',
  },
});
