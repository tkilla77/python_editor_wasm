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
