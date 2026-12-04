import { test, expect } from '@playwright/test';

async function editorWith(page: any, code: string): Promise<string> {
    await page.goto('/tests/fixtures/basic.html');
    return page.evaluate(async (code: string) => {
        const e = document.querySelector('bottom-editor') as any;
        await e.ready;
        e.sourceCode = code;
        await e.evaluatePython();
        return e.outputText;
    }, code);
}

test('Python runs with an opaque origin', async ({ page }) => {
    const out = await editorWith(page, 'import js\nprint("origin:", js.origin)');
    expect(out).toContain('origin: null');
});

test("Python's requests to the site carry no cookies", async ({ page, context, baseURL }) => {
    let seen: Record<string, string> | undefined;
    await context.route('**/secret-endpoint', async (route: any) => {
        seen = route.request().headers();
        await route.fulfill({ body: 'data', headers: { 'Access-Control-Allow-Origin': '*' } });
    });
    await page.goto('/tests/fixtures/basic.html');
    await page.evaluate(() => { document.cookie = 'session=s3cret; path=/'; });
    const out = await editorWith(page, [
        'from pyodide.http import pyfetch',
        `r = await pyfetch("${baseURL}/secret-endpoint")`,
        'print("status", r.status)',
    ].join('\n'));
    expect(out).toContain('status 200');
    expect(seen).toBeDefined();
    expect(seen!['cookie'] ?? '').not.toContain('s3cret');
    expect(seen!['origin']).toBe('null');
});

test('Python cannot reach the page through its window', async ({ page }) => {
    const out = await editorWith(page, [
        'import js',
        'print("document:", hasattr(js, "document"))',
        'print("parent:", hasattr(js, "parent"))',
    ].join('\n'));
    expect(out).toContain('document: False');
    expect(out).toContain('parent: False');
});

test('no SharedArrayBuffer errors when the editor starts', async ({ page }) => {
    await page.goto('/tests/fixtures/basic.html');
    const res = await page.evaluate(async () => {
        const e = document.querySelector('bottom-editor') as any;
        await e.ready;
        await new Promise(r => setTimeout(r, 300));
        return { out: e.outputText, log: e.logText };
    });
    expect(res.out + res.log).not.toContain('SharedArrayBuffer');
});

test('Stop ends an endless loop, and the editor keeps working', async ({ page }) => {
    await page.goto('/tests/fixtures/basic.html');
    const res = await page.evaluate(async () => {
        const e = document.querySelector('bottom-editor') as any;
        await e.ready;
        e.sourceCode = 'while True:\n    pass';
        const run = e.evaluatePython();
        await new Promise(r => setTimeout(r, 500));
        e._stop();
        await run;
        const stopped = e.outputText;
        e.sourceCode = 'print("again", 6 * 7)';
        await e.evaluatePython();
        return { stopped, again: e.outputText };
    });
    expect(res.stopped.trim()).toBe('KeyboardInterrupt');
    expect(res.again).toContain('again 42');
});
