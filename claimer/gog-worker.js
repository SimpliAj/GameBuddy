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
  async function giveawayTitle() {
    for (let i = 0; i < 10; i++) {
      const section = document.querySelector('[id*="giveaway" i], [class*="giveaway" i]');
      const heading = section?.querySelector('h1, h2, h3, [class*="title" i]');
      if (heading?.textContent.trim()) return heading.textContent.trim();
      await W.sleep(500);
    }
    return null;
  }

  async function run(shouldClaim) {
    const stop = W.startHeartbeat();
    const results = [];
    const listed = [];
    try {
      const found = await giveawayTitle();
      const title = found || 'GOG giveaway';
      const entry = { key: 'gog-giveaway', title, url: 'https://www.gog.com/en/' };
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
