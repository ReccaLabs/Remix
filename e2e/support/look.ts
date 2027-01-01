import { expect, type Page, type TestInfo } from '@playwright/test';
import { expectNoSeriousA11yViolations } from './axe';

/** DESIGN.md: the smallest touch target, in CSS pixels. */
const TOUCH = 44;

/**
 * What sticks out sideways at `width`. Not compared with `window.innerWidth`: phone emulation
 * zooms out until a page that is too wide fits, and `innerWidth` grows with it.
 */
async function sideways(page: Page, width: number): Promise<string[]> {
  return page.evaluate((limit) => {
    // Inside something that scrolls or cuts off, or for screen readers only.
    const clipped = (el: Element) => {
      for (let p: Element | null = el; p; p = p.parentElement) {
        const style = getComputedStyle(p);
        if (style.clipPath !== 'none' || (p !== el && style.overflowX !== 'visible')) return true;
      }
      return false;
    };
    const outside = Array.from(document.body.querySelectorAll('*'))
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && (box.right > limit + 0.5 || box.left < -0.5) && !clipped(el);
      })
      .map((el) => `<${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`);
    const page = document.documentElement.scrollWidth;
    return [...(page > limit ? [`the page is ${page} px wide`] : []), ...outside.slice(0, 5)];
  }, width);
}

/**
 * Links, buttons and fields under 44 by 44 px. A field also counts by its label, which
 * takes the tap too. Links inside a sentence are exempt, as in WCAG 2.5.5.
 */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate((min) => {
    const big = (el: Element) => {
      const box = el.getBoundingClientRect();
      return box.width >= min - 0.5 && box.height >= min - 0.5;
    };
    const inSentence = (el: Element) =>
      getComputedStyle(el).display === 'inline' &&
      Array.from(el.parentElement?.childNodes ?? []).some((n) => n.nodeType === 3 && n.textContent?.trim());
    const controls =
      'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch]';
    return Array.from(document.querySelectorAll<HTMLElement>(controls))
      .filter((el) => {
        if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('[inert]')) return false;
        const labels = Array.from((el as HTMLInputElement).labels ?? []);
        // For screen readers only, like the skip link: nobody can tap it. A field has its label.
        if (labels.length === 0 && getComputedStyle(el).clipPath !== 'none') return false;
        return ![el, ...labels].some(big) && !inSentence(el);
      })
      .map((el) => {
        const box = el.getBoundingClientRect();
        const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 50);
        return `<${el.tagName.toLowerCase()}> "${text}" ${Math.round(box.width)}x${Math.round(box.height)}`;
      });
  }, TOUCH);
}

/**
 * The page at each width: nothing sticks out sideways, axe is clean, one picture each for a person
 * to look at. Phone widths also check the touch targets.
 */
export async function look(
  page: Page,
  info: TestInfo,
  name: string,
  widths: readonly number[] = info.project.name === 'mobile-chrome' ? [360, 390] : [768, 1024, 1440],
): Promise<void> {
  const size = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150); // the new size is painted
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
    // `soft`: one visit to a page reports everything that is wrong with it.
    expect.soft(await sideways(page, width), `${name} at ${width}: sticks out`).toEqual([]);
    if (width < 768)
      expect.soft(await smallTargets(page), `${name} at ${width}: under ${TOUCH} px`).toEqual([]);
    await expectNoSeriousA11yViolations(page);
  }
  if (size) await page.setViewportSize(size);
}
