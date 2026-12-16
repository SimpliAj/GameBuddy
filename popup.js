const $ = (id) => document.getElementById(id);
const STORE_NAMES = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG' };
const SHORT_NAMES = { steam: 'Steam', epic: 'Epic', gog: 'GOG' };
const SIGN_IN_URL = {
  steam: 'https://store.steampowered.com/login/',
  epic: 'https://www.epicgames.com/id/login',
  gog: 'https://www.gog.com/',
};
const FREQUENCY_TEXT = { browser_start: 'Runs when Chrome starts', hourly: 'Runs every hour', every_6h: 'Runs every 6 hours', every_12h: 'Runs every 12 hours', daily: 'Runs daily' };

const STATE_KEYS = ['freeGames', 'claimedKeys', 'claimNotes', 'autoClaimFrequency', 'claimHistory', 'storeStatus', 'claimRunning', 'lastRunAt',
  'autoClaimSteam', 'autoClaimEpic', 'autoClaimGog', 'unseenClaims'];

let claimsSeenAt = 0;
let filter = 'all';

function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}

function formatMoney(cents, currency) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  } catch (e) {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

// Savings in the currency most claims were priced in.
function savings(history) {
  const byCurrency = {};
  for (const h of history) {
    if (h.priceCents && h.currency) byCurrency[h.currency] = (byCurrency[h.currency] || 0) + h.priceCents;
  }
  const [currency, cents] = Object.entries(byCurrency).sort((a, b) => b[1] - a[1])[0] || [];
  return currency ? formatMoney(cents, currency) : null;
}

function daysLeft(iso) {
  const ms = new Date(iso) - Date.now();
  if (!iso || ms <= 0) return '';
  const days = Math.floor(ms / 86400000);
  if (days === 0) return 'Free for a few more hours';
  return `Free for ${days} more day${days === 1 ? '' : 's'}`;
}

const dayName = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

// ---------- views ----------

function showView(name) {
  for (const tab of document.querySelectorAll('.views button')) {
    tab.setAttribute('aria-selected', String(tab.dataset.view === name));
  }
  for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== `view-${name}`;
  chrome.storage.local.set({ popupView: name });
}

document.querySelectorAll('.views button').forEach((tab) => tab.addEventListener('click', () => showView(tab.dataset.view)));

// ---------- free now ----------

// What happened to a free game: in the library, why it wasn't claimed, or a link to get it.
function statusPill(g, isOwned, note) {
  if (isOwned) return el('span', { className: 'pill', textContent: 'In library' });
  if (note) {
    const text = /base game/i.test(note) ? 'Needs base game' : /region/i.test(note) ? 'Not in your region' : 'Not claimed';
    return el('a', { className: 'pill ghost', href: g.url, target: '_blank', textContent: text, title: note });
  }
  return el('a', { className: 'pill ghost', href: g.url, target: '_blank', textContent: 'Open' });
}

function ago(ts) {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'updated just now';
  if (min < 60) return `updated ${min} min ago`;
  return `updated ${Math.round(min / 60)} h ago`;
}

function renderFree(s) {
  const games = s.freeGames || {};
  const owned = (g) => (s.claimedKeys?.[g.platform] || []).includes(g.key);
  const all = [...(games.epic || []), ...(games.steam || []), ...(games.gog || [])];
  const hero = all.find((g) => g.platform === 'epic') || all[0];
  const rest = all.filter((g) => g !== hero);

  $('hero').hidden = !hero;
  if (hero) {
    const img = $('heroImage');
    img.src = hero.image || '';
    $('heroStore').textContent = STORE_NAMES[hero.platform];
    $('heroTitle').textContent = hero.title;
    $('heroTitle').href = hero.url;
    $('heroWhen').textContent = daysLeft(hero.endDate) || 'Free right now';
    $('heroState').textContent = owned(hero) ? '✓ In your library' : '';
    $('heroState').className = 'state-ok';
  }
  const saved = savings(withStoreDetails(s.claimHistory || [], games));
  $('savedChip').hidden = !saved;
  $('savedChip').textContent = saved ? `${saved} saved` : '';

  $('alsoLabel').hidden = rest.length === 0;
  $('alsoLabel').replaceChildren('Also free', games.updatedAt ? el('span', { className: 'updated', textContent: ago(games.updatedAt) }) : '');
  $('freeEmpty').hidden = all.length > 0;
  $('freeList').replaceChildren(...rest.map((g) => {
    const sub = [g.kind === 'dlc' ? (g.baseGame ? `DLC for ${g.baseGame}` : 'DLC') : STORE_NAMES[g.platform]];
    if (g.reviewPercent != null) sub.push(`${g.reviewPercent}% positive`);
    if (g.endDate) sub.push(`until ${new Date(g.endDate).toLocaleDateString('en-GB')}`);
    return el('div', { className: 'game' }, [
      g.image ? el('img', { src: g.image, alt: '' }) : null,
      el('div', { className: 'name' }, [
        el('a', { href: g.url, target: '_blank', textContent: g.title }),
        el('span', { className: 'sub', textContent: sub.join(', ') }),
      ]),
      statusPill(g, owned(g), s.claimNotes?.[`${g.platform}:${g.key}`]),
    ]);
  }));

  const next = (games.epicUpcoming || [])[0];
  $('nextUp').replaceChildren(...(next ? [el('div', { className: 'next' }, [
    next.imageTall || next.image ? el('img', { src: next.imageTall || next.image, alt: '' }) : null,
    el('div', {}, [
      document.createTextNode(`Next on Epic: ${/mystery/i.test(next.title) ? 'a mystery game' : next.title}`),
      el('span', { className: 'sub', textContent: next.startDate ? dayName(next.startDate) : '' }),
    ]),
  ])] : []));

  const dots = ['steam', 'epic', 'gog'].map((p) => {
    const st = s.storeStatus?.[p];
    const enabled = p === 'steam' ? s.autoClaimSteam !== false : s[`autoClaim${p === 'epic' ? 'Epic' : 'Gog'}`] === true;
    if (!enabled && !st) return null;
    const dot = el('i', { className: `dot ${st?.loggedIn === true ? 'ok' : st?.loggedIn === false ? 'bad' : ''}` });
    if (st?.loggedIn === false) {
      return el('a', { href: SIGN_IN_URL[p], target: '_blank', title: 'Sign in so GameBuddy can claim here' }, [dot, `${SHORT_NAMES[p]}: sign in`]);
    }
    return el('span', { title: st?.lastResult || 'Not checked yet' }, [dot, SHORT_NAMES[p]]);
  });
  $('storeDots').replaceChildren(...dots.filter(Boolean));

  const running = s.claimRunning && Date.now() - s.claimRunning < 30 * 60000;
  $('claimNow').disabled = !!running;
  $('claimNow').textContent = running ? 'Claiming…' : 'Claim now';
}

$('claimNow').addEventListener('click', () => {
  $('claimNow').disabled = true;
  $('claimNow').textContent = 'Claiming…';
  chrome.runtime.sendMessage({ action: 'claimNow' });
});

// ---------- claimed ----------

// Older claims were saved without cover or price: take them from the store
// data while the game is still listed.
function withStoreDetails(history, freeGames = {}) {
  return history.map((h) => {
    if (h.image && h.priceCents && h.kind) return h;
    const g = (freeGames[h.platform] || []).find((x) => (h.key && x.key === h.key) || x.title === h.title);
    if (!g) return h;
    return {
      ...h,
      image: g.image || h.image || '',
      kind: h.kind || g.kind || '',
      baseGame: h.baseGame || g.baseGame || '',
      priceCents: h.priceCents || g.priceCents || 0,
      currency: h.currency || g.currency || '',
    };
  });
}

// The store's wide picture. Steam's header is taken by app id, so even claims
// saved with a small capsule get the big one. A picture of another shape is
// shown whole over a blurred copy instead of being cut off.
function cardImage(h) {
  const appId = h.platform === 'steam' ? (h.key || h.url || '').match(/app\/(\d+)/)?.[1] : null;
  const sources = [appId && !/header\.jpg/.test(h.image || '') ? `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg` : null, h.image].filter(Boolean);
  if (sources.length === 0) return el('span', { className: 'initial', textContent: h.title.slice(0, 1) });
  const img = el('img', { src: sources.shift(), alt: '' });
  img.onerror = () => {
    if (sources.length) img.src = sources.shift();
    else img.replaceWith(el('span', { className: 'initial', textContent: h.title.slice(0, 1) }));
  };
  img.onload = () => {
    const art = img.parentElement;
    if (!art) return;
    const ratio = img.naturalWidth / img.naturalHeight;
    if (Math.abs(ratio - 460 / 215) > 0.15) {
      art.style.setProperty('--art', `url("${img.src}")`);
      art.classList.add('fit');
    }
  };
  return img;
}

function renderClaimed(s) {
  const history = withStoreDetails(s.claimHistory || [], s.freeGames);
  const saved = savings(history);
  $('savingsNum').textContent = saved || String(history.length);
  $('savingsSub').textContent = saved
    ? `saved with ${history.length} free game${history.length === 1 ? '' : 's'}`
    : `free game${history.length === 1 ? '' : 's'} claimed by GameBuddy`;

  const counts = { all: history.length };
  for (const h of history) counts[h.platform] = (counts[h.platform] || 0) + 1;
  $('filters').replaceChildren(...['all', 'steam', 'epic', 'gog'].filter((p) => p === 'all' || counts[p]).map((p) => {
    const btn = el('button', { textContent: `${p === 'all' ? 'All' : SHORT_NAMES[p]} ${counts[p] || 0}` });
    btn.setAttribute('aria-pressed', String(filter === p));
    btn.addEventListener('click', () => {
      filter = p;
      renderClaimed(s);
    });
    return btn;
  }));
  $('filters').hidden = history.length === 0;

  const shown = history.filter((h) => filter === 'all' || h.platform === filter);
  $('claimedEmpty').hidden = history.length > 0;
  $('inventory').replaceChildren(...shown.map((h) => el('a', {
    className: `card ${h.platform}`,
    href: h.url,
    target: '_blank',
    title: `${h.title}\nClaimed ${new Date(h.at).toLocaleDateString('en-GB')}`,
  }, [
    el('div', { className: 'art' }, [
      cardImage(h),
      h.at > claimsSeenAt ? el('span', { className: 'new', textContent: 'New' }) : null,
    ]),
    el('div', { className: 'info' }, [
      el('span', { className: 'card-title', textContent: h.title }),
      h.kind ? el('span', { className: 'card-sub', textContent: h.kind === 'dlc' ? (h.baseGame ? `DLC for ${h.baseGame}` : 'DLC') : h.kind === 'bundle' ? 'Bundle' : 'Full game' }) : null,
      el('span', { className: 'card-foot' }, [
        el('span', { className: 'store', textContent: SHORT_NAMES[h.platform] }),
        h.priceCents ? el('span', { className: 'worth', textContent: formatMoney(h.priceCents, h.currency) }) : null,
      ]),
    ]),
  ])));

  const unseen = history.filter((h) => h.at > claimsSeenAt).length;
  $('newCount').hidden = unseen === 0;
  $('newCount').textContent = unseen;
}

// ---------- settings ----------

const isPlus = chrome.runtime.getManifest().name.endsWith('+');
$('brandName').textContent = chrome.runtime.getManifest().short_name || chrome.runtime.getManifest().name;
if (!isPlus) document.querySelectorAll('.repacks-only').forEach((el) => el.remove());
document.addEventListener('keydown', (e) => { if (e.key === 'Tab') document.body.classList.add('kbd'); });
document.addEventListener('mousedown', () => document.body.classList.remove('kbd'));

function setActionIcon(redirectOn) {
  const icon = redirectOn ? 'OIS-active.png' : 'OIS-offline.png';
  chrome.action.setIcon({ path: { 16: icon, 32: icon, 48: icon, 128: icon } });
}

const toggles = [...document.querySelectorAll('.switch[data-key]')];
chrome.storage.local.get(toggles.map((t) => t.dataset.key), (stored) => {
  for (const t of toggles) {
    const value = stored[t.dataset.key] ?? (t.dataset.default === 'true');
    t.setAttribute(t.classList.contains('switch') ? 'aria-checked' : 'aria-pressed', String(value));
    if (t.classList.contains('switch')) t.setAttribute('role', 'switch');
  }
});
for (const t of toggles) {
  t.addEventListener('click', () => {
    const attr = t.classList.contains('switch') ? 'aria-checked' : 'aria-pressed';
    const value = t.getAttribute(attr) !== 'true';
    t.setAttribute(attr, String(value));
    chrome.storage.local.set({ [t.dataset.key]: value });
    if (t.dataset.key === 'autoClaimEnabled') chrome.runtime.sendMessage({ action: 'updateAutoClaimSettings' });
    if (t.dataset.key === 'redirectEnabled') setActionIcon(value);
    if ('reloadSteam' in t.dataset) chrome.runtime.sendMessage({ action: 'reloadSteamTabs' });
  });
}

chrome.storage.local.get(['autoClaimFrequency', 'steamMinReview', 'discordWebhookUrl', 'claimsSeenAt', 'popupView'], (s) => {
  $('frequency').value = s.autoClaimFrequency || 'daily';
  $('minReview').value = String(s.steamMinReview || 0);
  $('webhook').value = s.discordWebhookUrl || '';
  claimsSeenAt = s.claimsSeenAt || 0;
  showView(s.popupView || 'free');
  // Chrome focuses the first button when the popup opens; that ring is only noise here.
  document.activeElement?.blur();
  loadState();
  // Opening the popup counts as having seen new claims; the "New" marks stay until next time.
  chrome.runtime.sendMessage({ action: 'claimsSeen' });
});

$('frequency').addEventListener('change', (e) => {
  chrome.storage.local.set({ autoClaimFrequency: e.target.value });
  chrome.runtime.sendMessage({ action: 'updateAutoClaimSettings' });
});
$('minReview').addEventListener('change', (e) => chrome.storage.local.set({ steamMinReview: Number(e.target.value) }));

$('webhook').addEventListener('change', (e) => {
  chrome.storage.local.set({ discordWebhookUrl: e.target.value.trim() });
  $('webhookNote').textContent = e.target.value.trim() ? 'Saved.' : 'Removed.';
});
$('testWebhook').addEventListener('click', () => {
  const url = $('webhook').value.trim();
  if (!url) {
    $('webhookNote').textContent = 'Paste a webhook URL first.';
    return;
  }
  chrome.storage.local.set({ discordWebhookUrl: url });
  $('webhookNote').textContent = 'Sending a test message…';
  chrome.runtime.sendMessage({ action: 'testDiscord', webhookUrl: url }, (res) => {
    $('webhookNote').textContent = res?.ok ? 'Test message sent. Check your Discord channel.' : 'Discord did not accept it. Check the webhook URL.';
  });
});

$('checkSignIn').addEventListener('click', () => {
  $('checkSignIn').disabled = true;
  $('checkSignIn').textContent = 'Checking…';
  chrome.runtime.sendMessage({ action: 'checkLogins' }, () => {
    $('checkSignIn').disabled = false;
    $('checkSignIn').textContent = 'Check sign-in';
  });
});

$('openHelp').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('help.html') }));
$('clearHistory').addEventListener('click', () => {
  if ($('clearHistory').textContent !== 'Click again to clear') {
    $('clearHistory').textContent = 'Click again to clear';
    return;
  }
  chrome.storage.local.set({ claimHistory: [] });
  $('clearHistory').textContent = 'Claim history cleared';
});

function renderSettings(s) {
  for (const p of ['steam', 'epic', 'gog']) {
    const st = s.storeStatus?.[p];
    const cell = $(`sign-${p}`);
    cell.className = 'sign';
    if (st?.loggedIn === true) {
      cell.classList.add('ok');
      cell.textContent = 'Signed in';
    } else if (st?.loggedIn === false) {
      cell.replaceChildren(el('a', { href: SIGN_IN_URL[p], target: '_blank', textContent: 'Sign in' }));
    } else {
      cell.textContent = 'Not checked yet';
    }
  }
  const last = s.lastRunAt ? `Last run ${new Date(s.lastRunAt).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : 'Not run yet.';
  $('autoSummary').textContent = `${FREQUENCY_TEXT[s.autoClaimFrequency] || 'Runs daily'}. ${last}`;
}

// ---------- state ----------

function loadState() {
  chrome.storage.local.get(STATE_KEYS, (s) => {
    renderFree(s);
    renderClaimed(s);
    renderSettings(s);
  });
}

chrome.storage.onChanged.addListener((changes) => {
  if (STATE_KEYS.some((k) => k in changes)) loadState();
});

chrome.storage.local.get('freeGames', ({ freeGames }) => {
  if (!freeGames?.updatedAt || freeGames.version !== 3 || Date.now() - freeGames.updatedAt > 30 * 60000) {
    chrome.runtime.sendMessage({ action: 'refreshFreeGames' });
  }
});
