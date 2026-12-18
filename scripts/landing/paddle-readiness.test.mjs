import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildLanding } from './build.mjs';
import { checkPaddleDomainReadiness } from './paddle-readiness.mjs';

async function buildFixture() {
  const outDir = await mkdtemp(path.join(tmpdir(), 'neryth-landing-paddle-readiness-'));
  await buildLanding({ outDir, publish: false });
  return outDir;
}

async function mutate(outDir, file, transform) {
  const target = path.join(outDir, file);
  const source = await readFile(target, 'utf8');
  await writeFile(target, transform(source));
}

test('generated site satisfies the Paddle domain-review public checklist without enabling checkout', async () => {
  const outDir = await buildFixture();
  const result = await checkPaddleDomainReadiness(outDir);
  assert.deepEqual(result, {
    status: 'READY_WITH_CHECKOUT_DISABLED',
    canonicalPages: 30,
    founders: 2,
    legalOperator: 'Kaan Tufan',
  });
});

test('readiness rejects missing legal identity, legal navigation, list prices, tax or payment notice, feature, or HTTPS canonical', async () => {
  const cases = [
    ['en/terms/index.html', (value) => value.replaceAll('Kaan Tufan', 'Unknown Operator'), /operator|legal identity|founder/i],
    ['en/index.html', (value) => value.replaceAll('href="/en/privacy/"', 'href="/en/contact/"'), /privacy|footer/i],
    ['en/pricing/index.html', (value) => value.replaceAll('USD 299', 'Contact'), /price|pricing/i],
    ['en/pricing/index.html', (value) => value.replaceAll('Prices exclude taxes', 'Prices vary'), /price|pricing/i],
    ['en/pricing/index.html', (value) => value.replaceAll('online card payment is not open yet', 'pay online'), /price|pricing/i],
    ['en/product/index.html', (value) => value.replaceAll(/maintenance/gi, 'operations'), /product|feature/i],
    ['en/terms/index.html', (value) => value.replace('https://neryth.com/en/terms/', 'http://neryth.com/en/terms/'), /HTTPS|canonical/i],
  ];
  for (const [file, transform, error] of cases) {
    const outDir = await buildFixture();
    await mutate(outDir, file, transform);
    await assert.rejects(() => checkPaddleDomainReadiness(outDir), error);
  }
});

test('readiness rejects superseded proposal amounts everywhere and list prices outside the pricing page', async () => {
  for (const [file, amount] of [
    ['en/pricing/index.html', 'USD 45'],
    ['tr/fiyatlandirma/index.html', '249 EUR'],
    ['en/pricing/index.html', 'EUR 149'],
    ['en/product/index.html', 'USD 99'],
    ['tr/iletisim/index.html', '129 USD'],
    ['en/resources/index.html', '$79'],
    ['en/product/index.html', '$100'],
    ['en/about/index.html', 'USD 180'],
    ['en/contact/index.html', '$15'],
    ['en/terms/index.html', 'USD 450'],
    ['en/refunds/index.html', '$1,000'],
    ['tr/gizlilik/index.html', 'USD 1.800'],
    ['tr/guvenlik/index.html', '$150'],
  ]) {
    const outDir = await buildFixture();
    await mutate(outDir, file, (value) => `${value}\n<p>${amount}</p>`);
    await assert.rejects(() => checkPaddleDomainReadiness(outDir), /proposed public price|checkout is disabled/i);
  }
});

test('readiness rejects missing complaint, cancellation, refund, and founder-role disclosures', async () => {
  const cases = [
    ['en/terms/index.html', (value) => value.replaceAll('two business days', 'promptly'), /complaint|acknowledgement/i],
    ['en/terms/index.html', (value) => value.replaceAll('ten business days', 'a reasonable period'), /complaint|response/i],
    ['en/refunds/index.html', (value) => value.replaceAll('manage subscription', 'account support'), /cancel|subscription/i],
    ['en/refunds/index.html', (value) => value.replaceAll('paddle.net', 'payment provider'), /Paddle|buyer support/i],
    ['en/about/index.html', (value) => value.replace('Co-founder · Marketing &amp; Growth', 'Co-founder'), /founder|role/i],
  ];
  for (const [file, transform, error] of cases) {
    const outDir = await buildFixture();
    await mutate(outDir, file, transform);
    await assert.rejects(() => checkPaddleDomainReadiness(outDir), error);
  }
});

test('readiness rejects every published Paddle runtime or checkout identifier while paid checkout is disabled', async () => {
  for (const payload of [
    '<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>',
    '<button data-price-id="pri_test">Buy</button>',
    '<a href="https://checkout.paddle.com/pay/test">Buy</a>',
  ]) {
    const outDir = await buildFixture();
    await mutate(outDir, 'en/pricing/index.html', (value) => `${value}\n${payload}`);
    await assert.rejects(() => checkPaddleDomainReadiness(outDir), /checkout|Paddle runtime|disabled/i);
  }
});
