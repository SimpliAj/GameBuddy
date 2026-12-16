// Epic checkout helper. Runs in every frame on Epic's hosts, but only acts
// inside an Epic claim tab:
// - inside a purchase frame that the product page can't reach (another
//   origin), it clicks the confirmation buttons itself and tells the
//   product page's worker when the order is done or a captcha shows;
// - if the whole tab ended up on Epic's sign-in page, it reports "signed out".
(() => {
  if (window.__claimWorkerEpicCheckout) return;
  window.__claimWorkerEpicCheckout = true;

  const W = ClaimWorker;
  const isTop = window.top === window;
  const isLogin = /\/id\/login/.test(location.pathname);
  const isPurchaseFrame = !isTop && /purchase/i.test(location.href);
  if (!isLogin && !isPurchaseFrame) return;

  // Same-origin purchase frames are driven by the product page itself.
  if (isPurchaseFrame) {
    try {
      if (window.top.location.origin === location.origin) return;
    } catch (e) {
      // cross-origin: this script has to do it
    }
  }

  const DONE_TEXT = /thanks for your order|it['’]s all yours|has been added to your library/i;
  const LABELS = ['i accept', 'i agree', 'add to library', 'place order', 'continue'];

  W.getJob().then((job) => {
    if (job?.platform !== 'epic' || job.mode !== 'claim') return;
    if (isLogin && isTop) {
      W.finish([{ key: job.game.key, title: job.game.title, url: job.game.url, status: 'signedOut' }]);
    } else if (isPurchaseFrame) {
      driveCheckout();
    }
  });

  const tell = (event) => chrome.runtime.sendMessage({ action: 'claimWorker:epicFrame', event }).catch(() => {});

  async function driveCheckout() {
    const clicked = new Set();
    let captcha = false;
    const deadline = Date.now() + 12 * 60000;
    while (Date.now() < deadline) {
      if (DONE_TEXT.test(document.body?.innerText || '')) {
        tell('done');
        return;
      }
      if (W.costsMoney(document)) {
        tell('paid');
        return;
      }
      if (W.isCaptchaVisible(document)) {
        if (!captcha) {
          captcha = true;
          tell('captcha');
          W.needsUser('Epic wants a captcha solved');
        }
        await W.sleep(1000);
        continue;
      }
      if (captcha) {
        captcha = false;
        clicked.clear();
        await W.sleep(2500);
        continue;
      }
      const button = W.findButton(document, LABELS.filter((l) => !clicked.has(l)));
      if (button) {
        clicked.add(W.text(button));
        await W.jitter(250, 600);
        W.press(button);
        tell('clicked');
        await W.jitter(900, 1400);
        continue;
      }
      await W.sleep(300);
    }
  }
})();
