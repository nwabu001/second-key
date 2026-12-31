// Buys on the practice page and checks that this browser put the seal on Solana.
//   PLAYWRIGHT=<folder of playwright-core> CHROME=<chrome> node qa/seal.mjs <url> [phone]
import { createRequire } from 'node:module';
const { chromium } = createRequire(`${process.env.PLAYWRIGHT}/`)('playwright-core');
const [site, phone] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const p = await (await browser.newContext(phone ? { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } })).newPage();
p.setDefaultTimeout(80000);
p.on('console', (m) => m.type() === 'error' && console.log('BAD  console:', m.text()));
const btn = (s, n) => s.getByRole('button', { name: n, exact: true });
await p.goto(`${site}/try`); await btn(p, 'Set it up').click();
const [ada, bola] = [p.locator('.panel').nth(0), p.locator('.panel').nth(1)];
await btn(ada, 'Ask to buy something').click(); await btn(ada, 'Turn the first key').click();
const hold = bola.locator('button.hold').first(); await hold.waitFor(); await hold.scrollIntoViewIfNeeded();
const b = await hold.boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.waitForTimeout(2200); await p.mouse.up();
await ada.locator('.secret').first().waitFor(); await btn(p, 'Pay with the card').first().click(); await p.getByText(/^Approved/).waitFor();
const t = Date.now();
const link = bola.locator('a[href*="explorer.solana.com"]').first(); await link.waitFor();
await p.waitForTimeout(6000); // the last lock's own seal
console.log(`${phone ?? 'laptop'}: seal shown ${((Date.now() - t) / 1000 - 6).toFixed(0)} s after paying: ${await link.getAttribute('href')}`);
await btn(bola, 'Check the book').click(); await bola.getByText(/unbroken chain|Someone|doesn’t fit/).waitFor();
console.log(' ', (await bola.getByText(/unbroken chain|Someone|doesn’t fit/).first().innerText()));
await btn(bola, 'Check the book').scrollIntoViewIfNeeded(); await p.screenshot({ path: `qa/shots/seal-${phone ?? 'laptop'}.png` });
await browser.close();
