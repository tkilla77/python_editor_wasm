// vite.config.h5p.js
// Produces the IIFE bundle for the H5P library package.
// Run with: npm run build:h5p
// Output: h5p/H5P.BottomExercise-1.0/scripts/bottom-exercise.iife.js
import { resolve } from 'path'
import { defineConfig } from 'vite'
import { workerSourcePlugin } from './vite-worker-source.js'

export default defineConfig({
    publicDir: false,
    define: {
        // Polyfill import.meta.url for IIFE. H5P evals scripts into an
        // about:blank iframe so location.href is invalid at module init time;
        // filter for http(s) before using it to avoid URL() throwing.
        // OAuth is unused in H5P context so the fallback placeholder is fine.
        'import.meta.url': '(document.currentScript?.src || (/^https?:/.test(location.href) ? location.href : "http://localhost/"))',
    },
    plugins: [workerSourcePlugin('src/pyodide-worker.ts')],
    build: {
        outDir: 'h5p/H5P.BottomExercise-1.0/scripts',
        emptyOutDir: false,
        lib: {
            entry: resolve(import.meta.dirname, 'src/exercise.ts'),
            name: 'BottomExercise',
            formats: ['iife'],
            fileName: () => 'bottom-exercise.iife.js',
        },
        rollupOptions: {
            // Everything bundled — H5P iframe has no external module loader
            external: [],
            output: {
                // One self-contained file: the LMS serves no other chunks.
                codeSplitting: false,
                // Guard against double-execution (H5P may run the script in
                // multiple instances or Lumi may reuse a frame). Makes all
                // customElements.define() calls idempotent.
                banner: `(function(){var _d=customElements.define.bind(customElements);customElements.define=function(n,c,o){if(!customElements.get(n))_d(n,c,o);};})();`,
            },
        },
    },
})
