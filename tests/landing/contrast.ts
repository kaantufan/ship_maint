import type { Page } from '@playwright/test';

// The worst contrast of an element's text against what is behind it: the text is hidden, the box is photographed, and the pixel that is
// closest in lightness to the text colour decides. Reads pixels inside the page (Blob -> ImageBitmap needs no network), so no image library.
export async function worstContrast(page: Page, selector: string): Promise<number> {
  const target = await page.evaluate((sel) => {
    const element = document.querySelector<HTMLElement>(sel);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    const match = /rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(element).color)!;
    return { x: Math.max(0, box.left), y: Math.max(0, box.top), width: Math.min(innerWidth, box.right) - Math.max(0, box.left), height: Math.min(innerHeight, box.bottom) - Math.max(0, box.top), color: [Number(match[1]), Number(match[2]), Number(match[3])] };
  }, selector);
  if (!target || target.width < 2 || target.height < 2) throw new Error(`${selector} is not in the viewport`);
  await page.evaluate((sel) => { document.querySelector<HTMLElement>(sel)!.style.setProperty('visibility', 'hidden', 'important'); }, selector);
  const png = (await page.screenshot({ clip: { x: target.x, y: target.y, width: target.width, height: target.height } })).toString('base64');
  await page.evaluate((sel) => { document.querySelector<HTMLElement>(sel)!.style.removeProperty('visibility'); }, selector);
  const range = await page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const channel = (value: number) => { const unit = value / 255; return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; };
    let lightest = 0;
    let darkest = 1;
    for (let index = 0; index < pixels.length; index += 4) {
      const luminance = 0.2126 * channel(pixels[index]) + 0.7152 * channel(pixels[index + 1]) + 0.0722 * channel(pixels[index + 2]);
      if (luminance > lightest) lightest = luminance;
      if (luminance < darkest) darkest = luminance;
    }
    return { lightest, darkest };
  }, png);
  const channel = (value: number) => { const unit = value / 255; return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4; };
  const text = 0.2126 * channel(target.color[0]) + 0.7152 * channel(target.color[1]) + 0.0722 * channel(target.color[2]);
  const behind = text > 0.5 ? range.lightest : range.darkest;
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
}
