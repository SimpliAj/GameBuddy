// GOG giveaway worker. The background opens gog.com in a background tab;
// from there the giveaway endpoints see the user's session.
// /giveaway/status: 404 = no giveaway running, 401/403 = signed out.
(() => {
  if (window.top !== window || window.__claimWorkerGog) return;
  window.__claimWorkerGog = true;

  const W = ClaimWorker;
  const JSON_REQ = { credentials: 'include', headers: { Accept: 'application/json' } };

  const loginKnown = fetch(`${location.origin}/userData.json`, JSON_REQ)
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => W.reportLogin('gog', typeof data?.isLoggedIn === 'boolean' ? data.isLoggedIn : null))
    .catch(() => {});

  W.getJob().then(async (job) => {
    if (job?.platform !== 'gog') return;
    if (job.mode === 'login') {
      await loginKnown;
      W.finish([]);
    } else {
      run(job.mode === 'claim');
    }
  });

  // GOG renders its homepage client-side: give the giveaway section a moment.
  // The section has no title, only a link to the game's page.
  async function giveawayLink() {
    for (let i = 0; i < 10; i++) {
      const link = document.querySelector('#giveaway a[href*="/game/"]');
      if (link) return new URL(link.href, location.origin);
      await W.sleep(500);
    }
    // A background tab may never render the section: the page as served has it too.
    try {
      const html = await (await fetch(location.href, { credentials: 'include' })).text();
      const link = new DOMParser().parseFromString(html, 'text/html').querySelector('#giveaway a[href*="/game/"]');
      if (link) return new URL(link.getAttribute('href'), location.origin);
    } catch (e) {
      // no giveaway link then
    }
    return null;
  }

  async function giveawayGame() {
    const link = await giveawayLink();
    if (!link) return null;
    const game = { url: link.origin + link.pathname, title: '', image: '' };
    try {
      const doc = new DOMParser().parseFromString(await (await fetch(game.url, { credentials: 'include' })).text(), 'text/html');
      const meta = (p) => doc.querySelector(`meta[property="${p}"]`)?.content?.trim() || '';
      game.title = meta('og:title').replace(/\s*\|\s*GOG\.com$/i, '');
      game.image = meta('og:image');
    } catch (e) {
      // the name from the link below will do
    }
    if (!game.title) {
      const slug = link.pathname.split('/game/')[1] || '';
      game.title = slug.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    }
    if (!/^https:\/\/images[\w-]*\.gog-statics\.com\//.test(game.image)) game.image = '';
    return game;
  }

  async function run(shouldClaim) {
    const stop = W.startHeartbeat();
    const results = [];
    const listed = [];
    try {
      const game = await giveawayGame();
      const found = game?.title || null;
      const entry = { key: 'gog-giveaway', title: found || 'GOG giveaway', url: game?.url || 'https://www.gog.com/en/', image: game?.image || '' };
      const status = await fetch(`${location.origin}/giveaway/status`, JSON_REQ);
      if (status.status === 404) return;
      if (status.status === 401 || status.status === 403) {
        listed.push(entry);
        results.push({ ...entry, status: 'signedOut' });
        return;
      }
      if (!status.ok) {
        results.push({ ...entry, status: 'failed', note: `status answered ${status.status}` });
        return;
      }
      const info = await status.json().catch(() => ({}));
      listed.push(entry);
      // Without a title, a dated key keeps a later giveaway from looking owned.
      entry.key = found ? `gog-${found.toLowerCase()}` : `gog-giveaway-${new Date().toISOString().slice(0, 10)}`;
      if (info.isClaimed) {
        results.push({ ...entry, status: 'owned' });
        return;
      }
      if (!shouldClaim) return;
      const claim = await fetch(`${location.origin}/giveaway/claim`, JSON_REQ);
      if (claim.status === 401 || claim.status === 403) {
        results.push({ ...entry, status: 'signedOut' });
      } else if (claim.ok) {
        results.push({ ...entry, status: 'claimed' });
      } else {
        results.push({ ...entry, status: 'failed', note: `claim answered ${claim.status}` });
      }
    } catch (e) {
      results.push({ key: 'gog-giveaway', title: 'GOG giveaway', status: 'failed', note: e.message });
    } finally {
      stop();
      await W.finish(results, { listed });
    }
  }
})();
