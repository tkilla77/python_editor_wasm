import workerSource from 'virtual:pyodide-worker-source';

const WORKER_URL = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(workerSource);

/**
 * Starts the Python worker from a data: URL. Browsers give such a worker an
 * opaque origin (a blob: worker would get the page's origin), so Python's
 * requests carry no cookies of the embedding site, it can't read that site's
 * pages or storage, and fetches need CORS like any cross-origin request.
 */
export function createPythonWorker(): Worker {
    return new Worker(WORKER_URL, { type: 'module', name: 'bottom-python' });
}
