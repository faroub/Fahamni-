import { JSDOM } from 'jsdom';

// The document mirrors the real app shell (`index.html`): it declares the
// document language and a non-empty title, both of which axe checks at the
// document level.
const dom = new JSDOM(
  '<!doctype html><html lang="fr"><head><title>FAHAMNI — Algerian BAC & BEM AI Academic Core</title></head><body><div id="root"></div></body></html>',
  {
    url: 'http://localhost:3000/',
  }
);

const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  value: dom.window.navigator,
  configurable: true,
  writable: true,
});
g.HTMLElement = dom.window.HTMLElement;
g.HTMLInputElement = dom.window.HTMLInputElement;
g.HTMLSelectElement = dom.window.HTMLSelectElement;
g.HTMLTextAreaElement = dom.window.HTMLTextAreaElement;
g.HTMLButtonElement = dom.window.HTMLButtonElement;
g.HTMLAnchorElement = dom.window.HTMLAnchorElement;
g.SVGElement = dom.window.SVGElement;
g.Node = dom.window.Node;
g.Element = dom.window.Element;
g.Event = dom.window.Event;
g.CustomEvent = dom.window.CustomEvent;
g.KeyboardEvent = dom.window.KeyboardEvent;
g.MouseEvent = dom.window.MouseEvent;
g.MutationObserver = dom.window.MutationObserver;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(() => cb(Date.now()), 0) as unknown as number;
g.cancelAnimationFrame = (id: number) => clearTimeout(id);

if (typeof URL.createObjectURL !== 'function') {
  (URL as unknown as { createObjectURL: () => string }).createObjectURL = () => 'blob:qa-mock-url';
}
if (typeof URL.revokeObjectURL !== 'function') {
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
}
