// Auto-claim engine (background service worker module).
//
// Free games are listed from each store's public data where possible
// (Epic's promotions API, Steam's search results). Claiming happens in
// background "worker tabs" so the user's own store session is used; the
// worker scripts in this folder do the store-specific part and report back.

import './sync.js';

const EPIC_API = 'https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=en-US';
// Epic prices the games in the country given here; taken from the browser's locale.
const COUNTRY = (Intl.DateTimeFormat().resolvedOptions().locale.split('-')[1] || 'US').toUpperCase();
const CURRENCY_SYMBOLS = { '€': 'EUR', '$': 'USD', '£': 'GBP', 'zł': 'PLN', 'kr': 'SEK', 'CHF': 'CHF', '¥': 'JPY', 'R$': 'BRL', 'pуб': 'RUB', '₽': 'RUB', 'TL': 'TRY', '₺': 'TRY' };
// The promotions API only has Epic's own weekly giveaways. Games a publisher
// discounts to 100% only show up in the store search.
const EPIC_SEARCH = 'https://store.epicgames.com/graphql';
const EPIC_SEARCH_QUERY = `query ($country: String!) {
  Catalog {
    searchStore(country: $country, locale: "en-US", count: 40, onSale: true, priceRange: "[0,0]") {
      elements {
        id title offerType productSlug
        categories { path }
        keyImages { type url }
        catalogNs { mappings(pageType: "productHome") { pageSlug } }
        offerMappings { pageSlug }
        price(country: $country) { totalPrice { originalPrice discountPrice currencyCode } }
        promotions { promotionalOffers { promotionalOffers { startDate endDate discountSetting { discountPercentage } } } }
      }
    }
  }
}`;
const EPIC_STORE = 'https://store.epicgames.com/en-US';
const STEAM_SEARCH = 'https://store.steampowered.com/search/results/?maxprice=free&specials=1&infinite=1&count=100&l=english';
const STEAM_WORKER_URL = 'https://store.steampowered.com/';
const GOG_WORKER_URL = 'https://www.gog.com/en/';

// Lists more free Epic and GOG games than the stores' own feeds (also used by the GameBuddy Discord bot).
const GAMERPOWER_API = 'https://www.gamerpower.com/api/giveaways';

const TICK_ALARM = 'claimTick';
// Bump when the shape of the stored free games list changes, so old lists are refetched.
export const FREE_GAMES_VERSION = 4;
const SOON_ALARM = 'claimSoon';
const RETRY_AFTER_MS = 20 * 60 * 60 * 1000;
const WORKER_TIMEOUT_MS = 3 * 60 * 1000;
const HISTORY_MAX = 300;
// Epic's account sign-in lasts about 8 hours unless a visit renews it.
const KEEP_ALIVE_MINUTES = 360;
const EPIC_ACCOUNT_URL = 'https://www.epicgames.com/account/personal';

const FREQUENCY_MINUTES = { browser_start: 0, hourly: 60, every_6h: 360, every_12h: 720, daily: 1440 };
const PLATFORM_NAMES = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG' };

const SETTING_DEFAULTS = {
  autoClaimEnabled: false,
  autoClaimFrequency: 'daily',
  autoClaimSteam: true,
  autoClaimEpic: false,
  autoClaimGog: false,
  listOnly: false,
  steamMinReview: 0,
  discordWebhookUrl: '',
  showWhatsNew: true,
  keepSignInsAlive: false,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randomBetween = (min, max) => min + Math.random() * (max - min);

async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(SETTING_DEFAULTS));
  return { ...SETTING_DEFAULTS, ...stored };
}

async function getState() {
  const s = await chrome.storage.local.get(['claimedKeys', 'claimAttempts', 'claimNotes', 'claimHistory', 'storeStatus', 'freeGames']);
  return {
    claimedKeys: s.claimedKeys || {},
    claimAttempts: s.claimAttempts || {},
    claimNotes: s.claimNotes || {},
    claimHistory: s.claimHistory || [],
    storeStatus: s.storeStatus || {},
    freeGames: s.freeGames || {},
  };
}

// ---------- listing free games ----------

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .trim();
}

function epicSlug(game) {
  // The offer's own page first: catalogNs is the base game's page, which is
  // the wrong one for editions and DLC.
  const candidates = [
    ...(game.offerMappings || []).map((m) => m?.pageSlug),
    game.productSlug,
    ...(game.catalogNs?.mappings || []).map((m) => m?.pageSlug),
  ];
  for (const raw of candidates) {
    const slug = (raw || '').split('/').filter(Boolean)[0];
    if (slug && slug !== '[]') return slug;
  }
  return '';
}

function freeOffer(groups) {
  return (groups || []).flatMap((g) => g.promotionalOffers || [])
    .find((o) => o.discountSetting?.discountPercentage === 0) || null;
}

const isFreeNow = (g) => !!freeOffer(g.promotions?.promotionalOffers) && g.price?.totalPrice?.discountPrice === 0;

async function epicElements(url, options) {
  const res = await fetch(url, options);
  if (!res.ok) throw new Error(`Epic API answered ${res.status}`);
  const data = await res.json();
  return data?.data?.Catalog?.searchStore?.elements || [];
}

export async function fetchEpicGames() {
  const [weekly, discounted] = await Promise.all([
    epicElements(`${EPIC_API}&country=${COUNTRY}&allowCountries=${COUNTRY}`),
    epicElements(EPIC_SEARCH, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: EPIC_SEARCH_QUERY, variables: { country: COUNTRY } }),
    }).catch((e) => {
      console.warn('Epic search failed, showing weekly games only:', e);
      return [];
    }),
  ]);
  // A weekly game is usually in both lists, with different ids but the same page.
  // The weekly list decides that it is free (the search can lag behind or have
  // another offer of the same page), the search adds the regular price.
  const byPage = new Map(discounted.map((g) => [epicSlug(g) || g.id, g]));
  for (const g of weekly) {
    const page = epicSlug(g) || g.id;
    const found = byPage.get(page);
    if (found && isFreeNow(found) && !isFreeNow(g)) continue;
    const same = found && plainTitle(found) === plainTitle(g) && found.price?.totalPrice?.originalPrice;
    byPage.set(page, same ? { ...g, offerType: found.offerType, price: { totalPrice: { ...found.price.totalPrice, discountPrice: g.price?.totalPrice?.discountPrice } } } : g);
  }
  const elements = [...byPage.values()];
  const current = [];
  const upcoming = [];
  for (const g of elements) {
    const nowOffer = freeOffer(g.promotions?.promotionalOffers);
    const nextOffer = freeOffer(g.promotions?.upcomingPromotionalOffers);
    const free = isFreeNow(g);
    if (!free && !nextOffer) continue;

    const slug = epicSlug(g);
    const isBundle = (g.categories || []).some((c) => c.path === 'bundles');
    const image = (g.keyImages || []).find((i) => i.type === 'OfferImageWide')
      || (g.keyImages || []).find((i) => i.type === 'Thumbnail') || g.keyImages?.[0];
    const offer = free ? nowOffer : nextOffer;
    const game = {
      platform: 'epic',
      key: slug ? `${isBundle ? 'bundles' : 'p'}/${slug}` : `title:${g.title}`,
      title: g.title,
      url: slug ? `${EPIC_STORE}/${isBundle ? 'bundles' : 'p'}/${slug}` : `${EPIC_STORE}/free-games`,
      image: image?.url || '',
      imageTall: (g.keyImages || []).find((i) => i.type === 'OfferImageTall')?.url || '',
      startDate: offer?.startDate || null,
      endDate: offer?.endDate || null,
      claimable: !!slug,
      kind: /DLC|ADD_ON/.test(g.offerType || '') ? 'dlc' : g.offerType === 'BUNDLE' || isBundle ? 'bundle' : 'game',
      priceCents: g.price?.totalPrice?.originalPrice || 0,
      currency: g.price?.totalPrice?.currencyCode || '',
    };
    (free ? current : upcoming).push(game);
  }
  const currentTitles = new Set(current.map((g) => g.title));
  return { current, upcoming: upcoming.filter((g) => !currentTitles.has(g.title)) };
}

// "$24.20", "24,20€", "1.299,00 zł" -> cents and currency code.
function parsePrice(text) {
  const digits = text.replace(/[^\d]/g, '');
  if (!digits) return { priceCents: 0, currency: '' };
  const symbol = text.replace(/[\d\s.,]/g, '');
  return { priceCents: Number(digits), currency: CURRENCY_SYMBOLS[symbol] || symbol };
}

// Whether it's a game or DLC (and for which game), plus the large header image.
async function addSteamDetails(game) {
  try {
    const res = await fetch(`https://store.steampowered.com/api/appdetails?appids=${game.appId}&filters=basic&l=english`);
    const data = (await res.json())?.[game.appId]?.data;
    if (!data) return;
    game.kind = data.type === 'dlc' ? 'dlc' : 'game';
    if (data.fullgame?.name) game.baseGame = data.fullgame.name;
    if (data.header_image) game.image = data.header_image;
  } catch (e) {
    // keep the search result's small image
  }
}

export async function fetchSteamGames() {
  const res = await fetch(STEAM_SEARCH);
  if (!res.ok) throw new Error(`Steam search answered ${res.status}`);
  const html = (await res.json()).results_html || '';
  const games = [];
  for (const row of html.split('<a href="').slice(1)) {
    const appId = row.match(/data-ds-appid="(\d+)"/)?.[1];
    if (!appId || !/data-discount="100"/.test(row)) continue;
    const title = decodeEntities(row.match(/<span class="title">([\s\S]*?)<\/span>/)?.[1] || `App ${appId}`);
    const review = row.match(/(\d+)% of the [\d,.]+ user reviews/);
    const original = decodeEntities(row.match(/discount_original_price">([^<]+)</)?.[1] || '');
    games.push({
      platform: 'steam',
      key: `app/${appId}`,
      appId,
      title,
      url: `https://store.steampowered.com/app/${appId}/`,
      image: row.match(/<img src="([^"]+)"/)?.[1] || '',
      reviewPercent: review ? Number(review[1]) : null,
      claimable: true,
      ...parsePrice(original),
    });
  }
  await Promise.all(games.map(addSteamDetails));
  return games;
}

const isGamerPowerUrl = (link) => /^https:\/\/(www\.)?gamerpower\.com\//.test(link || '');

// GamerPower links redirect to the store. Returns the store page, or null when
// the giveaway is hosted somewhere else (keys, betas).
async function storePage(link) {
  if (!isGamerPowerUrl(link)) return null;
  const url = new URL((await fetch(link, { credentials: 'omit', signal: AbortSignal.timeout(15000) })).url);
  if (url.hostname === 'store.epicgames.com') {
    const key = url.pathname.match(/\/((?:p|bundles)\/[^/]+)/)?.[1];
    return key ? { key, url: `${EPIC_STORE}/${key}` } : null;
  }
  if (/^(www\.)?gog\.com$/.test(url.hostname)) return { url: url.origin + url.pathname };
  return null;
}

// known: the games of the last list, so a link is only followed once.
export async function fetchGamerPowerGames(known = []) {
  const res = await fetch(GAMERPOWER_API, { credentials: 'omit', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`GamerPower answered ${res.status}`);
  const list = await res.json();
  const games = [];
  // With no giveaways it answers an object instead of a list.
  for (const g of Array.isArray(list) ? list : []) {
    const platform = /Epic Games Store/i.test(g.platforms) ? 'epic' : /\bGOG\b/i.test(g.platforms) ? 'gog' : null;
    if (!platform || g.status !== 'Active' || !['Game', 'DLC', 'Early Access'].includes(g.type)) continue;
    if (/\b(keys?|codes?|beta|playtest)\b/i.test(g.title)) continue;
    const ends = Date.parse(`${(g.end_date || '').replace(' ', 'T')}Z`) || null;
    const published = Date.parse(`${(g.published_date || '').replace(' ', 'T')}Z`) || 0;
    // Entries without an end date can stay listed for years.
    if (ends ? ends < Date.now() : Date.now() - published > 30 * 24 * 60 * 60 * 1000) continue;
    const before = known.find((k) => k.giveaway === g.open_giveaway_url);
    const page = before ? { key: before.key, url: before.url } : await storePage(g.open_giveaway_url).catch(() => null);
    if (!page) continue;
    const title = g.title.replace(/\s*\((Epic Games|GOG|PC)\)/gi, '').replace(/\s+Giveaway$/i, '').trim();
    games.push({
      platform,
      key: page.key || `gog-${title.toLowerCase()}`, // the GOG worker builds the same key
      title,
      url: page.url,
      giveaway: g.open_giveaway_url,
      image: [g.image, g.thumbnail].find(isGamerPowerUrl) || '',
      endDate: ends ? new Date(ends).toISOString() : null,
      claimable: true,
      kind: g.type === 'DLC' ? 'dlc' : 'game',
      ...(/^\$\d/.test(g.worth) ? parsePrice(g.worth) : {}),
    });
  }
  return games;
}

const plainTitle = (g) => g.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// Claims recorded before prices and covers were saved get them from the
// current store data when the same game is still listed.
async function backfillHistory(freeGames) {
  await serialized(async () => {
    const { claimHistory = [] } = await chrome.storage.local.get('claimHistory');
    let changed = false;
    for (const h of claimHistory) {
      if (h.image && h.priceCents && h.kind) continue;
      const game = (freeGames[h.platform] || []).find((g) => (h.key && g.key === h.key) || g.title === h.title);
      if (!game) continue;
      if (game.image && h.image !== game.image) { h.image = game.image; changed = true; }
      if (!h.kind && game.kind) { h.kind = game.kind; h.baseGame = game.baseGame || ''; changed = true; }
      if (!h.priceCents && game.priceCents) { h.priceCents = game.priceCents; h.currency = game.currency; changed = true; }
      if (!h.key) h.key = game.key;
    }
    if (changed) await chrome.storage.local.set({ claimHistory });
  });
}

export async function refreshFreeGames() {
  const { freeGames } = await getState();
  const next = { ...freeGames, updatedAt: Date.now(), version: FREE_GAMES_VERSION };
  const errors = [];
  try {
    const epic = await fetchEpicGames();
    next.epic = epic.current;
    next.epicUpcoming = epic.upcoming;
  } catch (e) {
    errors.push(`Epic: ${e.message}`);
  }
  try {
    next.steam = await fetchSteamGames();
  } catch (e) {
    errors.push(`Steam: ${e.message}`);
  }
  try {
    const extra = await fetchGamerPowerGames([...(freeGames.epic || []), ...(freeGames.gog || [])]);
    const epic = next.epic || [];
    // The store's own entry wins: it has the price in the user's currency.
    const own = epic.filter((g) => !g.giveaway);
    next.epic = [...own, ...extra.filter((g) => g.platform === 'epic' && !own.some((o) => o.key === g.key || plainTitle(o) === plainTitle(g)))];
    const gog = extra.filter((g) => g.platform === 'gog');
    next.gog = gog.length ? gog : (next.gog || []).filter((g) => !g.giveaway);
  } catch (e) {
    console.warn('GamerPower failed, showing the stores\' own lists only:', e.message);
  }
  await chrome.storage.local.set({ freeGames: next });
  await backfillHistory(next);
  return { freeGames: next, errors };
}

// ---------- worker tabs ----------

const pending = new Map();

function arm(entry) {
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => settle(entry.tabId, { timedOut: true }), WORKER_TIMEOUT_MS);
}

function settle(tabId, outcome) {
  chrome.storage.session.remove(`job_${tabId}`);
  chrome.tabs.remove(tabId).catch(() => {});
  const entry = pending.get(tabId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(tabId);
  entry.resolve(outcome);
}

async function runWorker(url, job) {
  const tab = await chrome.tabs.create({ url, active: false });
  await chrome.storage.session.set({ [`job_${tab.id}`]: job });
  return new Promise((resolve) => {
    const entry = { tabId: tab.id, resolve, timer: null };
    pending.set(tab.id, entry);
    arm(entry);
  });
}

async function focusTab(tabId) {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true, drawAttention: true });
  } catch (e) {
    // tab already gone
  }
}

// ---------- results ----------

// Storage updates run one after another so concurrent reports don't
// overwrite each other's changes.
let writeChain = Promise.resolve();
function serialized(fn) {
  writeChain = writeChain.then(fn, fn);
  return writeChain;
}

// Resolves to the sign-in state recorded before this one.
async function recordLogin(platform, loggedIn) {
  if (loggedIn == null) return undefined;
  let before;
  await serialized(async () => {
    const { storeStatus = {} } = await chrome.storage.local.get('storeStatus');
    before = storeStatus[platform]?.loggedIn;
    storeStatus[platform] = { ...(storeStatus[platform] || {}), loggedIn, checkedAt: Date.now() };
    await chrome.storage.local.set({ storeStatus });
  });
  return before;
}

// Opens each store briefly in a background tab; its worker script reads
// whether you are signed in (see claimWorker:login) and the tab closes.
export async function checkLogins() {
  await Promise.all([
    runWorker(STEAM_WORKER_URL, { platform: 'steam', mode: 'login' }),
    runWorker(`${EPIC_STORE}/free-games`, { platform: 'epic', mode: 'login' }),
    runWorker(GOG_WORKER_URL, { platform: 'gog', mode: 'login' }),
  ]);
  const { storeStatus = {} } = await chrome.storage.local.get('storeStatus');
  return storeStatus;
}

// Loads a page in a background tab and resolves with the URL it ended on.
async function visitPage(url, timeoutMs = 60000) {
  const tab = await chrome.tabs.create({ url, active: false });
  return new Promise((resolve) => {
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      const finalUrl = (await chrome.tabs.get(tab.id).catch(() => null))?.url || '';
      chrome.tabs.remove(tab.id).catch(() => {});
      resolve(finalUrl);
    };
    // A few seconds after loading, so the page's own scripts can renew the session.
    const onUpdated = (id, info) => { if (id === tab.id && info.status === 'complete') setTimeout(finish, 3000); };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

// Signed in lands on an account page (now on accounts.epicgames.com), signed
// out on a login page. Anything else, like a captcha, stays unknown.
function epicSignedIn(url) {
  let path;
  try { path = new URL(url).pathname; } catch (e) { return null; }
  if (/login/i.test(path)) return false;
  return /\/account\//.test(path) ? true : null;
}

// Visiting a store renews its short sign-in from the long "Remember me" one.
// Steam and GOG use their login workers; Epic's store header can say signed in
// after the account session has ended, so its account page is checked instead.
async function keepSignInsAlive() {
  const settings = await getSettings();
  await chrome.storage.local.set({ lastKeepAliveAt: Date.now() });
  const { storeStatus = {} } = await chrome.storage.local.get('storeStatus');
  const visits = [];
  if (settings.autoClaimSteam) visits.push(runWorker(STEAM_WORKER_URL, { platform: 'steam', mode: 'login' }));
  if (settings.autoClaimGog) visits.push(runWorker(GOG_WORKER_URL, { platform: 'gog', mode: 'login' }));
  if (settings.autoClaimEpic) {
    visits.push(visitPage(EPIC_ACCOUNT_URL).then((url) => recordLogin('epic', epicSignedIn(url))));
  }
  await Promise.all(visits);
  const { storeStatus: after = {} } = await chrome.storage.local.get('storeStatus');
  // Warn once per sign-out, not on every visit.
  const lost = ['steam', 'epic', 'gog'].filter((p) => after[p]?.loggedIn === false && storeStatus[p]?.loggedIn !== false);
  if (!lost.length) return;
  const names = lost.map((p) => PLATFORM_NAMES[p]);
  notify('Sign-in needed', `${names.join(', ')} signed you out. Sign in again so free games can be claimed.`, true);
  if (settings.discordWebhookUrl) await sendDiscord(settings.discordWebhookUrl, attentionMessage([], names));
}

async function showClaimBadge(newClaims) {
  if (newClaims <= 0) return;
  const { unseenClaims = 0 } = await chrome.storage.local.get('unseenClaims');
  const total = unseenClaims + newClaims;
  await chrome.storage.local.set({ unseenClaims: total });
  chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
  chrome.action.setBadgeText({ text: String(total) });
}

function recordResults(platform, results = [], listed = null) {
  return serialized(() => recordResultsNow(platform, results, listed));
}

async function recordResultsNow(platform, results, listed) {
  if (results.length === 0 && !listed) return;
  const state = await getState();
  const claimedKeys = new Set(state.claimedKeys[platform] || []);
  const now = Date.now();
  const status = { ...(state.storeStatus[platform] || {}), lastRunAt: now };

  for (const r of results) {
    const attemptKey = `${platform}:${r.key}`;
    if (r.status === 'claimed' || r.status === 'owned') {
      claimedKeys.add(r.key);
      delete state.claimAttempts[attemptKey];
      delete state.claimNotes[attemptKey];
      status.loggedIn = true;
    } else if (r.status === 'signedOut') {
      status.loggedIn = false;
    } else {
      state.claimAttempts[attemptKey] = now;
      if (r.note) state.claimNotes[attemptKey] = r.note;
    }
    // A claim saved while the giveaway's name was unknown gets it once the store tells us.
    if (platform === 'gog' && (r.status === 'claimed' || r.status === 'owned') && !r.key.startsWith('gog-giveaway')) {
      const placeholder = state.claimHistory.find((h) => h.platform === 'gog' && h.key?.startsWith('gog-giveaway') && now - h.at < 14 * 86400000);
      if (placeholder) {
        const meta = (state.freeGames.gog || []).find((g) => g.key === r.key) || {};
        Object.assign(placeholder, {
          key: r.key, title: r.title, url: r.url, image: r.image || meta.image || placeholder.image || '',
          kind: meta.kind || placeholder.kind || '', priceCents: meta.priceCents || placeholder.priceCents || 0, currency: meta.currency || placeholder.currency || '',
        });
        if (r.status === 'claimed') continue;
      }
    }
    if (r.status === 'claimed') {
      const meta = (state.freeGames[platform] || []).find((g) => g.key === r.key) || {};
      state.claimHistory.unshift({
        platform, key: r.key, title: r.title, url: r.url, at: now,
        image: meta.image || '', kind: meta.kind || '', baseGame: meta.baseGame || '', priceCents: meta.priceCents || 0, currency: meta.currency || '',
      });
      if (!state.claimHistory[0].priceCents && r.priceText) Object.assign(state.claimHistory[0], parsePrice(r.priceText));
    }
  }
  status.lastResult = results.map((r) => `${r.title}: ${r.status}${r.note ? ` (${r.note})` : ''}`).join('\n');
  state.claimedKeys[platform] = [...claimedKeys].slice(-500);
  state.storeStatus[platform] = status;

  const update = {
    claimedKeys: state.claimedKeys,
    claimAttempts: state.claimAttempts,
    claimNotes: state.claimNotes,
    claimHistory: state.claimHistory.slice(0, HISTORY_MAX),
    storeStatus: state.storeStatus,
  };
  await showClaimBadge(results.filter((r) => r.status === 'claimed').length);
  if (listed) {
    // Keep what the earlier list knew about the same game, like its end date.
    const before = state.freeGames[platform] || [];
    const merge = (g) => ({ ...before.find((b) => b.key === g.key), ...g, image: g.image || before.find((b) => b.key === g.key)?.image || '' });
    update.freeGames = { ...state.freeGames, [platform]: listed.map((g) => ({ ...merge(g), platform, claimable: true })) };
  }
  await chrome.storage.local.set(update);
}

function shouldTry(game, platform, state, force) {
  if (!game.claimable) return false;
  if ((state.claimedKeys[platform] || []).includes(game.key)) return false;
  const last = state.claimAttempts[`${platform}:${game.key}`];
  return force || !last || Date.now() - last > RETRY_AFTER_MS;
}

// ---------- claiming per store ----------

async function claimEpic(games, state, force, summary) {
  for (const game of games.filter((g) => shouldTry(g, 'epic', state, force))) {
    const url = `${game.url}?lang=en-US`;
    const outcome = await runWorker(url, { platform: 'epic', mode: 'claim', game });
    const result = outcome.results?.[0];
    if (!result) {
      const note = outcome.closed ? 'tab was closed' : 'no answer from the store page';
      await recordResults('epic', [{ ...game, status: 'failed', note }]);
      summary.failed.push(`${game.title} (Epic: ${note})`);
      continue;
    }
    collect(summary, 'epic', [result]);
    if (result.status === 'signedOut') break;
    if (result.status === 'claimed') await sleep(randomBetween(4000, 9000));
  }
}

async function claimSteam(games, state, settings, force, summary) {
  const minReview = Number(settings.steamMinReview) || 0;
  const todo = games.filter((g) => shouldTry(g, 'steam', state, force)
    && (minReview === 0 || g.reviewPercent == null || g.reviewPercent >= minReview));
  if (todo.length === 0) return;
  const outcome = await runWorker(STEAM_WORKER_URL, { platform: 'steam', mode: 'claim', games: todo });
  if (!outcome.results) {
    const note = outcome.closed ? 'tab was closed' : 'no answer from the store';
    await recordResults('steam', todo.map((g) => ({ ...g, status: 'failed', note })));
    summary.failed.push(`Steam (${note})`);
    return;
  }
  collect(summary, 'steam', outcome.results);
}

async function checkGog(shouldClaim, summary) {
  const outcome = await runWorker(GOG_WORKER_URL, { platform: 'gog', mode: shouldClaim ? 'claim' : 'list' });
  if (outcome.results) collect(summary, 'gog', outcome.results);
}

function collect(summary, platform, results) {
  const name = PLATFORM_NAMES[platform];
  for (const r of results) {
    if (r.status === 'claimed') summary.claimed.push(`${r.title} (${name})`);
    else if (r.status === 'signedOut') summary.signedOut.add(name);
    // A failure already reported with the same reason is not reported again.
    else if (r.status === 'failed' && summary.knownNotes[`${platform}:${r.key}`] !== r.note) summary.failed.push(`${r.title} (${name}${r.note ? `: ${r.note}` : ''})`);
  }
}

// ---------- the run ----------

let running = false;

export async function runClaim({ force = false } = {}) {
  if (running) return { busy: true };
  running = true;
  await chrome.storage.local.set({ claimRunning: Date.now() });
  const settings = await getSettings();
  const { claimNotes = {} } = await chrome.storage.local.get('claimNotes');
  const summary = { claimed: [], failed: [], signedOut: new Set(), startedAt: Date.now(), knownNotes: claimNotes };
  try {
    const { freeGames, errors } = await refreshFreeGames();
    summary.failed.push(...errors);
    if (!settings.listOnly) {
      const state = await getState();
      if (settings.autoClaimSteam) await claimSteam(freeGames.steam || [], state, settings, force, summary);
      if (settings.autoClaimEpic) await claimEpic(freeGames.epic || [], state, force, summary);
    }
    if (settings.autoClaimGog) await checkGog(!settings.listOnly, summary);
  } catch (e) {
    summary.failed.push(e.message);
  } finally {
    running = false;
    await chrome.storage.local.set({ claimRunning: 0, lastRunAt: Date.now() });
  }
  await report(summary, settings);
  return { claimed: summary.claimed, failed: summary.failed, signedOut: [...summary.signedOut] };
}

async function report(summary, settings) {
  const signedOut = [...summary.signedOut];
  if (summary.claimed.length) {
    notify(`${summary.claimed.length} free game(s) claimed`, summary.claimed.join('\n'));
  }
  if (signedOut.length) {
    notify('Sign-in needed', `Please sign in to ${signedOut.join(', ')} so free games can be claimed.`, true);
  }
  if (summary.failed.length) {
    notify('Some games could not be claimed', summary.failed.slice(0, 4).join('\n'), true);
  }
  if (settings.discordWebhookUrl && (summary.claimed.length || summary.failed.length || signedOut.length)) {
    const { claimHistory = [] } = await chrome.storage.local.get('claimHistory');
    const games = claimHistory.filter((h) => h.at >= summary.startedAt);
    // One message per game, then one for problems. Paced to stay under Discord's rate limit.
    const messages = [];
    for (const g of games.slice(0, 10)) messages.push(await gameMessage(g));
    if (summary.failed.length || signedOut.length) messages.push({ components: attentionMessage(summary.failed, signedOut) });
    for (const [i, message] of messages.entries()) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, 700));
      await sendDiscord(settings.discordWebhookUrl, message.components, message.files);
    }
  }
}

// ---------- Discord (Components V2) ----------

const STORE_NAME = { steam: 'Steam', epic: 'Epic Games', gog: 'GOG' };
const STORE_COLOR = { steam: 0x66c0f4, epic: 0xe9ebef, gog: 0xb07cf2 };
const GOLD = 0xf2b33d;

const md = (text) => String(text).replace(/([\\*_~`|[\]<>#])/g, '\\$1');
const text = (content) => ({ type: 10, content });
// The store name is long; short_name is the plain brand.
const brandName = () => chrome.runtime.getManifest().short_name || chrome.runtime.getManifest().name;
const footer = () => text(`-# ${brandName()} · <t:${Math.floor(Date.now() / 1000)}:f>`);

function money(cents, currency) {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

// Store pictures come in different shapes and sizes (Steam 460x215, Epic
// 1920x1080), and Discord shows small pictures at their own size and large
// ones at full width. So every picture is cropped to Steam's 460x215 here and
// sent along with the message, making every post the same, compact size.
const CARD_W = 460;
const CARD_H = 215;

async function cardImage(url) {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const scale = Math.max(CARD_W / bitmap.width, CARD_H / bitmap.height);
  const w = bitmap.width * scale;
  const h = bitmap.height * scale;
  const canvas = new OffscreenCanvas(CARD_W, CARD_H);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (CARD_W - w) / 2, (CARD_H - h) / 2, w, h);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
}

// One claimed game: name, type, store and price, a button to the store page,
// then the store's wide picture at full width.
async function gameMessage(g) {
  const kind = g.kind === 'dlc' ? (g.baseGame ? `DLC for ${md(g.baseGame)}` : 'DLC') : g.kind === 'bundle' ? 'Bundle' : 'Full game';
  const price = g.priceCents > 0 ? ` · ~~${money(g.priceCents, g.currency)}~~ **free**` : ' · **free**';
  const url = /^https:\/\//.test(g.url || '') ? g.url : null;
  const store = STORE_NAME[g.platform] || g.platform;
  const parts = [{
    type: 9,
    components: [text(`✅ **Claimed** · added to your ${store} library\n### ${url ? `[${md(g.title)}](${url})` : md(g.title)}\n${kind}${price}`)],
    accessory: { type: 2, style: 5, label: `Open in ${store}`, url: url || 'https://store.steampowered.com/' },
  }];
  const files = [];
  if (/^https:\/\//.test(g.image || '')) {
    let media = g.image;
    try {
      files.push({ name: 'game.jpg', blob: await cardImage(g.image) });
      media = 'attachment://game.jpg';
    } catch (e) {
      console.warn('Could not crop the game picture, sending it as it is:', e.message);
    }
    parts.push({ type: 12, items: [{ media: { url: media }, description: g.title.slice(0, 1000) }] });
  }
  parts.push(footer());
  return { components: [{ type: 17, accent_color: STORE_COLOR[g.platform] || GOLD, components: parts }], files };
}

function attentionMessage(failed, signedOut) {
  const parts = [text('### Auto-claim needs your attention')];
  if (signedOut.length) {
    parts.push(text(`**Sign-in needed:** ${signedOut.map(md).join(', ')}\n-# Sign in once, GameBuddy claims on the next run.`));
  }
  if (failed.length) {
    parts.push(text(`**Not claimed (${failed.length})**\n${failed.slice(0, 10).map((f) => `- ${md(f)}`).join('\n')}`.slice(0, 3500)));
  }
  parts.push(footer());
  return [{ type: 17, accent_color: 0xe67e22, components: parts }];
}

function testMessage() {
  return [{
    type: 17,
    accent_color: GOLD,
    components: [text('### Connected\nClaimed games and problems will be posted in this channel.'), footer()],
  }];
}

// Gives the webhook GameBuddy's name and logo, once per webhook URL. Discord
// only takes a public link for a per-message avatar, but the webhook itself
// can be given a picture directly.
async function setWebhookProfile(webhookUrl) {
  const { webhookProfileFor } = await chrome.storage.local.get('webhookProfileFor');
  const profile = `${webhookUrl}#logo2`; // bump when the logo changes, so webhooks set up before get the new one
  if (webhookProfileFor === profile) return;
  const blob = await (await fetch(chrome.runtime.getURL('icons/avatar.png'))).blob();
  const bitmap = await createImageBitmap(blob, { resizeWidth: 256, resizeHeight: 256, resizeQuality: 'high' });
  const canvas = new OffscreenCanvas(256, 256);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let binary = '';
  for (let i = 0; i < png.length; i += 0x8000) binary += String.fromCharCode(...png.subarray(i, i + 0x8000));
  const res = await fetch(webhookUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: brandName(), avatar: `data:image/png;base64,${btoa(binary)}` }),
  });
  if (res.ok) await chrome.storage.local.set({ webhookProfileFor: profile });
  else console.warn('Could not set the webhook picture:', res.status, await res.text());
}

export async function sendDiscord(webhookUrl, components, files = []) {
  try {
    await setWebhookProfile(webhookUrl).catch((e) => console.warn('Could not set the webhook picture:', e.message));
    const url = new URL(webhookUrl);
    url.searchParams.set('with_components', 'true');
    const payload = {
      username: brandName(),
      flags: 1 << 15, // IS_COMPONENTS_V2
      components,
      attachments: files.map((f, id) => ({ id, filename: f.name })),
    };
    const form = new FormData();
    form.append('payload_json', JSON.stringify(payload));
    files.forEach((f, id) => form.append(`files[${id}]`, f.blob, f.name));
    const res = await fetch(url, { method: 'POST', body: form });
    if (!res.ok) console.error('Discord webhook failed:', res.status, await res.text());
    return res.ok;
  } catch (e) {
    console.error('Discord webhook failed:', e.message);
    return false;
  }
}

function notify(title, message, isProblem = false) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: isProblem ? 'icons/icon-off-128.png' : 'icons/icon-128.png',
    title,
    message: message.slice(0, 400),
    priority: isProblem ? 2 : 1,
  });
}

// ---------- toolbar icon ----------

// Green while GameBuddy claims on its own, grey while it doesn't.
async function updateIcon() {
  const { autoClaimEnabled, listOnly } = await getSettings();
  const on = autoClaimEnabled && !listOnly;
  const path = Object.fromEntries([16, 32, 48, 128].map((size) => [size, `/icons/icon${on ? '' : '-off'}-${size}.png`]));
  await chrome.action.setIcon({ path });
  await chrome.action.setTitle({ title: `GameBuddy: auto-claim is ${on ? 'on' : 'off'}` });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ('autoClaimEnabled' in changes || 'listOnly' in changes)) updateIcon();
});
updateIcon(); // Chrome goes back to the manifest's icon on every start

// ---------- scheduling ----------

// The tick always runs: it keeps the free games list fresh for the popup,
// and claims when auto-claim is on and due.
export async function updateSchedule() {
  const existing = await chrome.alarms.get(TICK_ALARM);
  if (!existing) chrome.alarms.create(TICK_ALARM, { periodInMinutes: 30 });
}

async function onTick() {
  const { autoClaimEnabled } = await getSettings();
  const ran = autoClaimEnabled && (await runIfDue(false));
  if (!ran) {
    const { freeGames } = await chrome.storage.local.get('freeGames');
    if (!freeGames?.updatedAt || Date.now() - freeGames.updatedAt > 25 * 60000) await refreshFreeGames();
  }
  const { keepSignInsAlive: keepAlive } = await getSettings();
  const { lastKeepAliveAt = 0 } = await chrome.storage.local.get('lastKeepAliveAt');
  if (keepAlive && !running && Date.now() - lastKeepAliveAt >= KEEP_ALIVE_MINUTES * 60000) await keepSignInsAlive();
}

// Due when the chosen interval has passed since the last run; checked every
// 30 minutes, so a sleeping computer catches up when it wakes.
async function runIfDue(isBrowserStart) {
  const { autoClaimEnabled, autoClaimFrequency } = await getSettings();
  if (!autoClaimEnabled) return;
  const minutes = FREQUENCY_MINUTES[autoClaimFrequency] ?? 1440;
  const { lastRunAt = 0 } = await chrome.storage.local.get('lastRunAt');
  const isDue = minutes === 0 ? isBrowserStart : Date.now() - lastRunAt >= minutes * 60000;
  if (isDue) await runClaim();
  return isDue;
}

const WHATS_NEW_URL = 'https://gamebuddy.simpliaj.xyz/updated/';

chrome.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
  const { version } = chrome.runtime.getManifest();
  // Reloading an unpacked copy also counts as an update, with the same version.
  if (reason === 'update' && previousVersion !== version && (await getSettings()).showWhatsNew) {
    chrome.tabs.create({ url: `${WHATS_NEW_URL}?v=${version}` });
  }
  updateSchedule();
  refreshFreeGames();
  chrome.storage.local.set({ claimRunning: 0 });
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.storage.local.set({ claimRunning: 0 });
  await updateSchedule();
  // Give the browser a minute to restore the session first.
  chrome.alarms.create(SOON_ALARM, { delayInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === TICK_ALARM) onTick();
  if (alarm.name === SOON_ALARM) runIfDue(true);
});

chrome.tabs.onRemoved.addListener((tabId) => settle(tabId, { closed: true }));

// A fresh service worker never has a run going: clear a flag left behind
// when Chrome stopped the previous one mid-run.
chrome.storage.local.set({ claimRunning: 0 });

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  switch (request.action) {
    case 'claimWorker:getJob':
      chrome.storage.session.get(`job_${tabId}`).then((s) => sendResponse(s[`job_${tabId}`] || null));
      return true;
    case 'claimWorker:ping': {
      const entry = pending.get(tabId);
      if (entry) arm(entry);
      sendResponse(true);
      return false;
    }
    case 'claimWorker:epicFrame': {
      const entry = pending.get(tabId);
      if (entry) arm(entry);
      chrome.tabs.sendMessage(tabId, request, { frameId: 0 }).catch(() => {});
      sendResponse(true);
      return false;
    }
    case 'claimWorker:login':
      if (['steam', 'epic', 'gog'].includes(request.platform)) recordLogin(request.platform, request.loggedIn);
      sendResponse(true);
      return false;
    case 'checkLogins':
      checkLogins().then(sendResponse);
      return true;
    case 'claimsSeen':
      chrome.storage.local.set({ unseenClaims: 0, claimsSeenAt: Date.now() });
      chrome.action.setBadgeText({ text: '' });
      sendResponse(true);
      return false;
    case 'claimWorker:needsUser':
      focusTab(tabId);
      notify('Your help is needed', `${request.reason}. The tab is open for you.`, true);
      sendResponse(true);
      return false;
    case 'claimWorker:done':
      chrome.storage.session.get(`job_${tabId}`).then(async (s) => {
        const job = s[`job_${tabId}`];
        if (job) await recordResults(job.platform, request.results, request.listed || null);
        settle(tabId, { results: request.results || [] });
        sendResponse(true);
      });
      return true;
    case 'claimNow':
      runClaim({ force: true }).then(sendResponse);
      return true;
    case 'refreshFreeGames':
      refreshFreeGames().then(sendResponse);
      return true;
    case 'updateAutoClaimSettings':
      updateSchedule().then(() => sendResponse({ success: true }));
      return true;
    case 'testDiscord':
      sendDiscord(request.webhookUrl, testMessage()).then((ok) => sendResponse({ ok }));
      return true;
    default:
      return false;
  }
});
