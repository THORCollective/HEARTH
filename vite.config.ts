import { defineConfig, type Plugin } from 'vite';
import { basename, resolve } from 'path';
import { readFileSync } from 'fs';
import { assertWhole, buildContextGraph } from './src/lib/context-graph';
import { computeSiteStats } from './src/lib/site-stats';
import { HEADER_SLOT, renderSiteHeader } from './src/lib/site-header';

const publicJson = (name: string) =>
  JSON.parse(readFileSync(resolve(__dirname, 'public', name), 'utf8'));

// Serves JSON worked out from the files in public/. Built into dist/ on
// `vite build`, which runs on every push to main, so a merged hunt is in it;
// computed per request by the dev server so edits show up without a restart.
function derivedJson(fileName: string, compute: () => unknown): Plugin {
  return {
    name: `hearth-${fileName}`,
    configureServer(server) {
      server.middlewares.use(`/${fileName}`, (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(compute()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName, source: JSON.stringify(compute()) });
    },
  };
}

// The site-wide headline counts, so every page shows the same numbers.
const siteStats = () =>
  derivedJson('site-stats.json', () =>
    computeSiteStats(publicJson('hunts-data.json'), publicJson('mitre-matrix.json')),
  );

// The Context Graph: the whole library joined to ATT&CK's actors and campaigns.
const contextGraph = () =>
  derivedJson('context-graph.json', () =>
    assertWhole(buildContextGraph({
      hunts: publicJson('hunts-data.json'),
      matrix: publicJson('mitre-matrix.json'),
      actorGraph: publicJson('context-graph-data.json'),
      mentions: publicJson('actor-mentions.json').mentions,
      sources: publicJson('datasource-mapping.json').categories,
    })),
  );

// Writes the one top bar (src/lib/site-header.ts) into every page, with its
// stylesheet and script. It is in the HTML the browser gets, so it doesn't pop
// in after the page. A page without the slot fails the build.
function siteHeader(): Plugin {
  return {
    name: 'hearth-site-header',
    transformIndexHtml: {
      order: 'pre',
      handler(html, { path }) {
        const page = basename(path);
        if (html.split(HEADER_SLOT).length !== 2) {
          throw new Error(`${page} needs ${HEADER_SLOT} exactly once, where the top bar goes`);
        }
        return {
          html: html.replace(HEADER_SLOT, () => renderSiteHeader(page)),
          tags: [
            { tag: 'link', attrs: { rel: 'stylesheet', href: '/src/styles/site-header.css' }, injectTo: 'head' },
            { tag: 'script', attrs: { type: 'module', src: '/src/site-header.ts' }, injectTo: 'head' },
          ],
        };
      },
    },
  };
}

export default defineConfig({
  root: '.',
  plugins: [siteStats(), contextGraph(), siteHeader()],
  publicDir: 'public',

  build: {
    outDir: 'dist',
    emptyOutDir: true,

    // Multi-page app
    rollupOptions: {
      input: {
        home: resolve(__dirname, 'home.html'),
        main: resolve(__dirname, 'index.html'),
        submit: resolve(__dirname, 'submit.html'),
        actors: resolve(__dirname, 'actors.html'),
        coverage: resolve(__dirname, 'coverage.html'),
        coverage_heatmap: resolve(__dirname, 'coverage-heatmap.html'),
        digest: resolve(__dirname, 'digest.html'),
        coverage_map: resolve(__dirname, 'graph.html'),
        context_graph: resolve(__dirname, 'context-graph.html'),
      },
    },

    // Output configuration
    assetsDir: 'assets',

    // Source maps for debugging
    sourcemap: false, // Disable in production for smaller bundle
  },

  server: {
    port: 3000,
    host: '0.0.0.0', // Allow access from external devices (mobile)
    open: false, // Don't auto-open browser on server

    // Proxy API requests if needed in future
    // proxy: {
    //   '/api': 'http://localhost:8000'
    // }
  },

  // Optimizations
  optimizeDeps: {
    include: [], // Add dependencies to pre-bundle if needed
  },
});
