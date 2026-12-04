// vite-worker-source.js
import { resolve } from 'path'
import { build } from 'vite'

/**
 * Vite plugin: `import source from 'virtual:pyodide-worker-source'` gives the
 * Python worker as ONE self-contained ES module, as a string. The editor starts
 * it from a data: URL, which gives it an opaque origin (see src/python-worker.ts),
 * so the bundle must not import other chunks:
 * - ESM, because Pyodide 314+ refuses classic workers;
 * - codeSplitting: false, because a data: URL has no base path for chunk imports.
 */
export function workerSourcePlugin(entry) {
    const VIRTUAL = 'virtual:pyodide-worker-source';
    const RESOLVED = '\0' + VIRTUAL;
    let minify = false;
    return {
        name: 'pyodide-worker-source',
        configResolved(config) { minify = config.command === 'build'; },
        resolveId(id) { return id === VIRTUAL ? RESOLVED : undefined; },
        async load(id) {
            if (id !== RESOLVED) return;
            const result = await build({
                configFile: false,
                logLevel: 'warn',
                build: {
                    write: false,
                    minify,
                    lib: { entry: resolve(import.meta.dirname, entry), formats: ['es'], fileName: () => 'worker.js' },
                    rollupOptions: {
                        output: { codeSplitting: false },
                        external: [
                            'node-fetch', 'node:crypto', 'node:url', 'node:fs', 'node:fs/promises',
                            'node:vm', 'node:path', 'node:child_process',
                        ],
                    },
                },
            });
            const chunk = (Array.isArray(result) ? result[0] : result).output.find(o => o.type === 'chunk');
            for (const m of chunk.moduleIds ?? []) if (!m.startsWith('\0')) this.addWatchFile(m);
            return `export default ${JSON.stringify(chunk.code)};`;
        },
    };
}
