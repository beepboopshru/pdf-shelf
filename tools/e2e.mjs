// End-to-end check: serves the app, drives it in headless Chrome.
// Run: node tools/e2e.mjs   (needs global playwright + system Chrome)
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const requireGlobal = createRequire(join(process.env.APPDATA, 'npm', 'node_modules', 'x'));
const { chromium } = requireGlobal('playwright');

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/(\w):/, '$1:');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
};
const server = http.createServer(async (req, res) => {
  const path = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  try {
    const body = await readFile(join(ROOT, path));
    res.writeHead(200, { 'content-type': MIME[extname(path)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

// Minimal valid 2-page PDF, offsets computed as we go.
function makePdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    null, null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (const [i, text] of [[4, 'Page 1'], [5, 'Page 2']]) {
    const s = `BT /F1 24 Tf 20 150 Td (${text}) Tj ET`;
    objs[i] = `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  }
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
    offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 412, height: 915 } }); // phone-ish
const errors = [];
page.on('pageerror', e => { errors.push(String(e)); console.log('PAGEERROR:', e); });
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE:', m.text()); });

const dialogAnswers = [];
page.on('dialog', d => {
  if (d.type() === 'alert') console.log('ALERT:', d.message());
  d.type() === 'prompt' ? d.accept(dialogAnswers.shift() ?? '') : d.accept();
});

await page.goto(base);
await page.waitForSelector('#newlib');

// create a library
dialogAnswers.push('Textbooks');
await page.click('#newlib');
await page.waitForSelector('.libcard');
assert.match(await page.textContent('.libcard'), /Textbooks/);
console.log('ok: library created');

// import a PDF
await page.click('.libcard');
await page.waitForSelector('#add');
await page.setInputFiles('#filepick', {
  name: 'My_Test_Book.pdf', mimeType: 'application/pdf', buffer: makePdf(),
});
await page.waitForSelector('.book');
assert.match(await page.textContent('.book .title'), /My Test Book/);
assert.ok(await page.$('.thumb img'), 'thumbnail rendered');
console.log('ok: PDF imported with thumbnail');

// read it, flip a page
await page.click('.book');
await page.waitForSelector('#page');
await page.waitForFunction(() => document.querySelector('#pgind')?.textContent === '1/2');
await page.click('#next');
await page.waitForFunction(() => document.querySelector('#pgind')?.textContent === '2/2');
console.log('ok: reader renders and pages');

// resume at last page
await page.click('#back');
await page.waitForSelector('.book');
await page.click('.book');
await page.waitForFunction(() => document.querySelector('#pgind')?.textContent === '2/2');
console.log('ok: reading position remembered');

// search from home (reader → library → home)
await page.click('#back');
await page.waitForSelector('#add');
await page.click('#back');
await page.waitForSelector('#search');
await page.fill('#search', 'test');
await page.waitForSelector('#results .book');
await page.fill('#search', 'zzz');
await page.waitForFunction(() => document.querySelector('#results')?.textContent.includes('No matches'));
console.log('ok: search works');

// favorite via menu
await page.fill('#search', '');
await page.waitForSelector('.libcard');
await page.click('.libcard');
await page.waitForSelector('.book .more');
await page.click('.book .more');
await page.click('dialog >>> text=Add to favorites', { timeout: 3000 }).catch(async () => {
  await page.getByRole('button', { name: 'Add to favorites' }).click();
});
await page.waitForFunction(() => document.querySelector('.book .title')?.textContent.startsWith('★'));
console.log('ok: favorites work');

// service worker registered
const sw = await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => !!r));
assert.ok(sw, 'service worker registered');
console.log('ok: service worker registered');

assert.deepEqual(errors, [], 'no page errors');
await page.goto(base);
await page.waitForSelector('.libcard');
await page.screenshot({ path: join(ROOT, 'tools', 'shot-home.png') });

await browser.close();
server.close();
console.log('e2e passed');
