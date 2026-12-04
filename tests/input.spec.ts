import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        const attach = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init: ShadowRootInit) { return attach.call(this, { ...init, mode: 'open' }); };
    });
    // input() must never open a browser dialog.
    page.on('dialog', async (d: any) => { await d.dismiss(); throw new Error(`unexpected dialog: ${d.message()}`); });
});

async function addEditor(page: any, attrs: Record<string, string>, code: string) {
    await page.goto('/tests/fixtures/basic.html');
    await page.evaluate(async ({ attrs, code }: any) => {
        document.querySelector('bottom-editor')!.remove();
        const e = document.createElement('bottom-editor') as any;
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v as string);
        e.textContent = code;
        document.body.append(e);
        (window as any).__ed = e;
        await e.ready;
    }, { attrs, code });
}

const startRun = (page: any) => page.evaluate(() => { (window as any).__run = (window as any).__ed.evaluatePython(); });
const finish = (page: any) => page.evaluate(() => (window as any).__run);
const field = (page: any) => page.locator('bottom-editor bottom-editor-input input');

test('input() asks in the console; the answer stays out of the output', async ({ page }) => {
    await addEditor(page, {}, 'print("start")\nname = input("Name? ")\nprint("Hi", name)');
    await startRun(page);
    await expect(field(page)).toBeFocused();
    await expect(page.locator('bottom-editor bottom-editor-input label')).toHaveText('Name? ');
    // Output printed before the question is already visible.
    expect(await page.evaluate(() => (window as any).__ed.outputText)).toContain('start');
    await page.keyboard.type('Alice');
    await page.keyboard.press('Enter');
    await finish(page);
    expect(await page.evaluate(() => (window as any).__ed.outputText)).toBe('start\nHi Alice\n');
    await expect(field(page)).toHaveCount(0);
});

test('Stop while waiting for input ends the program', async ({ page }) => {
    await addEditor(page, {}, 'x = input("? ")\nprint("never")');
    await startRun(page);
    await expect(field(page)).toBeVisible();
    await page.evaluate(() => (window as any).__ed._stop());
    await finish(page);
    const out = await page.evaluate(() => (window as any).__ed.outputText);
    expect(out).toContain('KeyboardInterrupt');
    expect(out).not.toContain('never');
    await expect(field(page)).toHaveCount(0);
});

test('without a console, input is asked under the code', async ({ page }) => {
    await addEditor(page, { layout: 'canvas' }, 'n = int(input("n? "))\nimport sys\nsys.stderr.write(str(n * 2))');
    await startRun(page);
    await expect(page.locator('bottom-editor bottom-codewrap > bottom-editor-input input')).toBeFocused();
    await page.keyboard.type('21');
    await page.keyboard.press('Enter');
    await finish(page);
    await expect(field(page)).toHaveCount(0);
});

test('a closed console opens when the program asks for input', async ({ page }) => {
    await addEditor(page, { showswitcher: '', layout: 'canvas' }, 'print(input("? "))');
    expect(await page.evaluate(() => (window as any).__ed._swConsole)).toBe(false);
    await startRun(page);
    await expect(field(page)).toBeFocused();
    expect(await page.evaluate(() => (window as any).__ed._swConsole)).toBe(true);
    await page.keyboard.type('ok');
    await page.keyboard.press('Enter');
    await finish(page);
});

test('an input request forged by Python never opens a dialog', async ({ page }) => {
    await addEditor(page, {}, [
        'from js import postMessage, Object',
        'from pyodide.ffi import to_js',
        'postMessage(to_js({"type": "input", "prompt": "Password?"}, dict_converter=Object.fromEntries))',
        'print("sent")',
    ].join('\n'));
    await startRun(page);
    await finish(page);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as any).__ed.outputText)).toContain('sent');
    await expect(field(page)).toHaveCount(0);
});
