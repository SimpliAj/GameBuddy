// Steam claim worker. The background opens one Steam store tab and hands it
// every free-to-keep game; this script loads each game's page in the
// background (same origin, so the user's session applies), submits that
// page's own free-license form and then checks the game is on the account.
// No navigation, so nothing interrupts the loop.
(() => {
  if (window.top !== window || window.__claimWorkerSteam) return;
  window.__claimWorkerSteam = true;

  const W = ClaimWorker;

  W.reportLogin('steam', readLogin());
  W.getJob().then((job) => {
    if (job?.platform !== 'steam') return;
    if (job.mode === 'claim') run(job.games || []);
    if (job.mode === 'login') W.finish([]);
  });

  // The header is server-rendered: #global_actions is always there, the
  // account menu only when signed in.
  function readLogin() {
    if (!document.querySelector('#global_actions')) return null;
    return isLoggedIn();
  }

  async function run(games) {
    const stop = W.startHeartbeat();
    const results = [];
    try {
      if (!isLoggedIn()) {
        for (const g of games) results.push({ key: g.key, title: g.title, url: g.url, status: 'signedOut' });
        return;
      }
      passAgeCheckForSession();
      for (const game of games) {
        let result;
        try {
          result = await claim(game);
        } catch (e) {
          result = { status: 'failed', note: e.message };
        }
        results.push({ key: game.key, title: game.title, url: game.url, ...result });
        await W.jitter(1500, 3500);
      }
    } finally {
      stop();
      await W.finish(results);
    }
  }

  function isLoggedIn() {
    return !!document.querySelector('#account_pulldown, #global_actions .user_avatar, a.user_avatar');
  }

  // Steam remembers an answered age check in these cookies.
  function passAgeCheckForSession() {
    const maxAge = 60 * 60 * 24 * 365;
    document.cookie = `birthtime=0; path=/; max-age=${maxAge}; secure`;
    document.cookie = `lastagecheckage=1-0-1990; path=/; max-age=${maxAge}; secure`;
    document.cookie = `wants_mature_content=1; path=/; max-age=${maxAge}; secure`;
  }

  async function loadAppPage(appId) {
    const res = await fetch(`${location.origin}/app/${appId}/?l=english`, { credentials: 'include' });
    if (!res.ok) throw new Error(`store page answered ${res.status}`);
    const html = await res.text();
    return { doc: new DOMParser().parseFromString(html, 'text/html'), html, finalUrl: res.url };
  }

  function isOwned(doc) {
    return !!doc.querySelector('.game_area_already_owned');
  }

  // The request behind the -100% block's "Add to Account" button: the
  // page's own free-license form, or else the sub id read from the button.
  function findFreeLicenseRequest(doc, html) {
    for (const block of doc.querySelectorAll('.game_area_purchase_game')) {
      if (block.querySelector('.discount_pct')?.textContent.trim() !== '-100%') continue;
      const form = block.querySelector('form[name^="add_to_cart_"]');
      if (form && /freelicense/i.test(form.getAttribute('action') || '')) {
        const body = new URLSearchParams();
        for (const input of form.querySelectorAll('input[name]')) body.append(input.name, input.value);
        return { action: form.getAttribute('action'), body };
      }
      const href = block.querySelector('.btn_addtocart a')?.getAttribute('href') || '';
      const subId = href.match(/(?:addToCart|AddFreeLicense)\(\s*(\d+)/i)?.[1];
      const sessionId = html.match(/g_sessionID\s*=\s*"([^"]+)"/)?.[1];
      if (subId && sessionId) {
        return { action: '/freelicense/addfreelicense/', body: new URLSearchParams({ action: 'add_to_cart', sessionid: sessionId, subid: subId }) };
      }
    }
    return null;
  }

  async function claim(game) {
    const { doc, html, finalUrl } = await loadAppPage(game.appId);
    if (/\/agecheck\//.test(finalUrl)) return { status: 'failed', note: 'age check could not be passed' };
    if (isOwned(doc)) return { status: 'owned' };

    const request = findFreeLicenseRequest(doc, html);
    if (!request) return { status: 'failed', note: 'no free-to-keep offer on the page' };

    const body = request.body;
    const action = new URL(request.action, location.origin);
    if (action.origin !== location.origin) return { status: 'failed', note: 'unexpected form target' };

    const res = await fetch(action.href, { method: 'POST', body, credentials: 'include' });
    if (!res.ok) return { status: 'failed', note: `Steam answered ${res.status}` };

    await W.jitter(1000, 2000);
    const check = await loadAppPage(game.appId);
    if (isOwned(check.doc)) return { status: 'claimed' };
    return { status: 'failed', note: 'not in library after claiming (DLC may need the base game)' };
  }
})();
