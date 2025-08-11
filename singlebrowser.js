const puppeteer = require('puppeteer');
const path = require('path');

const JANUS_URL = 'https://janus.arafinahmed.com/janusdemo/demos/videocall.html';
const CHROME_PATH = '/usr/bin/chromium-browser';
const VIDEO_FILE = './fixed_video1.y4m';

const NUM_PAIRS = 6;
const BETWEEN_PAIRS_MS = 1000;
const WAIT_TIMEOUT = 120000;
const SOFT_TIMEOUT = 30000;

// flip this to true for headless runs
const HEADLESS = false;

const metrics = { tabsLaunched: 0, callsEstablished: 0, connections: [] };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const printLine = (line) => process.stdout.write(line + '\n');

async function launchBrowser() {
  return puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: false,
    defaultViewport: null,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-video-capture=${path.resolve(VIDEO_FILE)}`,
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--mute-audio',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=CalculateNativeWinOcclusion',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
}

function wirePageLogging(page, label) {
  page.on('console', (msg) => {
    const text = msg.text?.() || String(msg);
    printLine(`[${label}] ${text}`);
  });
  page.on('pageerror', (err) => printLine(`[${label}] pageerror: ${err?.message || err}`));
  page.on('requestfailed', (req) => printLine(
    `[${label}] requestfailed: ${req.url()} ${req.failure()?.errorText || ''}`
  ));
}

async function preventThrottling(page) {
  const cdp = await page.target().createCDPSession();
  // Pretend user is active + screen unlocked
  await cdp.send('Emulation.setIdleOverride', { isUserActive: true, isScreenUnlocked: true }).catch(()=>{});
  // Pretend page has focus
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(()=>{});
  // Keep lifecycle "active"
  await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(()=>{});
  // In headful runs, bring to front so Chrome won’t occlude
  if (!HEADLESS) { try { await page.bringToFront(); } catch {} }
}

async function openDemoPage(browser, username, label) {
  const page = await browser.newPage();
  wirePageLogging(page, label);
  await preventThrottling(page);

  metrics.tabsLaunched += 1;
  printLine(`tabs: ${metrics.tabsLaunched}`);

  await page.goto(JANUS_URL, { waitUntil: 'domcontentloaded', timeout: WAIT_TIMEOUT });

  // Optional "Start" button (demo sometimes shows it)
  try {
    await page.waitForSelector('#start', { visible: true, timeout: 5000 });
    await page.click('#start');
  } catch {}

  await page.waitForSelector('#username', { visible: true, timeout: WAIT_TIMEOUT });
  await page.click('#username', { clickCount: 3 });
  await page.type('#username', username);

  await page.waitForFunction(() => {
    const btn = document.querySelector('#register');
    return btn && !btn.disabled && btn.offsetParent !== null;
  }, { timeout: WAIT_TIMEOUT });
  await page.evaluate(() => document.querySelector('#register').click());

  await injectRemoteWatcher(page);
  return page;
}

async function injectRemoteWatcher(page) {
  await page.evaluate(() => {
    if (window.__remoteWatcherInstalled) return;
    window.__remoteWatcherInstalled = true;

    window.__remoteVideoReady = false;
    window.__remoteVideoSoftReady = false;

    const markHard = () => { window.__remoteVideoReady = true; };
    const markSoft = () => { if (!window.__remoteVideoReady) window.__remoteVideoSoftReady = true; };

    const ensurePlayable = (v) => { try { v.muted = true; v.autoplay = true; v.playsInline = true; v.play().catch(()=>{}); } catch {} };
    const hookVideo = (v) => {
      if (!v || v.__watched) return;
      v.__watched = true;
      ensurePlayable(v);
      const check = () => { if (v.videoWidth > 0 && v.videoHeight > 0) markHard(); };
      v.addEventListener('loadeddata', check);
      v.addEventListener('playing', check);
      v.addEventListener('resize', check);
      check();
    };

    new MutationObserver(muts => {
      muts.forEach(m => {
        m.addedNodes && m.addedNodes.forEach(n => {
          if (n.tagName === 'VIDEO') hookVideo(n);
          if (n.querySelectorAll) n.querySelectorAll('video').forEach(hookVideo);
        });
      });
    }).observe(document.body || document.documentElement, { childList: true, subtree: true });

    document.querySelectorAll('video').forEach(hookVideo);

    setInterval(() => {
      const sized = [...document.querySelectorAll('video')].some(v => v.videoWidth > 0 && v.videoHeight > 0);
      if (sized) markHard();
    }, 1000);

    try {
      const wrap = (fn) => (...args) => {
        try {
          const str = args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
          if (/webrtcup/i.test(str) || /started receiving our (video|audio)/i.test(str)) markSoft();
        } catch {}
        return fn.apply(null, args);
      };
      if (window.Janus) {
        if (typeof Janus.log === 'function') Janus.log = wrap(Janus.log);
        if (typeof Janus.debug === 'function') Janus.debug = wrap(Janus.debug);
        if (typeof Janus.warn === 'function') Janus.warn = wrap(Janus.warn);
      } else {
        console.log = wrap(console.log.bind(console));
        console.info = wrap(console.info.bind(console));
      }
    } catch {}
  });
}

async function armAutoAnswer(page) {
  await page.evaluate(() => {
    const clickAnswer = () => {
      const btn = [...document.querySelectorAll('button')].find(b =>
        /answer/i.test(b.textContent || '') && b.offsetParent !== null);
      if (btn) btn.click();
    };
    clickAnswer();
    const iv = setInterval(clickAnswer, 300);
    setTimeout(() => clearInterval(iv), 60000);
  });
}

async function placeCall(page, calleeName) {
  await page.waitForSelector('#peer', { visible: true, timeout: WAIT_TIMEOUT });
  await page.click('#peer', { clickCount: 3 });
  await page.type('#peer', calleeName);

  await page.waitForFunction(() => {
    const btn = document.querySelector('#call');
    return btn && !btn.disabled && btn.offsetParent !== null;
  }, { timeout: WAIT_TIMEOUT });
  await page.evaluate(() => document.querySelector('#call').click());
}

// returns 'hard' | 'soft' | throws
async function waitForRemoteVideo(page) {
  const hard = page.waitForFunction(() => {
    if (window.__remoteVideoReady) return true;
    const sized = Array.from(document.querySelectorAll('video')).some(v => v.videoWidth > 0 && v.videoHeight > 0);
    return sized;
  }, { timeout: WAIT_TIMEOUT }).then(() => 'hard');

  const soft = page.waitForFunction(() => window.__remoteVideoSoftReady === true, { timeout: SOFT_TIMEOUT })
    .then(() => 'soft')
    .catch(() => null);

  const first = await Promise.race([hard, soft]);
  if (first) return first;
  try { await hard; return 'hard'; } catch {}
  return 'soft';
}

async function createPair(browser, i, callerName, calleeName) {
  printLine(`dialing [pair ${i}]: ${callerName} -> ${calleeName}`);

  const callee = await openDemoPage(browser, calleeName, `callee-${i}`);
  await armAutoAnswer(callee);

  const caller = await openDemoPage(browser, callerName, `caller-${i}`);
  await placeCall(caller, calleeName);

  const results = await Promise.allSettled([waitForRemoteVideo(caller), waitForRemoteVideo(callee)]);
  const rc = results[0].status === 'fulfilled' ? results[0].value : null;
  const rl = results[1].status === 'fulfilled' ? results[1].value : null;

  const ok = (s) => s === 'hard' || s === 'soft';
  if (ok(rc) && ok(rl)) return (rc === 'hard' && rl === 'hard') ? 'OK' : 'SOFT-OK';
  return 'FAIL';
}

(async () => {
  const browser = await launchBrowser();

  const finish = () => {
    printLine(`\nTabs launched: ${metrics.tabsLaunched}`);
    printLine(`Calls established: ${metrics.callsEstablished}/${NUM_PAIRS}`);
    printLine('Connections:');
    metrics.connections.forEach(c => printLine(`  ${c.caller} -> ${c.callee} [${c.status}]`));
  };

  process.on('SIGINT', () => { printLine('\n^C received. Partial summary:'); finish(); process.exit(0); });

  try {
    for (let i = 1; i <= NUM_PAIRS; i++) {
      const ts = Date.now();
      const caller = `caller${i}${ts}`;
      const callee = `callee${i}${ts}`;

      let status = 'FAIL';
      try {
        status = await createPair(browser, i, caller, callee);
      } catch {
        status = 'FAIL';
      }

      if (status !== 'FAIL') metrics.callsEstablished += 1;
      metrics.connections.push({ pair: i, caller, callee, status });

      printLine(`connected [pair ${i}]: ${caller} -> ${callee} [${status}]`);
      if (i < NUM_PAIRS) await sleep(BETWEEN_PAIRS_MS);
    }
  } finally {
    printLine('\n=== Summary ===');
    finish();
    // await browser.close();
  }
})();