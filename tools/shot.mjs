// Dev harness: boots the game headless and saves a screenshot.
//   node tools/shot.mjs out.png "t=10&cam=tp&fly=1" [WxH]
// Used to eyeball the rendering without a monitor. Requires `npm i -D playwright`.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.png': 'image/png', '.json': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const data = await readFile(join(root, p));
    res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('not found');
  }
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const out = process.argv[2] || 'shot.png';
const query = process.argv[3] || 't=10';
const [w, h] = (process.argv[4] || '1280x720').split('x').map(Number);

const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: w, height: h } });

const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}\n${e.stack || ''}`));

await page.goto(`http://localhost:${port}/?shot=1&${query}`, { waitUntil: 'load' });
try {
  await page.waitForFunction(() => window.__shotReady === true, null, { timeout: 300000 });
} catch {
  errors.push('[timeout] __shotReady never became true');
}
// optional camera override, e.g. node tools/shot.mjs out.png "t=10" 1280x720 "side"
const view = process.argv[5];
if (view) {
  await page.evaluate((v) => {
    const { camera, physics, THREE } = window.__debug;
    window.__freezeCam = true;
    const p = physics.pos;
    const o = {
      side:  [6, 0.8, 0],   front: [0.5, 0.6, -5.5],
      threequarter: [4, 1.6, -4], top: [0.4, 7, -1.5], close: [1.6, 0.35, -1.8],
    }[v] || [6, 1, 0];
    camera.position.set(p.x + o[0], p.y + o[1], p.z + o[2]);
    camera.lookAt(p.x, p.y, p.z);
    camera.updateProjectionMatrix();
  }, view);
  await page.evaluate(() => new Promise((r) => {
    let n = 0; const f = () => (++n > 4 ? r() : requestAnimationFrame(f));
    requestAnimationFrame(f);
  }));
}
await page.screenshot({ path: out });
await browser.close();
server.close();

if (errors.length) {
  console.log('--- console/page errors ---');
  for (const e of errors.slice(0, 30)) console.log(e);
  process.exitCode = errors.some((e) => e.includes('pageerror') || e.includes('timeout')) ? 1 : 0;
} else {
  console.log('clean run, saved', out);
}
