import { defineConfig, type Plugin } from 'vite';
import { basename, resolve } from 'path';
import { readFileSync } from 'fs';
import { assertWhole, buildContextGraph } from './src/lib/context-graph';
import { computeSiteStats } from './src/lib/site-stats';
import { FEATURED_SLOT, pickFeaturedHunt, renderFeaturedHunt } from './src/lib/featured-hunt';
import { fillFacts, hasFacts, pageFacts } from './src/lib/page-facts';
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

// Fills in what the pages used to have typed into them and nobody kept current:
// {{ numbers }} (src/lib/page-facts.ts) and the home page's Hunt of the week
// (src/lib/featured-hunt.ts).
function currentContent(): Plugin {
  return {
    name: 'hearth-current-content',
    transformIndexHtml: {
      order: 'pre',
      handler(html, { path }) {
        const page = basename(path);
        if (page === 'home.html') html = fillFeaturedHunt(html);
        if (!hasFacts(html)) return html;
        return fillFacts(html, pageFacts({
          hunts: publicJson('hunts-data.json'),
          matrix: publicJson('mitre-matrix.json'),
          actorGraph: publicJson('context-graph-data.json'),
          mentions: publicJson('actor-mentions.json'),
          sources: publicJson('datasource-mapping.json'),
        }), page);
      },
    },
  };
}

function fillFeaturedHunt(html: string): string {
  if (html.split(FEATURED_SLOT).length !== 2) throw new Error(`home.html needs ${FEATURED_SLOT} exactly once`);
  const pick = pickFeaturedHunt(publicJson('hunts-data.json'));
  if (!pick) throw new Error('No hunt has a tested rule, so there is no Hunt of the week');
  const names = new Map<string, string>(
    publicJson('datasource-mapping.json').categories.map((c: { id: string; name: string }) => [c.id, c.name]),
  );
  const rule = readFileSync(resolve(__dirname, pick.hunt.validation!.rule!), 'utf8');
  const sources = (pick.hunt.data_source_categories ?? []).map((id) => names.get(id) ?? id);
  return html.replace(FEATURED_SLOT, () => renderFeaturedHunt(pick, rule, sources));
}

export default defineConfig({
  root: '.',
  plugins: [siteStats(), contextGraph(), currentContent(), siteHeader()],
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
