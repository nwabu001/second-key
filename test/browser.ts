import { JSDOM } from 'jsdom';
import { setTimeout as sleep } from 'node:timers/promises';
import { makeApp } from '../src/app.ts';
import { readConfig } from '../src/config.ts';
import { publicFiles, views } from '../src/files.ts';
import { nodeDb } from '../src/nodedb.ts';
import { Keeper } from '../src/keeper.ts';
import { Store } from '../src/store.ts';
import { Vibed } from '../src/vibed/client.ts';
import { standin } from '../src/vibed/standin.ts';

// The real pages and the real page scripts, run against the real app, in a
// simulated browser. It has no layout, so how things look is checked by eye.

export function site(env: Record<string, string> = {}) {
  const config = readConfig({ PUBLIC_URL: 'http://localhost', ...env });
  const bank = standin();
  const store = new Store(nodeDb(null));
  const vibed = new Vibed({ base: 'http://standin/api/v1', key: 'vbd_test_x', fetch: bank.fetch });
  const keeper = new Keeper({ store, vibed, windowMs: config.windowMs });
  const app = makeApp({ config, store, vibed, keeper, holdMs: 400, views: views(), files: publicFiles() });
  return { app, bank, store, keeper, vibed };
}

type Site = ReturnType<typeof site>;

/** Just enough IndexedDB to keep one kind of thing. Each browser has its own. */
function shelf() {
  const kept = new Map<string, unknown>();
  const answer = (result: unknown) => {
    const request: Record<string, any> = { result };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  };
  const objectStore = () => ({ get: (k: string) => answer(kept.get(k)), put: (v: unknown, k: string) => (kept.set(k, structuredClone(v)), answer(k)) });
  return { open: () => answer({ createObjectStore() {}, transaction: () => ({ objectStore }) }), kept };
}

let count = 0;
const running: (() => void)[] = [];

/** One person's browser. Only one is in front at a time, because page scripts share the globals. */
export class Browser {
  site: Site;
  shelf = shelf();
  dom!: JSDOM;
  #stop: AbortController | null = null;
  went: string[] = [];
  copied: string[] = [];
  constructor(s: Site) {
    this.site = s;
  }

  get document() {
    return this.dom.window.document;
  }

  async go(path: string) {
    this.close();
    const html = await (await this.site.app.request(path.split('#')[0]!)).text();
    this.dom = new JSDOM(html, { url: `http://localhost${path}`, pretendToBeVisual: true });
    this.#stop = new AbortController();
    const { window } = this.dom;
    const stop = this.#stop.signal;
    const g = globalThis as Record<string, any>;
    const set = (name: string, value: unknown) => Object.defineProperty(g, name, { value, configurable: true, writable: true });
    for (const name of ['document', 'Node', 'FormData', 'HTMLElement']) set(name, (window as any)[name]);
    set('location', { origin: 'http://localhost', pathname: path.split(/[?#]/)[0], hash: path.includes('#') ? `#${path.split('#')[1]}` : '', assign: (to: string) => this.went.push(to), reload() {} });
    set('navigator', { clipboard: { writeText: async (t: string) => void this.copied.push(t) } });
    set('requestAnimationFrame', window.requestAnimationFrame.bind(window));
    set('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
    set('CSS', { escape: (s: string) => s.replace(/[^\w-]/g, '\\$&') });
    set('indexedDB', this.shelf);
    set('fetch', async (url: string, init: RequestInit = {}) => {
      if (stop.aborted) return new Promise(() => {});
      return this.site.app.request(String(url), init);
    });
    running.push(() => this.close());
    const script = /src="(\/js\/[^"]+)"/.exec(html)?.[1];
    if (script) await import(`../public${script}?page=${count++}`);
    await sleep(20);
  }

  close() {
    const shown = this.dom && this.document.body ? this.text('main') : '';
    if (/\bnull\b|undefined|NaN|\[object/.test(shown)) throw new Error(`leaked into the page: ${shown}`);
    this.#stop?.abort();
    this.dom?.window.close();
  }

  text(selector = 'body') {
    return (this.document.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  async until(check: () => unknown, what: string, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return;
      await sleep(15);
    }
    throw new Error(`never saw: ${what}\n${this.text('main').slice(0, 900)}`);
  }

  see(words: string | RegExp, selector = 'main') {
    return this.until(() => (typeof words === 'string' ? this.text(selector).includes(words) : words.test(this.text(selector))), String(words));
  }

  find(label: string | RegExp, within = 'body'): HTMLElement {
    const all = [...this.document.querySelectorAll<HTMLElement>(`${within} button, ${within} a`)].filter((el) => !el.closest('[hidden]'));
    const found = all.find((el) => {
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
      return typeof label === 'string' ? name === label : label.test(name);
    });
    if (!found) throw new Error(`no button "${label}" among: ${all.map((el) => el.textContent?.trim()).join(' | ')}`);
    return found;
  }

  async press(label: string | RegExp, within?: string) {
    this.find(label, within).click();
    await sleep(30);
  }

  type(name: string, value: string, within = 'body') {
    const input = this.document.querySelector<HTMLInputElement>(`${within} input[name="${name}"], ${within} input[id^="${name}-"]`);
    if (!input) throw new Error(`no field ${name}`);
    input.value = value;
    input.dispatchEvent(new this.dom.window.Event('input', { bubbles: true }));
  }

  async hold(label: string | RegExp, within: string, ms: number) {
    const button = this.find(label, within);
    const fire = (type: string) => button.dispatchEvent(new this.dom.window.MouseEvent(type, { bubbles: true }));
    fire('pointerdown');
    await sleep(ms);
    fire('pointerup');
    await sleep(30);
  }
}

export const closeAll = () => running.splice(0).forEach((stop) => stop());
