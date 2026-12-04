import { PYODIDE_CDN_URL } from './pyodide-version.js';

export interface TestResult {
    passed: boolean;
    test: string;
    message?: string | null;
}

export interface TestReport {
    passed: boolean;
    results: TestResult[];
    energy?: number;
}

/** countEnergy: install the line-counting trace (slows execution).
 *  lineOffset: lines prepended before the user's code (not counted as energy).
 *  filename: compile filename; anything other than '<exec>' is not counted. */
export type RunOptions = {
    countEnergy?: boolean;
    lineOffset?: number;
    filename?: string;
    /** Stepped runs: 'wait' pauses on the first line, 'free' runs until a breakpoint. */
    stepStart?: 'wait' | 'free';
    breakpoints?: number[];
    /** Run via runPythonAsync even without awaits, so library code can block with run_sync. */
    async?: boolean;
};

/** Called with the running line (worker numbering) when a library reports progress. */
export type LineCallback = (line: number) => void;

export type StepUpdateCallback = (line: number, locals: Record<string, string>, energy: number) => void;

export type RuntimeCallbacks = {
    onLog: (data: string) => void;
    /** Called for worker-level errors not tied to a specific run. */
    onError: (data: string) => void;
    onReady: () => void;
};

/**
 * Manages the Pyodide web worker lifecycle: spawning, messaging, interrupt
 * handling, and run timeouts. Has no UI dependencies and can be tested or
 * replaced independently of the Lit component.
 */
export class PyodideRuntime {
    private worker?: Worker;
    private ready?: Promise<void>;
    private _readyReject?: (err: Error) => void;
    private runIdCounter = 1;
    private pendingRuns = new Map<number, {
        resolve: (value?: any) => void;
        reject: (e: Error) => void;
        timeout: ReturnType<typeof setTimeout> | undefined;
        onStdout: (data: string) => void;
        onEnergy?: (energy: number) => void;
        onStepUpdate?: StepUpdateCallback;
        onStepDone?: () => void;
        onLine?: LineCallback;
        editorId: string;
    }>();
    /** Per editor: answers input() for that editor's runs (null = cancelled). */
    private inputHandlers = new Map<string, (prompt: string) => Promise<string | null>>();
    private interruptBuffer?: Uint8Array;
    /** True when the browser supports JSPI, which stepping needs. Known once ready. */
    canStep = false;
    private _queue: Promise<void|TestReport> = Promise.resolve();
    private _fitCallback?: (bounds: { minX: number; minY: number; maxX: number; maxY: number } | null) => void;

    constructor(
        private readonly callbacks: RuntimeCallbacks,
        private readonly workerFactory: () => Worker,
        private readonly indexURL = PYODIDE_CDN_URL,
        timeoutMs?: number,
        readonly editorId: string = crypto.randomUUID(),
    ) {
        this.RUN_TIMEOUT_MS = timeoutMs ?? 30_000;
    }

    private readonly RUN_TIMEOUT_MS: number;

    /** Spawn the worker. Call once after construction. */
    start(): void {
        this.ready = this.spawnWorker();
    }

    /** Run Python code. Resolves on success, rejects on error or timeout. */
    async run(
        code: string,
        onStdout: (data: string) => void,
        extraFiles?: { name: string; code: string }[],
        onEnergy?: (energy: number) => void,
        onStepUpdate?: StepUpdateCallback,
        opts?: RunOptions,
        onLine?: LineCallback,
    ): Promise<void> {
        return this.runAs(code, onStdout, this.editorId, undefined, extraFiles, onEnergy, onStepUpdate, opts, onLine);
    }

    runAs(
        code: string,
        onStdout: (data: string) => void,
        editorId: string,
        timeoutMs?: number,
        extraFiles?: { name: string; code: string }[],
        onEnergy?: (energy: number) => void,
        onStepUpdate?: StepUpdateCallback,
        opts?: RunOptions,
        onLine?: LineCallback,
    ): Promise<void> {
        // Stepped runs are paced by the user (who can press Stop), so they never time out.
        const tms = onStepUpdate ? Infinity : timeoutMs ?? this.RUN_TIMEOUT_MS;
        const doRun = async () => {
            await this.ready;
            const runId = this.runIdCounter++;
            return new Promise<void>((resolve, reject) => {
                const timeout = tms === Infinity ? undefined : setTimeout(() => {
                    const secs = (tms / 1000).toFixed(0);
                    this.pendingRuns.delete(runId);
                    this.terminateAndRespawn();
                    reject(new Error(`Execution timed out after ${secs}s`));
                }, tms);
                this.pendingRuns.set(runId, { resolve, reject, timeout, onStdout, onEnergy, onStepUpdate, onLine, editorId });
                this.worker?.postMessage({ type: 'run', code, runId, editorId, extraFiles, step: !!onStepUpdate, ...opts });
            });
        };
        const result = this._queue.then(doRun);
        this._queue = result.catch(() => {});
        return result;
    }

    /**
     * Run user code, then run test assertions in the same Python namespace.
     * Resolves with a structured TestReport. Rejects if user code errors.
     */
    runWithTests(code: string, tests: string, readyCode: string, onStdout: (data: string) => void, extraFiles?: { name: string; code: string }[], opts?: RunOptions, onStepUpdate?: StepUpdateCallback, onStepDone?: () => void, onLine?: LineCallback): Promise<TestReport> {
        return this.runWithTestsAs(code, tests, readyCode, onStdout, this.editorId, undefined, extraFiles, opts, onStepUpdate, onStepDone, onLine);
    }

    /** onStepUpdate steps through the user's code only; onStepDone fires before the tests start. */
    runWithTestsAs(code: string, tests: string, readyCode: string, onStdout: (data: string) => void, editorId: string, timeoutMs?: number, extraFiles?: { name: string; code: string }[], opts?: RunOptions, onStepUpdate?: StepUpdateCallback, onStepDone?: () => void, onLine?: LineCallback): Promise<TestReport> {
        // Stepped runs are paced by the user (who can press Stop), so they never time out.
        const tms = onStepUpdate ? Infinity : timeoutMs ?? this.RUN_TIMEOUT_MS;
        const doRun = async (): Promise<TestReport> => {
            await this.ready;
            const runId = this.runIdCounter++;
            return new Promise<TestReport>((resolve, reject) => {
                const timeout = tms === Infinity ? undefined : setTimeout(() => {
                    const secs = (tms / 1000).toFixed(0);
                    this.pendingRuns.delete(runId);
                    this.terminateAndRespawn();
                    reject(new Error(`Execution timed out after ${secs}s`));
                }, tms);
                this.pendingRuns.set(runId, { resolve, reject, timeout, onStdout, onStepUpdate, onStepDone, onLine, editorId });
                this.worker?.postMessage({ type: 'runWithTests', code, tests, readyCode, runId, editorId, extraFiles, step: !!onStepUpdate, ...opts });
            });
        };
        const result = this._queue.then(doRun);
        this._queue = result.catch(() => {});
        return result;
    }

    /** Unpack a zip into the virtual filesystem. Resolves with its text files. */
    async loadZip(url: string): Promise<{ name: string; code: string }[]> {
        await this.ready;
        const worker = this.worker;
        if (!worker) return [];
        return new Promise(resolve => {
            const onMsg = (ev: MessageEvent) => {
                if (ev.data?.type === 'zipLoaded' && ev.data.url === new URL(url, document.baseURI).href) {
                    worker.removeEventListener('message', onMsg as any);
                    resolve(ev.data.files ?? []);
                }
            };
            worker.addEventListener('message', onMsg as any);
            // The worker is started from a data: URL, so it has no base URL of its own.
            worker.postMessage({ type: 'loadZip', url: new URL(url, document.baseURI).href });
        });
    }

    /** Transfer an OffscreenCanvas to the worker for use with pyodide.canvas. */
    async setCanvas(canvas: OffscreenCanvas): Promise<void> {
        return this.setCanvasFor(canvas, this.editorId);
    }

    async setCanvasFor(canvas: OffscreenCanvas, editorId: string): Promise<void> {
        await this.ready;
        this.worker?.postMessage({ type: 'setCanvas', canvas, editorId }, [canvas]);
    }

    /** Clear the canvas. */
    clearCanvas(): void { this.clearCanvasFor(this.editorId); }
    clearCanvasFor(editorId: string): void {
        this.worker?.postMessage({ type: 'clearCanvas', editorId });
    }

    /** Scan the canvas for non-blank pixels and return the bounding box, or null if blank. */
    requestFit(callback: (bounds: { minX: number; minY: number; maxX: number; maxY: number } | null) => void): void {
        this.requestFitFor(callback, this.editorId);
    }

    requestFitFor(callback: (bounds: { minX: number; minY: number; maxX: number; maxY: number } | null) => void, editorId: string): void {
        this._fitCallback = callback;
        this.worker?.postMessage({ type: 'requestFit', editorId });
    }

    /** Sample a single canvas pixel. Resolves with {r,g,b,a}. */
    samplePixel(x: number, y: number): Promise<{ r: number; g: number; b: number; a: number }> {
        return this.samplePixelFor(x, y, this.editorId);
    }

    samplePixelFor(x: number, y: number, editorId: string): Promise<{ r: number; g: number; b: number; a: number }> {
        return new Promise(resolve => {
            const onMsg = (ev: MessageEvent) => {
                if (ev.data?.type === 'pixelSample') {
                    this.worker?.removeEventListener('message', onMsg as any);
                    resolve(ev.data);
                }
            };
            this.worker?.addEventListener('message', onMsg as any);
            this.worker?.postMessage({ type: 'samplePixel', x, y, editorId });
        });
    }

    /** Run the highlighted line, then pause again. */
    step(): void { this._stepCommand('step'); }
    /** Run at full speed until paused. */
    stepContinue(): void { this._stepCommand('free'); }
    /** Pause a full-speed run at the next line. */
    stepPause(): void { this._stepCommand('pause'); }
    /** End a stepped run with KeyboardInterrupt. */
    stepAbort(): void { this._stepCommand('abort'); }

    setInputHandler(editorId: string, handler: (prompt: string) => Promise<string | null>): void {
        this.inputHandlers.set(editorId, handler);
    }

    /** Update breakpoints of the running program. */
    setBreakpoints(lines: number[]): void {
        this.worker?.postMessage({ type: 'setBreakpoints', lines });
    }

    private _stepCommand(cmd: 'step' | 'free' | 'pause' | 'abort') {
        this.worker?.postMessage({ type: 'stepCommand', cmd });
    }

    /** Interrupt a running execution. Falls back to worker termination. */
    interrupt(): void {
        this.callbacks.onLog('Interrupt requested.');
        if (!this.worker) {
            this.callbacks.onLog('No worker to interrupt.');
            return;
        }
        if (this.interruptBuffer) {
            try {
                this.callbacks.onLog('Sending SIGINT via interrupt buffer');
                this.interruptBuffer[0] = 2; // SIGINT
                setTimeout(() => {
                    if (this.pendingRuns.size > 0) {
                        this.callbacks.onLog('Interrupt did not stop execution — terminating worker.');
                        this.terminateAndRespawn();
                    }
                }, 1500);
                return;
            } catch (e) {
                this.callbacks.onLog('Failed to use interrupt buffer: ' + String(e));
            }
        }
        this.callbacks.onLog('Attempting fallback interrupt via worker message.');
        const workerRef = this.worker;
        const ackPromise = new Promise<void>((resolve) => {
            const onMsg = (ev: MessageEvent) => {
                const msg = ev.data as any;
                if (msg.type === 'interrupted' || msg.type === 'interrupt-unavailable' || msg.type === 'error') {
                    workerRef.removeEventListener('message', onMsg as any);
                    resolve();
                }
            };
            workerRef.addEventListener('message', onMsg as any);
            try { workerRef.postMessage({ type: 'interrupt' }); } catch { resolve(); }
            setTimeout(() => { workerRef.removeEventListener('message', onMsg as any); resolve(); }, 500);
        });
        ackPromise.then(() => {
            this.callbacks.onLog('Fallback interrupt finished — ensuring clean state by respawning worker.');
            this.terminateAndRespawn();
        });
    }

    /** Terminate the worker and reject any pending runs. */
    terminate(): void {
        // Reject a pending spawnWorker() so any doRun() awaiting this.ready
        // fails fast rather than hanging forever.
        if (this._readyReject) {
            this._readyReject(new Error('Worker terminated'));
            this._readyReject = undefined;
        }
        if (this.worker) {
            try { this.worker.terminate(); } catch { }
            this.worker = undefined;
        }
        for (const run of this.pendingRuns.values()) {
            clearTimeout(run.timeout);
            run.reject(new Error('Worker terminated'));
        }
        this.pendingRuns.clear();
        this._queue = Promise.resolve();
    }

    private async spawnWorker(): Promise<void> {
        if (this.worker) return;
        this.worker = this.workerFactory();
        this.worker.onmessage = (ev: MessageEvent) => this.handleMessage(ev.data);
        this.worker.onerror = (ev: ErrorEvent) => {
            const msg = `Worker failed to load: ${ev.message} (${ev.filename}:${ev.lineno})`;
            console.error('[bottom-editor]', msg);
            this.callbacks.onError(msg);
        };
        this.worker.postMessage({ type: 'init', baseURL: import.meta.url, indexURL: this.indexURL });
        await new Promise<void>((resolve, reject) => {
            this._readyReject = reject;
            const onReady = (ev: MessageEvent) => {
                if (ev.data?.type === 'ready') {
                    this.worker?.removeEventListener('message', onReady as any);
                    this._readyReject = undefined;
                    resolve();
                }
            };
            this.worker?.addEventListener('message', onReady as any);
        });
    }

    private terminateAndRespawn(): void {
        this.terminate();
        this.ready = this.spawnWorker();
    }

    private handleMessage(msg: any): void {
        if (msg.type === 'stdout') {
            const run = msg.runId !== undefined ? this.pendingRuns.get(msg.runId) : undefined;
            run?.onStdout(msg.data);
            return;
        }
        if (msg.type === 'log') {
            this.callbacks.onLog(msg.data);
            return;
        }
        if (msg.type === 'input') {
            // Answered inside the editor that owns the run. Python can post this
            // message itself, so it never reaches a browser dialog; without an
            // owning editor it is cancelled.
            const run = msg.runId !== undefined ? this.pendingRuns.get(msg.runId) : undefined;
            const ask = run && this.inputHandlers.get(run.editorId);
            Promise.resolve(ask ? ask(String(msg.prompt ?? '')) : null).then(value => {
                this.worker?.postMessage(value === null
                    ? { type: 'inputResponse', cancel: true }
                    : { type: 'inputResponse', value });
            });
            return;
        }
        if (msg.type === 'ready') {
            this.canStep = !!msg.canStep;
            try {
                this.interruptBuffer = new Uint8Array(new SharedArrayBuffer(1));
                this.interruptBuffer[0] = 0;
                this.worker?.postMessage({ type: 'setInterruptBuffer', interruptBuffer: this.interruptBuffer });
                this.callbacks.onLog('Interrupt buffer created and sent to worker');
            } catch (e) {
                this.callbacks.onLog('Could not create SharedArrayBuffer for interrupts: ' + String(e));
            }
            this.callbacks.onReady();
            return;
        }
        if (msg.type === 'stepUpdate') {
            const run = msg.runId !== undefined ? this.pendingRuns.get(msg.runId) : undefined;
            run?.onStepUpdate?.(msg.line, msg.locals ?? {}, msg.energy ?? 0);
            return;
        }
        if (msg.type === 'lineUpdate') {
            this.pendingRuns.get(msg.runId)?.onLine?.(msg.line);
            return;
        }
        if (msg.type === 'stepDone') {
            this.pendingRuns.get(msg.runId)?.onStepDone?.();
            return;
        }
        if (msg.type === 'done') {
            const run = this.pendingRuns.get(msg.runId);
            if (run) {
                clearTimeout(run.timeout);
                if (msg.energy !== undefined) run.onEnergy?.(msg.energy);
                run.resolve();
                this.pendingRuns.delete(msg.runId);
            }
            return;
        }
        if (msg.type === 'testResults') {
            const run = this.pendingRuns.get(msg.runId);
            if (run) {
                clearTimeout(run.timeout);
                run.resolve(msg.results as TestReport);
                this.pendingRuns.delete(msg.runId);
            }
            return;
        }
        if (msg.type === 'fitBounds') {
            const cb = this._fitCallback;
            this._fitCallback = undefined;
            cb?.(msg.found ? { minX: msg.minX, minY: msg.minY, maxX: msg.maxX, maxY: msg.maxY } : null);
            return;
        }
        if (msg.type === 'error') {
            if (msg.runId !== undefined) {
                const run = this.pendingRuns.get(msg.runId);
                if (run) {
                    clearTimeout(run.timeout);
                    run.reject(new Error(msg.error || msg.data || 'Unknown error'));
                    this.pendingRuns.delete(msg.runId);
                    return;
                }
            }
            this.callbacks.onError(String(msg.error || msg.data || 'Worker error'));
            return;
        }
    }
}
