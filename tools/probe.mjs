// Dev: dump eagle/camera spatial state from a headless run.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('..', import.meta.url).pathname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const data = await readFile(join(root, p));
    res.writeHead(200, { 'Content-Type': MIME[extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/?shot=1&${process.argv[2] || 't=10&cam=tp'}`);
await page.waitForFunction(() => window.__shotReady === true, null, { timeout: 300000 });

const info = await page.evaluate(() => {
  const { scene, camera, eagle, physics, THREE } = window.__debug;
  const out = { camera: camera.position.toArray().map(n => +n.toFixed(2)),
                camQuat: camera.quaternion.toArray().map(n => +n.toFixed(3)),
                eaglePos: eagle.group.position.toArray().map(n => +n.toFixed(2)),
                physicsPos: physics.pos.toArray().map(n => +n.toFixed(2)),
                meshes: [] };
  const v = new THREE.Vector3();
  eagle.group.updateWorldMatrix(true, true);
  let i = 0;
  eagle.group.traverse((o) => {
    if (o.isMesh && i < 12) {
      o.getWorldPosition(v);
      const ndc = v.clone().project(camera);
      out.meshes.push({
        type: o.geometry.type, visible: o.visible,
        world: v.toArray().map(n => +n.toFixed(2)),
        ndc: ndc.toArray().map(n => +n.toFixed(2)),
        scale: o.getWorldScale(new THREE.Vector3()).toArray().map(n => +n.toFixed(3)),
      });
      i++;
    }
  });
  out.meshCount = (() => { let c = 0; eagle.group.traverse(o => { if (o.isMesh) c++; }); return c; })();
  return out;
});
console.log(JSON.stringify(info, null, 1));
await browser.close();
server.close();
