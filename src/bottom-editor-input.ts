import { LitElement, css, html, nothing } from 'lit'
import { customElement, query, state } from 'lit/decorators.js'

/** One line where the running program asks for input(); empty when nothing is asked. */
@customElement('bottom-editor-input')
export class BottomEditorInput extends LitElement {
    @state() private _prompt: string | null = null;
    private _resolve?: (value: string | null) => void;

    @query('input')
    private _field?: HTMLInputElement;

    get pending(): boolean { return this._prompt !== null; }

    /** Show the field; resolves with the answer, or null if cancelled. */
    request(prompt: string): Promise<string | null> {
        this.cancel();
        this._prompt = prompt;
        this.updateComplete.then(() => this._field?.focus());
        return new Promise(resolve => { this._resolve = resolve; });
    }

    cancel() {
        const resolve = this._resolve;
        this._prompt = null;
        this._resolve = undefined;
        resolve?.(null);
    }

    private _submit(e: Event) {
        e.preventDefault();
        const value = this._field?.value ?? '';
        const resolve = this._resolve;
        this._prompt = null;
        this._resolve = undefined;
        resolve?.(value);
    }

    render() {
        if (this._prompt === null) return nothing;
        return html`
            <form @submit=${this._submit}>
                <label for="stdin">${this._prompt}</label>
                <input id="stdin" autocomplete="off" autocapitalize="off" spellcheck="false">
                <button type="submit" title="Send (Enter)">↵</button>
            </form>`;
    }

    static styles = css`
        :host { display: block; }
        form {
            display: flex;
            align-items: center;
            gap: 0.4em;
            padding: 0.3em 0.5em;
            font-family: monospace;
            background: var(--be-output-bg, #f5f5f5);
            border: var(--be-border, 1px solid #d4d4d4);
            border-top: none;
            border-radius: 0 0 var(--be-border-radius, 4px) var(--be-border-radius, 4px);
        }
        label { white-space: pre; color: #404040; }
        input {
            flex: 1;
            min-width: 4em;
            font: inherit;
            padding: 0.15em 0.35em;
            border: 1px solid #3b82f6;
            border-radius: 0.25em;
            outline: none;
            background: white;
        }
        input:focus { box-shadow: 0 0 0 2px #bfdbfe; }
        button {
            font: inherit;
            padding: 0.1em 0.5em;
            border: 1px solid #d1d5db;
            border-radius: 0.25em;
            background: white;
            cursor: pointer;
        }
        button:hover { background: #eff6ff; border-color: #93c5fd; }
    `;
}

declare global {
    interface HTMLElementTagNameMap {
        'bottom-editor-input': BottomEditorInput
    }
}
