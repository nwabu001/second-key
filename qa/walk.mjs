// Walks the live site like people would, in hidden browsers, and takes a picture of every screen.
//   PLAYWRIGHT=<folder of playwright-core> CHROME=<chrome> node qa/walk.mjs <url> <folder>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(`${process.env.PLAYWRIGHT}/`);
const { chromium } = require('playwright-core');
const [site, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true });
const PHONE = { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const LAPTOP = { viewport: { width: 1280, height: 800 } };
const problems = [];
const pages = new Map();
const fresh = async (name, size) => {
  const page = await (await browser.newContext(size)).newPage();
  page.setDefaultTimeout(90000);
  pages.set(name, page);
  page.on('console', (m) => m.type() === 'error' && problems.push(`${name} console: ${m.text()} ${m.location().url}`));
  page.on('pageerror', (e) => problems.push(`${name} error: ${e.message}`));
  page.snap = async (shot, fullPage = true) => {
    await page.waitForTimeout(500);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) problems.push(`${name} ${shot}: ${wide}px wider than the screen`);
    await page.screenshot({ path: `${out}/${name}-${shot}.png`, fullPage });
  };
  return page;
};
const hold = async (page, button) => {
  await button.scrollIntoViewIfNeeded();
  const b = await button.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(2200);
  await page.mouse.up();
};
const btn = (scope, name) => scope.getByRole('button', { name, exact: true });

async function practice(name, size) {
  const p = await fresh(name, size);
  await p.goto(`${site}/`); await p.snap('1-home');
  await p.goto(`${site}/try`); await p.snap('2-try-start');
  await btn(p, 'Set it up').click();
  const [ada, bola] = [p.locator('.panel').nth(0), p.locator('.panel').nth(1)];
  await btn(ada, 'Ask to buy something').waitFor(); await p.snap('3-try-ready');
  const pay = btn(p, 'Pay with the card').first();
  await pay.click(); await p.getByText(/declined/i).first().waitFor(); await p.snap('4-try-declined');
  await btn(ada, 'Ask to buy something').click(); await p.snap('5-try-asksheet');
  await btn(ada, 'Turn the first key').click();
  const second = bola.locator('button.hold').first(); await second.waitFor(); await p.snap('6-try-asked');
  await hold(p, second);
  await ada.locator('.secret').first().waitFor(); await p.snap('7-try-on');
  await pay.click(); await p.locator('.panel[data-lock=locked]').first().waitFor(); await p.waitForTimeout(1500); await p.snap('8-try-bought');
  console.log(`ok   ${name}: practice, declined, asked, on, paid, locked`);
}

async function friends() {
  const ada = await fresh('ada-phone', PHONE), bola = await fresh('bola-phone', PHONE);
  await ada.goto(`${site}/#start`);
  await ada.getByLabel('What’s the group called?').fill('Flat 4');
  await ada.getByLabel('Who are you?').fill('Ada'); await ada.snap('1-open', false);
  await btn(ada, 'Cut the first key').click();
  await ada.waitForURL(/\/g\//); await btn(ada, 'Send the link').waitFor(); await ada.snap('2-new-group');
  await bola.goto(ada.url()); await bola.getByLabel('Who are you?').fill('Bola'); await bola.snap('1-door');
  await btn(bola, 'Cut my key and knock').click(); await bola.waitForTimeout(1500); await bola.snap('2-knocked');
  await hold(ada, ada.locator('button.hold').first());
  await btn(ada, 'Put money in').first().click(); await ada.snap('3-money');
  await ada.locator('.sheet input').first().fill('25'); await btn(ada, 'See how to pay').click();
  await btn(ada, 'Pretend to pay').waitFor(); await ada.snap('4-pay');
  await btn(ada, 'Pretend to pay').click(); await btn(ada, 'Ask to buy something').click();
  await ada.getByPlaceholder('Claude Pro, one month').fill('Fonts for the poster'); await ada.getByPlaceholder('claude.ai').fill('fonts.com'); await ada.getByPlaceholder('20.00').fill('12');
  await btn(ada, 'Turn the first key').click(); await bola.locator('button.hold').first().waitFor(); await bola.snap('3-asked'); await ada.snap('5-waiting');
  await hold(bola, bola.locator('button.hold').first());
  await ada.locator('.secret').first().waitFor(); await ada.snap('6-on'); await bola.snap('4-on');
  if (await bola.locator('.secret').count()) problems.push('Bola can see the card number');
  await btn(ada, 'Check the book').click().catch(() => problems.push('no “Check the book” button')); await ada.waitForTimeout(2500); await ada.snap('7-checked');
  await bola.getByRole('button', { name: /lock/i }).first().click(); await bola.locator('.panel[data-lock=locked]').waitFor(); await bola.snap('5-locked');
  console.log('ok   two phones: opened, joined, paid in, asked, on, only the buyer sees the number, locked by the other');
}
async function lost() { const p = await fresh('lost', PHONE); await p.goto(`${site}/g/nothing`); await p.snap('page'); }

const jobs = { practicePhone: practice('phone', PHONE), practiceLaptop: practice('laptop', LAPTOP), friends: friends(), lost: lost() };
const ended = await Promise.allSettled(Object.values(jobs));
for (const [i, r] of ended.entries()) if (r.status === 'rejected') problems.push(`${Object.keys(jobs)[i]} STOPPED: ${r.reason.message.slice(0, 300)}`);
if (ended.some((r) => r.status === 'rejected')) for (const [name, page] of pages) await page.screenshot({ path: `${out}/${name}-stopped.png`, fullPage: true }).catch(() => {});
await browser.close();
console.log(problems.length ? problems.map((x) => `BAD  ${x}`).join('\n') : 'ok   no errors, nothing wider than the screen');
