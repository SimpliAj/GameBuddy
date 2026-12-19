// Keeps claimed games and settings the same on every computer signed in to
// the same Chrome profile, using Chrome's own sync storage. Both sides are
// merged (nothing is lost), so two PCs claiming at the same time is fine.
//
// chrome.storage.sync allows about 100 KB in all and 8 KB per item, so the
// history is stored compactly in chunks and capped at SYNC_HISTORY_MAX.

const SYNCED_SETTINGS = [
  'autoClaimEnabled', 'autoClaimFrequency', 'autoClaimSteam', 'autoClaimEpic', 'autoClaimGog',
  'listOnly', 'steamMinReview', 'discordWebhookUrl', 'redirectEnabled', 'reviewBadgeEnabled',
  'showWhatsNew', 'keepSignInsAlive',
];
const SYNC_HISTORY_MAX = 150;
const CHUNK_BYTES = 7800;
const LOCAL_HISTORY_MAX = 300;

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Steam's link and picture follow from the app id, so they are left out.
function compact(h) {
  const c = { p: h.platform, k: h.key, t: h.title, a: h.at };
  if (h.platform !== 'steam') {
    if (h.url) c.u = h.url;
    if (h.image) c.i = h.image;
  }
  if (h.kind) c.d = h.kind;
  if (h.baseGame) c.b = h.baseGame;
  if (h.priceCents) {
    c.c = h.priceCents;
    c.$ = h.currency;
  }
  return c;
}

function expand(c) {
  const appId = c.p === 'steam' ? c.k.match(/^app\/(\d+)/)?.[1] : null;
  return {
    platform: c.p,
    key: c.k,
    title: c.t,
    at: c.a,
    url: c.u || (appId ? `https://store.steampowered.com/app/${appId}/` : ''),
    image: c.i || (appId ? `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg` : ''),
    kind: c.d,
    baseGame: c.b,
    priceCents: c.c,
    currency: c.$,
  };
}

// Same game from both sides: keep the earliest claim time and fill gaps.
function mergeHistory(a, b) {
  const byKey = new Map();
  for (const h of [...a, ...b]) {
    const id = `${h.platform}:${h.key}`;
    const known = byKey.get(id);
    if (!known) {
      byKey.set(id, { ...h });
      continue;
    }
    for (const [field, value] of Object.entries(h)) {
      if (value != null && value !== '' && (known[field] == null || known[field] === '')) known[field] = value;
    }
    known.at = Math.min(known.at, h.at);
  }
  return [...byKey.values()].sort((x, y) => y.at - x.at).slice(0, LOCAL_HISTORY_MAX);
}

function mergeKeys(a = {}, b = {}) {
  const out = {};
  for (const platform of new Set([...Object.keys(a), ...Object.keys(b)])) {
    out[platform] = [...new Set([...(a[platform] || []), ...(b[platform] || [])])];
  }
  return out;
}

function readSyncedHistory(stored) {
  const chunks = [];
  for (let i = 0; Array.isArray(stored[`h${i}`]); i++) chunks.push(...stored[`h${i}`]);
  return chunks.map(expand);
}

function toChunks(history) {
  const chunks = [[]];
  for (const entry of history.slice(0, SYNC_HISTORY_MAX).map(compact)) {
    const last = chunks[chunks.length - 1];
    if (last.length && bytes([...last, entry]) > CHUNK_BYTES) chunks.push([entry]);
    else last.push(entry);
  }
  return chunks;
}

let busy = Promise.resolve();
const queued = (fn) => (busy = busy.then(fn).catch((e) => console.warn('Sync failed:', e.message)));

// Bring in what other computers wrote, then write the merged result back.
export function syncNow() {
  return queued(async () => {
    const remote = await chrome.storage.sync.get(null);
    const local = await chrome.storage.local.get(['claimHistory', 'claimedKeys', ...SYNCED_SETTINGS]);

    const history = mergeHistory(local.claimHistory || [], readSyncedHistory(remote));
    const claimedKeys = mergeKeys(local.claimedKeys, remote.ck);
    const localUpdate = {};
    if (!same(history, local.claimHistory || [])) localUpdate.claimHistory = history;
    if (!same(claimedKeys, local.claimedKeys || {})) localUpdate.claimedKeys = claimedKeys;
    // Settings: the newer side wins; remote.st holds when they were last changed.
    if (remote.settings && (remote.st || 0) > (local.settingsChangedAt || 0)) {
      for (const key of SYNCED_SETTINGS) {
        if (key in remote.settings && !same(remote.settings[key], local[key])) localUpdate[key] = remote.settings[key];
      }
      localUpdate.settingsChangedAt = remote.st;
    }
    for (const key of SYNCED_SETTINGS) if (key in localUpdate) appliedFromSync[key] = localUpdate[key];
    if (Object.keys(localUpdate).length) await chrome.storage.local.set(localUpdate);

    const { settingsChangedAt = 0, ...current } = await chrome.storage.local.get([...SYNCED_SETTINGS, 'settingsChangedAt']);
    const remoteUpdate = {};
    const chunks = toChunks(history);
    chunks.forEach((chunk, i) => {
      if (!same(chunk, remote[`h${i}`])) remoteUpdate[`h${i}`] = chunk;
    });
    if (!same(claimedKeys, remote.ck)) remoteUpdate.ck = claimedKeys;
    // First run with sync: share this computer's settings if no other did yet.
    const hasSettings = SYNCED_SETTINGS.some((k) => k in current);
    if (settingsChangedAt > (remote.st || 0) || (!remote.settings && hasSettings)) {
      remoteUpdate.settings = current;
      remoteUpdate.st = settingsChangedAt || Date.now();
    }
    if (Object.keys(remoteUpdate).length) await chrome.storage.sync.set(remoteUpdate);
    const stale = Object.keys(remote).filter((k) => /^h\d+$/.test(k) && Number(k.slice(1)) >= chunks.length);
    if (stale.length) await chrome.storage.sync.remove(stale);
  });
}

// Settings just taken over from another computer; writing them locally must
// not count as a change made here, or two computers would bounce them forever.
const appliedFromSync = {};
let timer = null;
function syncSoon() {
  clearTimeout(timer);
  timer = setTimeout(syncNow, 3000);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') {
    syncSoon();
    return;
  }
  if (area !== 'local') return;
  const changedHere = SYNCED_SETTINGS.filter((k) => k in changes && !same(changes[k].newValue, appliedFromSync[k]));
  for (const k of SYNCED_SETTINGS) if (k in changes) delete appliedFromSync[k];
  if (changedHere.length) chrome.storage.local.set({ settingsChangedAt: Date.now() });
  if ('claimHistory' in changes || 'claimedKeys' in changes || changedHere.length) syncSoon();
});

chrome.runtime.onStartup.addListener(syncNow);
chrome.runtime.onInstalled.addListener(syncNow);
