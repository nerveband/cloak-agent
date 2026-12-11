import type { Locator, Page } from 'playwright-core';
import type { BrowserManager } from './browser.js';

export async function annotateScreenshot(browser: BrowserManager, page: Page, target: Page | Locator, fullPage: boolean) {
  if (target !== page && 'boundingBox' in target) await target.scrollIntoViewIfNeeded();
  const bounds = 'boundingBox' in target ? await target.boundingBox() : null;
  const { refs } = await browser.getSnapshot({ interactive: true, cursor: true });
  const window = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY }));
  const clip = bounds ?? (fullPage ? null : { x: 0, y: 0, width: window.width, height: window.height });
  const annotations = [];
  const overlays = [];
  for (const [ref, data] of Object.entries(refs)) {
    const box = await browser.getLocatorForRef(ref).boundingBox();
    if (!box || (clip && (box.x + box.width <= clip.x || box.y + box.height <= clip.y
      || box.x >= clip.x + clip.width || box.y >= clip.y + clip.height))) continue;
    const number = Number(ref.slice(1));
    const originX = bounds?.x ?? (fullPage ? -window.x : 0);
    const originY = bounds?.y ?? (fullPage ? -window.y : 0);
    annotations.push({ ref, number, role: data.role, name: data.name,
      box: { x: Math.round(box.x - originX), y: Math.round(box.y - originY),
        width: Math.round(box.width), height: Math.round(box.height) } });
    overlays.push({ ...box, number });
  }

  const overlay = await page.evaluateHandle((items) => {
    const root = document.createElement('div');
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = 'all:initial!important;position:absolute!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
    const shadow = root.attachShadow({ mode: 'closed' });
    for (const item of items) {
      const border = document.createElement('div');
      border.style.cssText = 'box-sizing:border-box;border:2px solid #ef4444;position:absolute';
      Object.assign(border.style, { left: `${item.x + scrollX}px`, top: `${item.y + scrollY}px`,
        width: `${item.width}px`, height: `${item.height}px` });
      const label = document.createElement('span');
      label.style.cssText = 'position:absolute;top:0;left:0;color:white;background:#b91c1c;border-radius:2px;padding:1px 3px;font:700 12px/1.2 monospace';
      label.textContent = String(item.number);
      border.appendChild(label);
      shadow.appendChild(border);
    }
    document.documentElement.appendChild(root);
    return root;
  }, overlays);
  return { annotations, async remove() {
    try { await overlay.evaluate(element => element.remove()); }
    finally { await overlay.dispose(); }
  } };
}
