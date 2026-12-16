// Shared helpers for claim worker tabs. Loaded before each store worker.
// A worker tab is a background tab the extension opened for one claim job;
// on every other page these scripts stay idle.

// var, not const: injecting this file twice into one frame must not throw.
var ClaimWorker = globalThis.ClaimWorker || (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (min, max) => sleep(min + Math.random() * (max - min));

  async function getJob() {
    for (let i = 0; i < 5; i++) {
      try {
        return await chrome.runtime.sendMessage({ action: 'claimWorker:getJob' });
      } catch (e) {
        await sleep(500); // background still starting up
      }
    }
    return null;
  }

  // Keeps the background awake and its timeout fresh while a job runs.
  function startHeartbeat() {
    const id = setInterval(() => {
      chrome.runtime.sendMessage({ action: 'claimWorker:ping' }).catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }

  function finish(results, extra = {}) {
    return chrome.runtime.sendMessage({ action: 'claimWorker:done', results, ...extra }).catch(() => {});
  }

  // true / false, or null when the page doesn't tell.
  function reportLogin(platform, loggedIn) {
    if (loggedIn == null) return Promise.resolve();
    return chrome.runtime.sendMessage({ action: 'claimWorker:login', platform, loggedIn }).catch(() => {});
  }

  function needsUser(reason) {
    return chrome.runtime.sendMessage({ action: 'claimWorker:needsUser', reason }).catch(() => {});
  }

  function text(el) {
    return (el?.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  // Buttons matched by their visible label: store class names change often.
  function findButton(root, labels) {
    const wanted = labels.map((l) => l.toLowerCase());
    for (const btn of root.querySelectorAll('button')) {
      if (btn.disabled) continue;
      if (wanted.includes(text(btn))) return btn;
    }
    return null;
  }

  // React-based stores ignore a bare .click() on some buttons.
  function press(el) {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
  }

  function reachableDocuments() {
    const docs = [document];
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        if (frame.contentDocument) docs.push(frame.contentDocument);
      } catch (e) {
        // cross-origin frame
      }
    }
    return docs;
  }

  function isCaptchaVisible(doc) {
    return [...doc.querySelectorAll('iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="challenges.cloudflare"]')]
      .some((f) => {
        const r = f.getBoundingClientRect();
        return r.width > 50 && r.height > 50 && getComputedStyle(f).visibility !== 'hidden';
      });
  }

  // Last guard before an order: a checkout that shows a total above zero.
  function costsMoney(doc) {
    const totals = (doc.body?.innerText || '').matchAll(/(?:^|\n)[^\S\n]*total(?: price)?(?:[^\S\n]*\([^)\n]*\))?\s*:?\s*([^\d\n]{0,5}\d[\d.,]*)/gi);
    return [...totals].some((m) => /[1-9]/.test(m[1]));
  }

  function banner(message) {
    const el = document.createElement('div');
    el.textContent = message;
    el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px;background:#f59e0b;color:#111;font:600 15px system-ui;text-align:center';
    document.documentElement.appendChild(el);
    return () => el.remove();
  }

  return { sleep, jitter, getJob, startHeartbeat, finish, reportLogin, needsUser, text, findButton, press, reachableDocuments, isCaptchaVisible, costsMoney, banner };
})();
