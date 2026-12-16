// Epic Games Store claim worker. The background opens one tab per free game
// (forced to English with ?lang=en-US so the button labels below apply) and
// this script walks the "Get" → checkout flow on that page.
(() => {
  if (window.top !== window || window.__claimWorkerEpic) return;
  window.__claimWorkerEpic = true;

  const W = ClaimWorker;
  const PAGE_READY_MS = 45000;
  const CHECKOUT_MS = 60000;
  const USER_WAIT_MS = 10 * 60000;
  const BUY_BUTTON = '[data-testid="purchase-cta-button"], button[class*="BuyButton"], button[class*="buyButton"]';
  const DONE_TEXT = /thanks for your order|it['’]s all yours|has been added to your library/i;
  const CONFIRM_LABELS = ['i accept', 'i agree', 'add to library', 'place order'];

  // News from a cross-origin purchase frame (see epic-checkout.js).
  const frame = { done: false, lastActivity: 0, captcha: false, paid: false };
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action !== 'claimWorker:epicFrame') return;
    frame.lastActivity = Date.now();
    if (msg.event === 'done') frame.done = true;
    if (msg.event === 'captcha') frame.captcha = true;
    if (msg.event === 'paid') frame.paid = true;
  });

  // Epic's header sets isloggedin once it has loaded.
  async function waitForLoginState() {
    for (let i = 0; i < 30; i++) {
      const state = loginState();
      if (state !== null) return state;
      await W.sleep(500);
    }
    return null;
  }

  const loginKnown = waitForLoginState().then((state) => W.reportLogin('epic', state));
  W.getJob().then(async (job) => {
    if (job?.platform !== 'epic') return;
    if (job.mode === 'claim') run(job.game);
    if (job.mode === 'login') {
      await loginKnown;
      W.finish([]);
    }
  });

  async function run(game) {
    const stop = W.startHeartbeat();
    let result;
    try {
      result = await claim(game);
    } catch (e) {
      result = { status: 'failed', note: `script error: ${e.message}` };
    }
    stop();
    await W.finish([{ key: game.key, title: game.title, url: game.url, ...result }]);
  }

  function loginState() {
    const value = document.querySelector('egs-navigation')?.getAttribute('isloggedin');
    return value == null ? null : value === 'true';
  }

  function buyButtons(label) {
    let buttons = [...document.querySelectorAll(BUY_BUTTON)];
    if (buttons.length === 0) buttons = [...document.querySelectorAll('aside button, button')];
    return buttons.filter((b) => W.text(b) === label);
  }

  function readPage() {
    if (/^just a moment/i.test(document.title)) return { kind: 'check' };
    if (loginState() === false) return { kind: 'signedOut' };
    const gate = document.querySelector('[data-testid="content-gate"]');
    if (gate) {
      return /unavailable in your (platform or )?region/i.test(gate.textContent) ? { kind: 'unavailable' } : { kind: 'check' };
    }
    const get = buyButtons('get')[0];
    if (get && !get.disabled) return { kind: 'get', button: get };
    if (buyButtons('in library').length || buyButtons('owned').length) return { kind: 'owned' };
    return { kind: 'loading' };
  }

  async function waitForPage() {
    let deadline = Date.now() + PAGE_READY_MS;
    let askedUser = false;
    let removeBanner = null;
    try {
      while (Date.now() < deadline) {
        const page = readPage();
        if (page.kind === 'check') {
          // Age gate or Cloudflare check: only the user can pass it.
          if (!askedUser) {
            askedUser = true;
            deadline = Date.now() + USER_WAIT_MS;
            removeBanner = W.banner('Game claimer: please complete the check on this page, the claim continues afterwards.');
            await W.needsUser('Epic wants a check completed');
          }
        } else if (page.kind !== 'loading') {
          return page;
        }
        await W.sleep(500);
      }
      return readPage();
    } finally {
      removeBanner?.();
    }
  }

  function isDone(ownedBefore) {
    if (frame.done) return true;
    const docs = W.reachableDocuments();
    if (docs.some((d) => DONE_TEXT.test(d.body?.innerText || ''))) return true;
    if (docs.some((d) => d.querySelector('[id^="launcher-onboard"]'))) return true;
    return buyButtons('in library').length > ownedBefore;
  }

  function findDeviceWarningContinue(docs) {
    for (const doc of docs) {
      for (const dialog of doc.querySelectorAll('[role="dialog"]')) {
        if (/not (supported|compatible)/i.test(dialog.textContent)) {
          const btn = W.findButton(dialog, ['continue']);
          if (btn) return btn;
        }
      }
    }
    return null;
  }

  // The crossed-out regular price next to "Free", for the savings counter.
  function readOriginalPrice() {
    const PRICE = /^\D{0,4}\d[\d.,\s]*\D{0,4}$/;
    for (const el of document.querySelectorAll('s, del, span, div')) {
      if (el.children.length) continue;
      const text = el.textContent.trim();
      if (!text || text.length > 14 || !PRICE.test(text) || !/[€$£¥₺₽]|zł|kr|CHF/.test(text)) continue;
      if (el.tagName === 'S' || el.tagName === 'DEL' || getComputedStyle(el).textDecorationLine.includes('line-through')) return text;
    }
    return '';
  }

  async function claim(game) {
    const page = await waitForPage();
    if (page.kind === 'signedOut') return { status: 'signedOut' };
    if (page.kind === 'unavailable') return { status: 'unavailable', note: 'not available in your region' };
    if (page.kind === 'owned') return { status: 'owned' };
    if (page.kind !== 'get') return { status: 'failed', note: `no "Get" button (${page.kind})` };
    const priceText = readOriginalPrice();

    const ownedBefore = buyButtons('in library').length;
    await W.jitter(300, 900);
    W.press(page.button);

    let deadline = Date.now() + CHECKOUT_MS;
    const clicked = new Set();
    let captchaShown = false;
    let removeBanner = null;
    try {
      while (Date.now() < deadline) {
        if (isDone(ownedBefore)) return { status: 'claimed', priceText };
        if (frame.captcha) {
          frame.captcha = false;
          deadline = Math.max(deadline, Date.now() + USER_WAIT_MS);
        } else if (frame.lastActivity) {
          deadline = Math.max(deadline, frame.lastActivity + 30000);
        }
        const docs = W.reachableDocuments();
        if (frame.paid || docs.some(W.costsMoney)) return { status: 'failed', note: 'not free at checkout, nothing was ordered' };

        if (docs.some(W.isCaptchaVisible)) {
          if (!captchaShown) {
            captchaShown = true;
            deadline = Date.now() + USER_WAIT_MS;
            removeBanner = W.banner('Game claimer: please solve the captcha, the claim continues afterwards.');
            await W.needsUser('Epic wants a captcha solved');
          }
          await W.sleep(1000);
          continue;
        }
        if (captchaShown) {
          // Captcha passed: the step it interrupted may need its button again.
          captchaShown = false;
          removeBanner?.();
          removeBanner = null;
          clicked.clear();
          await W.sleep(2500);
          continue;
        }

        const deviceContinue = findDeviceWarningContinue(docs);
        if (deviceContinue) {
          await W.jitter(200, 500);
          W.press(deviceContinue);
          await W.sleep(800);
          continue;
        }

        // Each confirmation is clicked once: clicking again while Epic's
        // dialog animates can cancel the order.
        const labels = CONFIRM_LABELS.filter((l) => !clicked.has(l));
        let button = null;
        for (const doc of docs) {
          button = W.findButton(doc, labels);
          if (button) break;
        }
        if (button) {
          clicked.add(W.text(button));
          await W.jitter(250, 600);
          W.press(button);
          deadline = Math.max(deadline, Date.now() + 30000);
          await W.jitter(900, 1400);
          continue;
        }
        await W.sleep(300);
      }
    } finally {
      removeBanner?.();
    }
    return { status: 'failed', note: captchaShown ? 'captcha not solved in time' : `checkout did not finish (clicked: ${[...clicked].join(', ') || 'nothing'})` };
  }
})();
