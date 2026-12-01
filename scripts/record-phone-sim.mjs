// Records the "phone simulation" video: the real app (Urdu, phone size) inside a phone frame, with an
// English caption panel and narration, 1280x720.
//
//   npm run build && npm run build --workspace @erp/web
//   powershell -ExecutionPolicy Bypass -File scripts/make-voice-en.ps1 -Dir docs/demo/voice-phone-sim
//   node scripts/record-phone-sim.mjs        -> docs/demo/shop-erp-phone-simulation.mp4
//   node scripts/record-phone-sim.mjs --shots also saves a screenshot per step to docs/demo/phone-sim-shots/
//
// Like scripts/record-howto.mjs: an empty "<DATABASE_URL db>_demo" database, the API on port 3101,
// the installed Chrome (playwright-core), CDP screencast frames, ffmpeg for the MP4 with narration and
// the music bed. The shop, people and amounts are made up. No AI key is set: the purchase bill uses the
// recorded demo reading, and a second photo shows what happens when nothing can be read.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PrismaClient } from '@prisma/client';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = join(root, 'apps/api');
const outDir = join(root, 'docs/demo');
const voiceDir = join(outDir, 'voice-phone-sim');
const musicFile = join(outDir, 'music/howto-bed.mp3');
const OUT = join(outDir, 'shop-erp-phone-simulation.mp4');
const SHOTS = process.argv.includes('--shots') ? join(outDir, 'phone-sim-shots') : null;
const PORT = 3101;
const BASE = `http://localhost:${PORT}`;
// Demo-only login for the throwaway demo database (typed into a masked field).
const OWNER = { phone: '03001234567', password: 'demo-owner-2026', name: 'Haji Bilal' };
const SHOP = 'Noor Sanitary & Electric';
// Button and label text as the app shows it in Urdu (apps/web/src/i18n.tsx).
const UI = {
  upload: 'بل پڑھیں', review: 'بل چیک کریں', addLine: 'لائن شامل کریں', written: 'کاغذ پر لکھا', searchProduct: 'پروڈکٹ تلاش کریں', qty: 'مقدار', rate: 'ریٹ', ok: 'ٹھیک ہے',
  confirmIn: 'خریداری محفوظ کریں (اسٹاک اِن)', doneIn: 'خریداری محفوظ ہو گئی', zoomIn: 'بڑا کریں', close: 'بند کریں', aiOwnGemini: 'اپنی Gemini کی', consentGive: 'میں اجازت دیتا ہوں', openAi: 'AI سیٹنگ',
};
// One caption per narration clip, in order: [title, short text]
const CAPTIONS = [
  ['', ''],
  ['Open the app and log in', 'On the phone, open the app link. Log in with the owner\'s phone number and password.'],
  ['Home: today at a glance', 'Stock value, purchases, sales and profit. Tap Purchase for a supplier bill.'],
  ['Photo of the bill', 'Camera or gallery. Paper flat, good light, whole page. Then "Read the bill".'],
  ['AI reads every line', 'Item, quantity and rate are read from the photo. (Simulation: recorded reading.)'],
  ['Check each line', 'Every line shows its own piece of the photo. Warnings show what to check.'],
  ['Zoom into the photo', 'Tap the photo for full screen; zoom in for small writing.'],
  ['Add a missed line', 'Search the product, type the quantity and the rate.'],
  ['Save: stock goes up', 'When the total matches the bill, save. Stock is updated at once.'],
  ['When AI is not set up', 'The photo still uploads, nothing is read. The app says why; type the lines in.'],
  ['Turn on AI reading', 'Owner: AI settings, choose Gemini or OpenAI, add the key, give permission once.'],
  ['', ''],
  ['', ''],
];
const clip = (n) => join(voiceDir, `step-${String(n).padStart(2, '0')}.mp3`);
const clipSeconds = (n) => (existsSync(clip(n)) ? Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clip(n)]).toString().trim()) : 0);

function env() {
  const vars = {};
  for (const line of readFileSync(join(api, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}
const fileEnv = env();
const demoUrl = new URL(fileEnv.DATABASE_URL);
const demoDb = demoUrl.pathname.slice(1) + '_demo';
demoUrl.pathname = '/' + demoDb;

/** Empty demo database (migrated, no rows). */
async function prepareDatabase() {
  const admin = new URL(fileEnv.DATABASE_URL);
  admin.pathname = '/postgres';
  const a = new PrismaClient({ datasources: { db: { url: admin.toString() } } });
  const exists = await a.$queryRawUnsafe(`SELECT 1 FROM pg_database WHERE datname = '${demoDb}'`);
  if (exists.length === 0) await a.$executeRawUnsafe(`CREATE DATABASE "${demoDb}"`);
  await a.$disconnect();
  execFileSync(process.execPath, [join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', join(api, 'prisma/schema.prisma')], {
    env: { ...process.env, DATABASE_URL: demoUrl.toString() },
    stdio: 'ignore',
  });
  const db = new PrismaClient({ datasources: { db: { url: demoUrl.toString() } } });
  const tables = await db.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`);
  await db.$disconnect();
}

const tmpBase = join(tmpdir(), 'erp-phone-sim');
async function startServer() {
  rmSync(tmpBase, { recursive: true, force: true });
  mkdirSync(tmpBase, { recursive: true });
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: api,
    env: {
      ...process.env,
      DATABASE_URL: demoUrl.toString(),
      JWT_SECRET: fileEnv.JWT_SECRET,
      PORT: String(PORT),
      SETUP_ENABLED: 'true',
      SIGNUP_ENABLED: 'false',
      HOSTED_AI_PROVIDER: 'none',
      // lets the AI settings screen offer "own key" (nothing is saved in the video)
      AI_KEY_SECRET: randomBytes(32).toString('hex'),
      STORAGE_DIR: join(tmpBase, 'storage'),
      BACKUP_DIR: join(tmpBase, 'backups'),
      BACKUP_ENABLED: 'false',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if ((await r.json()).db === 'up') return child;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('demo server did not start');
}

/** Shop, opening stock, a supplier, a customer and the product for the missed line, through the API. */
async function seed() {
  const s = await fetch(`${BASE}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shopName: SHOP, ownerName: OWNER.name, phone: OWNER.phone, password: OWNER.password }) });
  if (!s.ok) throw new Error(`setup: ${await s.text()}`);
  const login = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: OWNER.phone, password: OWNER.password }) })).json();
  const auth = { authorization: `Bearer ${login.accessToken}` };
  const call = async (m, p, b) => {
    const r = await fetch(`${BASE}/api${p}`, { method: m, headers: { ...auth, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined });
    const j = await r.json();
    if (!r.ok) throw new Error(`${p}: ${JSON.stringify(j)}`);
    return j;
  };
  const csv = [
    'name,category,unit,qty,cost,sale price,min level',
    'PVC Pipe 1 inch – 10 ft,Plumbing,pcs,20,450,650,15',
    'Elbow Joint 1 inch,Plumbing,pcs,40,35,60,30',
    'Ceiling Fan 48 inch,Electrical,pcs,0,3850,4800,4',
    'Switch Board 8-gang,Electrical,pcs,8,600,780,10',
    'Ball Valve ½ inch,Sanitary,pcs,12,260,340,10',
    'Gate Valve 1 inch,Sanitary,pcs,9,1050,1350,6',
    'Tee Joint ¾ inch,Plumbing,pcs,45,30,45,40',
    'Copper Wire 7/29 – coil,Electrical,roll,3,9800,11500,5',
    'Tea Cup Set 6 pcs,Crockery,set,14,900,1300,6',
  ].join('\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'opening-stock.csv');
  const r = await fetch(`${BASE}/api/opening-stock`, { method: 'POST', headers: auth, body: form });
  if (!r.ok) throw new Error(`opening-stock: ${await r.text()}`);
  await call('POST', '/products', { name: 'Dinner Set 24 pcs', baseUnit: 'set', purchasePricePaisa: 750000, salePricePaisa: 950000, minLevel: 2 });
  await call('POST', '/parties', { name: 'Al-Madina Sanitary Store', type: 'SUPPLIER', phone: '042-37111111' });
  await call('POST', '/parties', { name: 'Rana Builders', type: 'CUSTOMER', phone: '0300-7654321', openingBalancePaisa: 1200000 });
}

// The stage: phone frame (left) with the app in an iframe, caption panel (right), full-screen cards.
const STAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;overflow:hidden}
  body{background:radial-gradient(circle at 25% 30%,#25307a,#0b0f2a 70%);font-family:'Segoe UI',system-ui,sans-serif;color:#fff}
  .phone{position:absolute;left:120px;top:14px;width:375px;height:666px;padding:12px;border-radius:46px;background:#05060d;box-shadow:0 0 0 2px #2b3360,0 30px 60px rgba(0,0,0,.55)}
  .phone iframe{width:375px;height:666px;border:0;border-radius:34px;display:block;background:#0f1220}
  .notch{position:absolute;left:50%;top:12px;width:120px;height:22px;margin-left:-60px;background:#05060d;border-radius:0 0 14px 14px;z-index:2}
  #cap{position:absolute;left:600px;top:150px;width:600px;transition:opacity .4s,transform .4s;opacity:0;transform:translateY(10px)}
  #cap.on{opacity:1;transform:none}
  #cap .n{font-size:15px;letter-spacing:.16em;color:#9fb0ff;font-weight:700}
  #cap .t{font-size:40px;font-weight:700;line-height:1.15;margin:10px 0 16px}
  #cap .d{font-size:22px;line-height:1.5;color:#d3d9ff}
  .badge{position:absolute;left:600px;bottom:34px;font-size:14px;color:#8d97cf;letter-spacing:.04em}
  .brand{position:absolute;left:600px;top:46px;font-size:15px;letter-spacing:.22em;color:#9fb0ff;font-weight:700}
  #card{position:fixed;inset:0;z-index:10;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;text-align:center;
    background:radial-gradient(circle at 30% 35%,#2a3486,#0d1130 72%);transition:opacity .8s;opacity:0;pointer-events:none}
  #card.on{opacity:1}
  #card .k{font-size:15px;letter-spacing:.22em;color:#9fb0ff;text-transform:uppercase;font-weight:700}
  #card h1{margin:0;font-size:56px}
  #card h2{margin:0;font-size:30px;font-weight:600}
  #card p{margin:0;font-size:20px;color:#c9d0f5;max-width:900px;line-height:1.5}
  #card .f{position:absolute;bottom:28px;font-size:13px;color:#8d97cf}
  .net{display:flex;align-items:center;gap:26px;margin:18px 0 6px}
  .dev{width:190px;padding:18px 12px;border-radius:18px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);font-size:17px;line-height:1.4}
  .dev b{display:block;font-size:22px;margin-bottom:4px}
  .arrow{font-size:30px;color:#9fb0ff}
  .hx-ring{position:fixed;z-index:5;border:3px solid #ffb400;border-radius:16px;box-shadow:0 0 0 6px rgba(255,180,0,.18),0 0 24px rgba(255,180,0,.35);pointer-events:none;opacity:0;transition:opacity .35s}
  .hx-ring.on{opacity:1}
  .hx-tap{position:fixed;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:rgba(255,212,0,.5);border:3px solid #ffd400;pointer-events:none;z-index:6;transition:transform .35s,opacity .35s}
</style></head><body>
  <div class="brand">SHOP ERP · ON A PHONE</div>
  <div class="phone"><div class="notch"></div><iframe id="app" src="${BASE}/#/home"></iframe></div>
  <div id="cap"><div class="n"></div><div class="t"></div><div class="d"></div></div>
  <div class="badge">Simulation with a made-up demo shop · Quantum Synergy Solutions</div>
  <div id="card"></div>
</body></html>`;

let dbgPage = null;
const errors = [];
async function record() {
  mkdirSync(outDir, { recursive: true });
  if (SHOTS) {
    rmSync(SHOTS, { recursive: true, force: true });
    mkdirSync(SHOTS, { recursive: true });
  }
  const framesDir = join(tmpBase, 'frames');
  mkdirSync(framesDir, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ur-PK', timezoneId: 'Asia/Karachi' });
  await context.addInitScript(() => {
    try {
      localStorage.setItem('erp.lang', 'ur');
    } catch {
      /* ignore */
    }
  });
  // the stage is served from the app's own origin, so the iframe is same-origin
  await context.route(`${BASE}/__sim`, (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: STAGE }));
  const page = await context.newPage();
  dbgPage = page;
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  page.on('popup', (p) => p.close().catch(() => {}));
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = join(framesDir, `f${String(frames.length).padStart(6, '0')}.jpg`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ file, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });

  await page.goto(`${BASE}/__sim`);
  const app = page.frameLocator('#app');
  const appFrame = () => page.frames().find((f) => f !== page.mainFrame());
  await app.locator('input[autocomplete="username"]').waitFor({ timeout: 30000 });
  await appFrame().evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 1280, maxHeight: 720, everyNthFrame: 1 });

  let n = 0;
  let talkingUntil = 0;
  const cues = [];
  const card = (html) =>
    page.evaluate((h) => {
      const k = document.getElementById('card');
      if (h != null) k.innerHTML = h;
      k.classList.toggle('on', h != null);
    }, html);
  const caption = (num, title, text) =>
    page.evaluate(([nn, tt, dd]) => {
      const c = document.getElementById('cap');
      if (!tt) return c.classList.remove('on');
      c.classList.remove('on');
      setTimeout(() => {
        c.querySelector('.n').textContent = nn;
        c.querySelector('.t').textContent = tt;
        c.querySelector('.d').textContent = dd;
        c.classList.add('on');
      }, 250);
    }, [num, title, text]);
  const steps = CAPTIONS.filter(([t]) => t).length;
  /** Next caption + narration clip; waits for the narration unless `overlap` (actions play during it). */
  const say = async (ms = 2600, { overlap = false, noCaption = false } = {}) => {
    n++;
    const wait = talkingUntil - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    if (!noCaption) await caption(`STEP ${n - 1} OF ${steps}`, CAPTIONS[n - 1][0], CAPTIONS[n - 1][1]);
    const at = Date.now() / 1000 + 0.03;
    const dur = clipSeconds(n);
    if (dur) {
      cues.push({ n, file: clip(n), at });
      talkingUntil = Date.now() + (dur + 0.6) * 1000;
      if (!overlap) ms = Math.max(ms, (dur + 0.8) * 1000);
    }
    if (SHOTS) await page.waitForTimeout(600).then(() => page.screenshot({ path: join(SHOTS, `step-${String(n).padStart(2, '0')}.png`) }));
    await page.waitForTimeout(ms);
  };
  const waitTalk = async (extra = 0) => {
    const w = talkingUntil + extra - Date.now();
    if (w > 0) await page.waitForTimeout(w);
  };
  const mark = (x, y) =>
    page.evaluate(([px, py]) => {
      const d = document.createElement('div');
      d.className = 'hx-tap';
      d.style.left = px + 'px';
      d.style.top = py + 'px';
      document.body.appendChild(d);
      setTimeout(() => { d.style.transform = 'scale(1.6)'; d.style.opacity = '0'; }, 280);
      setTimeout(() => d.remove(), 900);
    }, [x, y]);
  const tap = async (loc, pause = 800) => {
    await loc.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const b = await loc.boundingBox();
    if (b) {
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
      await mark(b.x + b.width / 2, b.y + b.height / 2);
    }
    await page.waitForTimeout(380);
    await loc.click();
    await page.waitForTimeout(pause);
  };
  const type = async (loc, text, delay = 75) => {
    await tap(loc, 200);
    await loc.fill('');
    await loc.pressSequentially(text, { delay });
    await page.waitForTimeout(450);
  };
  const scroll = async (px, ms = 1200) => {
    await page.mouse.move(307, 380);
    const stepsN = Math.max(1, Math.round(Math.abs(px) / 120));
    for (let i = 0; i < stepsN; i++) {
      await page.mouse.wheel(0, px / stepsN);
      await page.waitForTimeout(60);
    }
    await page.waitForTimeout(ms);
  };
  /** Yellow ring around something in the app (the screencast shows no pointer). */
  const point = async (loc, ms = 2000) => {
    const el = loc.first();
    if (!(await el.count())) return page.waitForTimeout(ms);
    await el.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await page.waitForTimeout(600);
    const b = await el.boundingBox();
    if (b) {
      // keep the ring inside the phone screen
      const x = Math.max(b.x, 132), y = Math.max(b.y, 26), r = Math.min(b.x + b.width, 507), btm = Math.min(b.y + b.height, 692);
      await page.evaluate(([x1, y1, w, h, t]) => {
        const d = document.createElement('div');
        d.className = 'hx-ring';
        Object.assign(d.style, { left: x1 - 5 + 'px', top: y1 - 5 + 'px', width: w + 10 + 'px', height: h + 10 + 'px' });
        document.body.appendChild(d);
        requestAnimationFrame(() => d.classList.add('on'));
        setTimeout(() => d.classList.remove('on'), t - 350);
        setTimeout(() => d.remove(), t);
      }, [x, y, r - x, btm - y, ms]);
    }
    await page.waitForTimeout(ms);
  };
  const toTop = async () => {
    await appFrame().evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
    await page.waitForTimeout(600);
  };
  const go = async (hash) => {
    await appFrame().evaluate((h) => (location.hash = h), hash);
    await page.waitForTimeout(900);
  };

  // 1. Title card
  await card(`<div class="k">Quantum Synergy Solutions</div><h1>Shop ERP on a phone</h1><h2>How a bill photo becomes stock</h2><p>A simulation with a made-up demo shop</p>`);
  await page.waitForTimeout(1200);
  await say(4000, { noCaption: true });
  await card(null);
  await page.waitForTimeout(900);

  // 2. Log in
  await say(1200, { overlap: true });
  await type(app.locator('input[autocomplete="username"]'), OWNER.phone);
  await type(app.locator('input[autocomplete="current-password"]'), OWNER.password, 45);
  await waitTalk(-600);
  await tap(app.locator('button.auth-cta'), 400);
  await app.locator('a.bigbtn.in').waitFor({ timeout: 20000 });
  await appFrame().evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);

  // 3. Home
  await say(1000, { overlap: true });
  await point(app.locator('main.body > .card').first(), 3000);
  await point(app.locator('a.bigbtn.in'), 2200);
  await waitTalk(-300);
  await tap(app.locator('a.bigbtn.in'), 1200);

  // 4. Photo of the bill
  await say(1500, { overlap: true });
  await point(app.locator('button.drop'), 2400);
  await app.locator('input[type=file]').setInputFiles(join(api, 'demo-fixtures/purchase-bill.png'));
  await page.waitForTimeout(2200);
  await waitTalk(-400);
  await tap(app.getByRole('button', { name: UI.upload }), 300);

  // 5. Reading
  await say(1000, { overlap: true });
  await app.getByText(UI.review).first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  await waitTalk(200);

  // 6. Lines with their photo pieces
  await say(1000, { overlap: true });
  await point(app.locator('.banner.bad'), 2600);
  await scroll(420, 900);
  await point(app.locator('.ln').first(), 2600);
  await waitTalk(300);

  // 7. Full-screen photo, zoom
  await toTop();
  await say(800, { overlap: true });
  await tap(app.locator('button.link', { hasText: 'صفحہ' }), 900);
  await tap(app.locator('button.photo-btn').first(), 1000);
  await tap(app.getByRole('button', { name: UI.zoomIn }), 500);
  await tap(app.getByRole('button', { name: UI.zoomIn }), 900);
  await page.mouse.move(307, 400);
  await page.mouse.wheel(0, 260);
  await page.waitForTimeout(900);
  await page.mouse.wheel(220, 0);
  await page.waitForTimeout(1000);
  await waitTalk(-300);
  await tap(app.getByRole('button', { name: UI.close }), 700);
  await tap(app.locator('button.link', { hasText: 'صفحہ' }), 700);

  // 8. Add the missed row 5
  await say(1200, { overlap: true });
  await tap(app.getByRole('button', { name: UI.addLine }), 1000);
  await type(app.locator('.sheet').getByLabel(UI.written), 'Dinner set 24pc', 55);
  await type(app.locator('.sheet').getByPlaceholder(UI.searchProduct), 'dinner', 90);
  await page.waitForTimeout(1100);
  await tap(app.locator('.sheet .list button.item', { hasText: 'Dinner Set 24 pcs' }), 800);
  await type(app.locator('.sheet').getByLabel(UI.qty), '6');
  await type(app.locator('.sheet').getByLabel(UI.rate), '7500');
  await page.waitForTimeout(500);
  await tap(app.locator('.sheet').getByRole('button', { name: UI.ok }), 1400);
  await waitTalk(200);

  // 9. Totals match, save, stock up
  await say(1000, { overlap: true });
  await point(app.locator('.card.total'), 2400);
  await waitTalk(-1200);
  await tap(app.getByRole('button', { name: UI.confirmIn }), 2000);
  await app.getByText(UI.doneIn).waitFor();
  await page.waitForTimeout(1200);
  await scroll(300, 1600);
  await waitTalk(400);

  // 10. A photo nothing can be read from (no AI key in this demo)
  await go('#/scan/new?type=PURCHASE');
  await app.locator('input[type=file]').setInputFiles(join(tmpBase, 'unread-bill.jpg'));
  await page.waitForTimeout(1400);
  await tap(app.getByRole('button', { name: UI.upload }), 300);
  await app.locator('.empty-bill').waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);
  await say(1500, { overlap: true });
  await point(app.locator('.empty-bill h2'), 2800);
  await point(app.locator('.empty-bill p'), 3200);
  await point(app.locator('.empty-bill .acts .cta').first(), 2400);
  await waitTalk(-300);

  // 11. AI settings
  await tap(app.getByRole('button', { name: UI.openAi }), 1500);
  await say(1200, { overlap: true });
  await scroll(500, 900);
  await tap(app.locator('label.item', { hasText: UI.aiOwnGemini }), 900);
  await point(app.locator('input[type=password]'), 2400);
  await toTop();
  await point(app.getByRole('button', { name: UI.consentGive }), 2600);
  await waitTalk(300);

  // 12. Desktop + phones
  await caption('', '', '');
  await card(`<div class="k">One shop, every device</div><h2>Windows app on the shop computer · phones on the same Wi-Fi</h2>
    <div class="net"><div class="dev"><b>Shop PC</b>Shop ERP app<br>all data stays here</div><div class="arrow">⇄ Wi-Fi ⇄</div><div class="dev"><b>Phones</b>open http://&lt;PC address&gt;:3000<br>photo bills at the counter</div></div>
    <p>Or use the online version from anywhere: shop-inventory-erp.vercel.app/app</p>`);
  await page.waitForTimeout(800);
  await say(3000, { noCaption: true });
  await waitTalk(600);

  // 13. Closing card
  await card(`<div class="k">Shop ERP</div><h1>Thank you</h1><p>For help or questions, contact Quantum Synergy Solutions</p><div class="f">Simulation with a made-up demo shop · AI reading needs an AI key</div>`);
  await page.waitForTimeout(700);
  await say(3500, { noCaption: true });
  await waitTalk(1500);

  await cdp.send('Page.stopScreencast');
  const end = Date.now() / 1000;
  await context.close();
  await browser.close();
  const fwd = (p) => p.split('\\').join('/');
  // constant 25 fps from the wall-clock frame times (same as record-howto.mjs)
  const FPS = 25;
  const t0 = frames[0].t;
  const total = Math.ceil((end - t0) * FPS);
  const list = [];
  let j = 0;
  let cur = 0;
  let run = 0;
  for (let k = 0; k < total; k++) {
    while (j + 1 < frames.length && frames[j + 1].t <= t0 + k / FPS) j++;
    if (j !== cur && run) {
      list.push(`file '${fwd(frames[cur].file)}'\nduration ${(run / FPS).toFixed(2)}`);
      run = 0;
    }
    cur = j;
    run++;
  }
  list.push(`file '${fwd(frames[cur].file)}'\nduration ${(run / FPS).toFixed(2)}`);
  list.push(`file '${fwd(frames[cur].file)}'`);
  const listFile = join(framesDir, 'list.txt');
  writeFileSync(listFile, list.join('\n') + '\n');
  console.log(`${frames.length} frames, ${(end - t0).toFixed(1)} s, ${cues.length} narration clips`);
  if (errors.length) console.log('page errors:', errors);
  return { listFile, cues, start: t0, length: end - t0 };
}

await prepareDatabase();
const server = await startServer();
let rec;
try {
  await seed();
  // a bill photo with no recorded reading: the demo sale bill, cropped (a different file)
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', join(api, 'demo-fixtures/sale-bill.png'), '-vf', 'crop=iw*0.94:ih*0.94:iw*0.03:ih*0.03', join(tmpBase, 'unread-bill.jpg')]);
  rec = await record();
} catch (e) {
  await dbgPage?.screenshot({ path: join(tmpBase, 'failed.png') }).catch(() => {});
  console.log('screen at failure:', join(tmpBase, 'failed.png'), 'page errors:', errors);
  throw e;
} finally {
  server.kill();
}

// Narration at the caption times; music bed under it, ducked by the voice (as in record-howto.mjs).
const args = ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', rec.listFile];
for (const c of rec.cues) args.push('-i', c.file);
const music = existsSync(musicFile);
if (music) args.push('-stream_loop', '-1', '-i', musicFile);
const filters = [];
rec.cues.forEach((c, i) => {
  const ms = Math.max(0, Math.round((c.at - rec.start) * 1000));
  filters.push(`[${i + 1}:a]aresample=44100,aformat=channel_layouts=stereo,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,adelay=${ms}|${ms}[a${i}]`);
});
filters.push(`${rec.cues.map((_, i) => `[a${i}]`).join('')}amix=inputs=${rec.cues.length}:normalize=0:duration=longest,apad[vmix]`);
filters.push('[vmix]asplit=2[voice][key]');
const L = rec.length.toFixed(2);
if (music) {
  const m = rec.cues.length + 1;
  filters.push(`[${m}:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${L},volume=-8.5dB,afade=t=in:st=0:d=3,afade=t=out:st=${(rec.length - 4).toFixed(2)}:d=4[bed]`);
  filters.push('[bed][key]sidechaincompress=threshold=0.05:ratio=3:attack=50:release=800:makeup=1[duck]');
  filters.push(`[voice][duck]amix=inputs=2:normalize=0:duration=first,atrim=0:${L},alimiter=limit=0.95[aout]`);
} else {
  filters.push(`[voice]atrim=0:${L}[aout]`);
  filters.push('[key]anullsink');
}
args.push('-filter_complex', filters.join(';'), '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '160k', '-ar', '44100');
args.push('-vf', 'fps=25,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-movflags', '+faststart', '-shortest', OUT);
execFileSync('ffmpeg', args, { stdio: 'inherit' });
rmSync(join(tmpBase, 'frames'), { recursive: true, force: true });
console.log(existsSync(OUT) ? `video: ${OUT}` : 'MP4 not created');
