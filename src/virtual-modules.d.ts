declare module 'virtual:pyodide-worker-source' {
    /** The Python worker as one self-contained ES module (see vite.config.js). */
    const source: string;
    export default source;
}
