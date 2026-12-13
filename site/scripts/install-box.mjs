// Serves dist and checks the landing install box at a 390px viewport.
// Every install command wraps at its slashes and is never clipped. The Copy
// button sits inside its box and does not cover the command.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve('dist');
const chrome = process.env.CHROME_PATH || '/usr/bin/google-chrome';

function serve(dir) {
  return http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.join(dir, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    else if (!path.extname(file)) {
      if (fs.existsSync(file + '.html')) file += '.html';
      else if (fs.existsSync(path.join(file, 'index.html'))) file = path.join(file, 'index.html');
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.css': 'text/css',
        '.js': 'text/javascript',
        '.svg': 'image/svg+xml',
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg',
        '.woff2': 'font/woff2',
        '.xml': 'application/xml',
      };
      res.setHeader('content-type', types[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    });
  });
}

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('dist/index.html is missing. Run npm run build first.');
  process.exit(1);
}

const server = serve(root);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: chrome,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--mute-audio'],
});

let failed = false;
const lines = [];
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  reducedMotion: 'no-preference',
  deviceScaleFactor: 1,
});
const page = await context.newPage();
const sounds = [];
page.on('request', (request) => {
  if (/\.(wav|mp3)$/.test(request.url())) sounds.push(request.url());
});
await page.goto(base + '/', { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);

const boxes = await page.evaluate(() =>
  [...document.querySelectorAll('.cmd')].map((box) => {
    const text = box.querySelector('.t');
    const button = box.querySelector('.cp');
    if (!text || !button) return { missing: true };
    const b = box.getBoundingClientRect();
    const t = text.getBoundingClientRect();
    const c = button.getBoundingClientRect();
    return {
      missing: false,
      clipped: text.scrollWidth > text.clientWidth + 0.5,
      inside: c.left >= b.left - 0.5 && c.right <= b.right + 0.5 && t.right <= b.right + 0.5,
      overlap: t.right > c.left + 0.5 && t.bottom > c.top && t.top < c.bottom,
      lines: Math.round(t.height / parseFloat(getComputedStyle(text).lineHeight)),
    };
  }),
);
const docWidth = await page.evaluate(() => document.documentElement.scrollWidth);

if (boxes.length < 1) {
  failed = true;
  lines.push(`FAIL expected the hero install box, found ${boxes.length}`);
}
boxes.forEach((box, i) => {
  if (box.missing) {
    failed = true;
    lines.push(`FAIL install box ${i + 1} elements missing`);
    return;
  }
  const ok = !box.clipped && box.inside && !box.overlap;
  if (!ok) failed = true;
  lines.push(
    `${ok ? 'ok  ' : 'FAIL'} box ${i + 1}: ${box.lines} line(s), clipped ${box.clipped}, inside ${box.inside}, overlap ${box.overlap}`,
  );
});
const fits = docWidth <= 390;
if (!fits) failed = true;
lines.push(`${fits ? 'ok  ' : 'FAIL'} document scrollWidth ${docWidth}`);

try {
  const speaker = page.locator('.speaker');
  const waitForMotion = (state) =>
    page.waitForFunction(
      (state) => {
        const tracks = document.querySelector('.speaker')?.getAnimations({ subtree: true });
        return tracks?.length && tracks.every((track) => !track.pending && track.playState === state);
      },
      state,
      { timeout: 5000 },
    );
  await speaker.scrollIntoViewIfNeeded();
  await waitForMotion('running');
  await speaker.evaluate((element) => window.scrollBy(0, element.getBoundingClientRect().bottom + 2));
  await waitForMotion('paused');
  const captionVisible = await page.locator('.relay figcaption').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  });
  if (!captionVisible) {
    throw new Error('expected the caption to remain visible');
  }
  await page.goto(base + '/?t=3.6');
  await waitForMotion('paused');
  const active = await page.locator('.ripple').evaluateAll((rings) =>
    rings.length > 0 && rings.every((ring) => ring.getAnimations()[0]?.effect?.getComputedTiming().progress != null),
  );
  if (!active) throw new Error('staggered rings reset after the first cycle');
  lines.push('ok   speaker pauses above the caption and preserves staggered animation timing');
} catch (error) {
  failed = true;
  lines.push('FAIL speaker: ' + error.message);
}

try {
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, ...args) {
      const context = this.context;
      const initial = Math.max(context.currentTime, when);
      window.clipTime = () => (context.currentTime - initial) * 1000;
      return start.call(this, when, ...args);
    };
  });
  await page.goto(base + '/');
  const preview = page.getByRole('button', { name: 'Play Done sound' });
  await preview.scrollIntoViewIfNeeded({ timeout: 3000 });
  if (sounds.length) throw new Error('loaded audio before a gesture');
  await preview.press('Enter');
  await page.waitForFunction(
    () => document.querySelector('.ripple')?.getAnimations().some((track) => track.effect.getTiming().iterations === 1),
    null,
    { timeout: 3000 },
  );
  await preview.waitFor({ timeout: 3000 });
  if (sounds.length !== 1 || !sounds[0].startsWith(base + '/')) throw new Error('expected one local sample');
  const emma = page.getByRole('button', { name: 'Play Emma voice' });
  const lewis = page.getByRole('button', { name: 'Play Lewis voice' });
  const activeVoice = (name) => page.getByRole('button', { name: 'Stop ' + name + ' voice' });
  const voiceMotion = async () => {
    await page.waitForFunction(
      () => document.querySelector('.ripple')?.getAnimations().find((animation) => {
        const { duration, iterations } = animation.effect.getTiming();
        return iterations === 1 && duration > 2000 && animation.playState === 'running' && animation.currentTime > 0;
      })?.currentTime,
      null,
      { timeout: 3000 },
    );
  };
  const motionStopped = () => page.waitForFunction(
    () => document.querySelector('.speaker').getAnimations({ subtree: true })
      .every((animation) => animation.playState === 'paused'),
    null,
    { timeout: 1500 },
  );
  await emma.press('Enter', { timeout: 3000 });
  await voiceMotion();
  await page.getByRole('button', { name: 'Pause illustration' }).click({ timeout: 3000 });
  await motionStopped();
  if (!(await activeVoice('Emma').isVisible())) throw new Error('pausing motion stopped the voice');
  const pausedAt = await page.evaluate(() => window.clipTime());
  await page.waitForFunction((at) => window.clipTime() >= at + 330, pausedAt, { timeout: 1500 });
  await page.getByRole('button', { name: 'Resume illustration' }).click({ timeout: 3000 });
  await voiceMotion();
  const drift = await page.evaluate(() => {
    const track = document.querySelector('.ripple').getAnimations()
      .find((animation) => animation.effect.getTiming().iterations === 1);
    return Math.abs(track.currentTime - window.clipTime());
  });
  if (!Number.isFinite(drift) || drift > 140) throw new Error('resumed motion is ' + drift + 'ms out of sync');
  await lewis.click({ timeout: 3000 });
  await emma.waitFor({ timeout: 3000 });
  await voiceMotion();
  await page.locator('.speaker').evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().bottom + 2));
  await motionStopped();
  if (!(await activeVoice('Lewis').isVisible())) throw new Error('scrolling cut off the voice');
  await page.locator('.speaker').scrollIntoViewIfNeeded();
  await voiceMotion();
  if (!(await activeVoice('Lewis').isVisible())) throw new Error('voice ended before reduced-motion check');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.motion').waitFor({ state: 'detached', timeout: 3000 });
  if (!(await activeVoice('Lewis').isVisible())) throw new Error('reduced motion stopped playback');
  if (await page.locator('.speaker').evaluate((el) => el.getAnimations({ subtree: true }).length)) {
    throw new Error('the speaker moved during reduced-motion playback');
  }
  await lewis.waitFor({ timeout: 5500 });
  if (await page.locator('.sound-error').textContent()) throw new Error('voice preview failed');
  if (sounds.length !== 3 || sounds.some((url) => !url.startsWith(base + '/'))) {
    throw new Error('the two voice previews must use local files');
  }
  for (const label of ['Request', 'Update']) {
    const pad = page.getByRole('button', { name: 'Play ' + label + ' sound' });
    await pad.click({ timeout: 3000 });
    await pad.waitFor({ timeout: 3000 });
    if (await page.locator('.sound-error').textContent()) throw new Error(label + ' sample failed');
  }
  if (await page.locator('.speaker').evaluate((el) => el.getAnimations({ subtree: true }).length)) {
    throw new Error('the sample moved the speaker under reduced motion');
  }
  if (new Set(sounds).size !== 5) throw new Error('expected two voices and three tones');
  lines.push('ok   two voices and three tones wait for a gesture, drive the speaker and respect reduced motion');
} catch (error) {
  failed = true;
  lines.push('FAIL sounds: ' + error.message);
}

await browser.close();
server.close();
console.log(lines.join('\n'));
console.log(failed ? 'FAIL' : 'PASS');
if (failed) process.exit(1);
