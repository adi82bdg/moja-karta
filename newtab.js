import { t as tr, plural, LOCALE, translateDom, setLang, storePref, storedPref, lang } from './i18n.js';
import { findSiteImages, fetchImageData } from './images.js';
import { discoverFeed, loadFeed } from './rss.js';
import { setFx } from './fx.js';
import { dialToGroups, isDialExport } from './import-kart.js';
import { driveConfigured, driveRedirectUrl, driveState, driveConnect, driveDisconnect, driveList, driveUpload, driveDownload } from './drive.js';

document.documentElement.dataset.lang = lang();
translateDom(); // statyczny HTML w wybranym języku, zanim cokolwiek się narysuje
import {
  uid, loadData, saveData, saveLocalOnly, normalizeData, defaultData, normalizeUrl, hostOf,
  titleFromUrl, addTile, makeTile, makeFolder, isFolder, findItem, allTiles,
  pullSync, mergeRemote, hashPin, isAddableUrl, urlKey, collectExtras, restoreExtras, GRADIENTS, ENGINES, newerVersion, DEFAULT_SETTINGS
} from './storage.js';

const $ = s => document.querySelector(s);
const IS_FIREFOX = /\bFirefox\//.test(navigator.userAgent);
const EXT_PAGE = IS_FIREFOX ? 'about:addons' : /\bOPR\//.test(navigator.userAgent) ? 'opera://extensions' : /\bEdg\//.test(navigator.userAgent) ? 'edge://extensions' : 'chrome://extensions';
const TILE_W = { s: 115, m: 150, l: 200 };
const TILE_W_CLASSIC = { s: 160, m: 192, l: 236 };
const TITLE_FONTS = {
  system: 'inherit',
  rounded: '"Nunito", "Segoe UI Rounded", "Arial Rounded MT Bold", system-ui, sans-serif',
  verdana: 'Verdana, Geneva, sans-serif',
  trebuchet: '"Trebuchet MS", "Segoe UI", sans-serif',
  condensed: '"Arial Narrow", "Roboto Condensed", "Segoe UI", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'Consolas, "Courier New", monospace'
};
const UNLOCK_MS = 15 * 60 * 1000;
const AUTHOR = 'adi82bdg';
const EMOJIS = ['🛒','📧','🎬','🎵','📰','💼','🏦','📚','🎮','🍕','✈️','🏠','⚽','💬','📷','🗺️','☁️','🔧','📊','❤️','⭐','🔥','🧾','🎓','🛠️','🚗','🌐','📺'];

let data;
let bgImage = null;
let badges = {};
const thumbs = new Map();
const icons = new Map();   // host -> { img, w, svg, opaque }
let health = {};           // id kafelka -> { ok, status, at }
let changes = {};          // id kafelka -> { n, items, at }
let unlockedUntil = 0;

let dragId = null;
let dragHandled = false;
let mergeTargetId = null;
let pendingRender = false;
let openFolderId = null;
let viewRecent = false;   // zakładka „Ostatnio zamknięte”
const selected = new Set(); // zaznaczone kafelki (Ctrl+klik)
let groupDragId = null;     // przeciągana zakładka grupy
let hoverTimer = null;      // przełączanie grupy po przytrzymaniu kafelka
const RO = () => !!S().readOnly;

/* ================= start ================= */

init();

async function init() {
  data = await loadData();
  const loc = await chrome.storage.local.get(['bgImage', 'badges', 'health', 'changes']);
  health = loc.health || {};
  changes = loc.changes || {};
  bgImage = loc.bgImage || null;
  await loadBgExtras();
  badges = loc.badges || {};
  await loadThumbs();
  await loadIcons();
  try { unlockedUntil = (await chrome.storage.session.get('unlockedUntil')).unlockedUntil || 0; } catch {}

  applySettings();
  render();
  bindStatic();
  tickClock();
  setInterval(tickClock, 1000);
  setInterval(checkLockExpiry, 15000);
  loadWeather();
  setInterval(loadWeather, 30 * 60 * 1000);
  chrome.runtime.sendMessage({ type: 'refreshBadges' }).catch(() => {});
  downloadImportedImages();
  checkNeedsReload();
  setTimeout(() => refreshNews(false), 1500);
  loadRates();
  renderCountdowns();
  setInterval(renderCountdowns, 10 * 60 * 1000);
  showUpdateBar();

  chrome.storage.onChanged.addListener(onStorageChanged);
}

/* ================= wiadomości (RSS) ================= */

const NEWS_TTL = 20 * 60 * 1000;
let newsItems = [];
let newsLoading = false;

async function refreshNews(force) {
  const feeds = S().rssFeeds || [];
  updateNewsButton();
  if (!S().rssOn || !feeds.length) { newsItems = []; renderNews(); return; }
  const { rssCache = {} } = await chrome.storage.local.get('rssCache');
  const stale = feeds.filter(f => force || !rssCache[f.url] || Date.now() - rssCache[f.url].at > NEWS_TTL);
  collectNews(rssCache);
  if (!stale.length) return;
  newsLoading = true;
  renderNews();
  await Promise.all(stale.map(async f => {
    try {
      const r = await loadFeed(f.url);
      rssCache[f.url] = { at: Date.now(), items: r.items.slice(0, 60), error: null };
    } catch (e) {
      rssCache[f.url] = { ...(rssCache[f.url] || { items: [] }), at: Date.now(), error: String(e?.message || e) };
    }
  }));
  for (const k in rssCache) if (!feeds.some(f => f.url === k)) delete rssCache[k];
  await chrome.storage.local.set({ rssCache });
  newsLoading = false;
  collectNews(rssCache);
}

function collectNews(cache) {
  const feeds = S().rssFeeds || [];
  const all = [];
  for (const f of feeds) for (const it of cache[f.url]?.items || []) all.push({ ...it, source: f.title || hostOf(f.url), feed: f.url });
  all.sort((a, b) => b.date - a.date);
  newsItems = all.slice(0, S().rssMax || 50);
  renderNews(cache);
  updateNewsButton();
}

function updateNewsButton() {
  const btn = $('#btn-news');
  const on = S().rssOn && (S().rssFeeds || []).length > 0;
  btn.hidden = !on;
  const unread = newsItems.filter(i => i.date > (S().rssSeen || 0)).length;
  const b = $('#news-count');
  b.hidden = !unread || !$('#news-panel').hidden;
  b.textContent = unread > 99 ? '99+' : unread;
}

function renderNews(cache) {
  const list = $('#news-list');
  if (!list) return;
  list.innerHTML = '';
  const seen = S().rssSeen || 0;
  if (newsLoading && !newsItems.length) { list.innerHTML = tr('<div class="news-empty">Wczytuję wiadomości…</div>'); return; }
  if (!newsItems.length) {
    list.innerHTML = tr('<div class="news-empty">Brak wiadomości.<br>Dodaj kanały w Ustawienia → 📰 Wiadomości.</div>');
  }
  for (const it of newsItems) {
    const a = document.createElement('a');
    a.className = 'news-item' + (it.date > seen ? ' unread' : '');
    a.href = it.link;
    if (S().openInNewTab) { a.target = '_blank'; a.rel = 'noopener'; }
    const t = document.createElement('div');
    t.className = 'news-title';
    t.textContent = it.title;
    const m = document.createElement('div');
    m.className = 'news-meta';
    const fav = favImg(it.feed);
    fav.className = 'news-fav';
    m.append(fav, document.createTextNode(`${it.source}${it.date ? ' · ' + timeAgo(it.date) : ''}`));
    a.append(t, m);
    list.append(a);
  }
  const errs = cache ? (S().rssFeeds || []).filter(f => cache[f.url]?.error) : [];
  if (errs.length) {
    const e = document.createElement('div');
    e.className = 'news-err';
    e.textContent = tr('⚠ Nie udało się wczytać: ') + errs.map(f => f.title || hostOf(f.url)).join(', ');
    list.append(e);
  }
}

function toggleNews(show) {
  const p = $('#news-panel');
  const open = show ?? p.hidden;
  if (open && !$('#pad-panel').hidden) togglePad(false);
  if (open && !$('#nas-panel').hidden) toggleNas(false);
  p.hidden = !open;
  document.body.classList.toggle('news-open', open);
  if (open) {
    refreshNews(false);
  } else if (newsItems.length) {
    // zamknięcie panelu = wiadomości przeczytane
    S().rssSeen = Math.max(...newsItems.map(i => i.date), S().rssSeen || 0);
    save();
    renderNews();
  }
  updateNewsButton();
}

function renderFeedList() {
  const box = $('#rss-list');
  box.innerHTML = '';
  const feeds = S().rssFeeds || [];
  if (!feeds.length) box.innerHTML = tr('<div class="set-row"><div class="set-desc">Nie dodano jeszcze żadnych kanałów.</div></div>');
  feeds.forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'set-row';
    const txt = document.createElement('div');
    txt.className = 'set-text';
    txt.innerHTML = '<div class="set-name"></div><div class="set-desc"></div>';
    txt.querySelector('.set-name').textContent = f.title || hostOf(f.url);
    txt.querySelector('.set-desc').textContent = f.url;
    const ctl = document.createElement('div');
    ctl.className = 'set-ctl';
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'btn ghost small-btn'; x.textContent = '✕'; x.title = tr('Usuń kanał');
    x.onclick = () => { S().rssFeeds.splice(i, 1); save(); renderFeedList(); refreshNews(false); };
    ctl.append(x);
    row.append(txt, ctl);
    box.append(row);
  });
}

async function addFeed(input) {
  const info = $('#rss-info');
  if (!input.trim()) return;
  info.textContent = tr('Szukam kanału…');
  try {
    const f = await discoverFeed(input);
    S().rssFeeds ||= [];
    if (S().rssFeeds.some(x => x.url === f.url)) { info.textContent = tr('Ten kanał już jest na liście.'); return; }
    S().rssFeeds.push({ url: f.url, title: f.title });
    await save();
    info.textContent = tr('✓ Dodano: ') + f.title;
    $('#rss-url').value = '';
    renderFeedList();
    refreshNews(true);
  } catch (e) {
    info.textContent = '⚠ ' + (e.message || e);
  }
}

// odmiana: 1 kanał, 2 kanały, 5 kanałów

// wykryj kanały RSS na stronach z kafelków
async function detectFeedsFromTiles() {
  const info = $('#rss-info');
  const hosts = new Map();
  for (const { tile } of allTiles(data)) if (/^https?:/.test(tile.url)) { try { const o = new URL(tile.url).origin; if (!hosts.has(o)) hosts.set(o, tile); } catch {} }
  const list = [...hosts.values()];
  let found = 0, i = 0, done = 0;
  info.textContent = tr(`Sprawdzam {0} stron…`, list.length);
  const worker = async () => {
    while (i < list.length) {
      const t = list[i++];
      try {
        const f = await discoverFeed(t.url);
        S().rssFeeds ||= [];
        if (!S().rssFeeds.some(x => x.url === f.url)) { S().rssFeeds.push({ url: f.url, title: f.title || t.title }); found++; renderFeedList(); }
      } catch {}
      info.textContent = tr(`Sprawdzono {0} z {1} stron · znaleziono {2} {3}`, ++done, list.length, found, plural(found, 'kanał', 'kanały', 'kanałów'));
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  await save();
  info.textContent = found ? tr(`✓ Dodano {0} {1}. Niepotrzebne usuń krzyżykiem.`, found, plural(found, 'kanał', 'kanały', 'kanałów')) : tr('Nie znaleziono nowych kanałów.');
  refreshNews(true);
}

// pliki dodatku podmienione, ale Chrome nie przeładował dodatku (nowe uprawnienia nie działają)
async function checkNeedsReload() {
  try {
    const disk = await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json();
    const loaded = chrome.runtime.getManifest();
    const missing = (disk.permissions || []).filter(p => !(loaded.permissions || []).includes(p));
    if (disk.version === loaded.version && !missing.length) return;
    const bar = document.createElement('div');
    bar.className = 'reload-bar';
    bar.innerHTML = tr(`<span>🔄 Zainstalowano nową wersję <b></b>, ale Chrome używa jeszcze starej (<i></i>). Przeładuj dodatek, żeby wszystko działało.</span>
      <button type="button" class="btn primary small-btn">Przeładuj teraz</button>`);
    bar.querySelector('b').textContent = disk.version;
    bar.querySelector('i').textContent = loaded.version;
    bar.querySelector('button').onclick = () => chrome.runtime.reload();
    document.body.append(bar);
  } catch {}
}

// kafelki z adresem obrazu (np. z importu z pliku) – pobierz i zapisz obraz lokalnie
let downloadingImages = false;
async function downloadImportedImages() {
  if (downloadingImages) return;
  const todo = allTiles(data).map(x => x.tile).filter(t => t.imageSrc && !t.image && !t.imageSrcFail);
  if (!todo.length) return;
  downloadingImages = true;
  for (const t of todo) {
    let r = null;
    try { r = { ok: true, data: await fetchImageData(t.imageSrc, 640) }; } catch {}
    const it = findItem(data, t.id).item;
    if (!it) continue;
    if (r?.ok) { it.image = r.data; it.imageFit ||= 'contain'; }
    else it.imageSrcFail = true;
    await save();
    safeRender();
  }
  downloadingImages = false;
}

async function loadBgExtras() {
  const keys = ['bgRotate', ...data.groups.map(g => 'gbg_' + g.id)];
  const r = await chrome.storage.local.get(keys);
  rotateImages = r.bgRotate || [];
  groupBgImages.clear();
  for (const g of data.groups) if (r['gbg_' + g.id]) groupBgImages.set(g.id, r['gbg_' + g.id]);
}

async function loadIcons() {
  const hosts = [...new Set(allTiles(data).map(({ tile }) => 'icon_' + hostOf(tile.url)))];
  if (!hosts.length) return;
  const r = await chrome.storage.local.get(hosts);
  for (const k in r) icons.set(k.slice(5), r[k]);
}

async function loadThumbs() {
  const keys = allTiles(data).map(({ tile }) => 'thumb_' + tile.id);
  if (!keys.length) return;
  const r = await chrome.storage.local.get(keys);
  for (const k in r) if (r[k]?.img) thumbs.set(k.slice(6), r[k].img);
}

let thumbTimer;
async function onStorageChanged(ch, area) {
  if (area === 'local') {
    if (ch.bgImage) { bgImage = ch.bgImage.newValue || null; applyBackground(); }
    if (ch.drive) renderDrive();
    if (ch.update) { showUpdateBar(); renderUpdateStatus(); }
    if (ch.badges) { badges = ch.badges.newValue || {}; safeRender(); }
    if (ch.health) { health = ch.health.newValue || {}; safeRender(); }
    if (ch.changes) { changes = ch.changes.newValue || {}; safeRender(); }
    if (ch.backupLast && !$('#settings-modal').hidden) showBackupInfo();
    if (ch.syncStatus && !$('#settings-modal').hidden) showSyncInfo();
    if ('captureProgress' in ch) showCaptureProgress(ch.captureProgress.newValue);
    let thumbChanged = false;
    for (const k in ch) if (k.startsWith('thumb_')) {
      const v = ch[k].newValue;
      if (v?.img) thumbs.set(k.slice(6), v.img); else thumbs.delete(k.slice(6));
      thumbChanged = true;
    }
    if (thumbChanged) { clearTimeout(thumbTimer); thumbTimer = setTimeout(safeRender, 300); }
    let iconChanged = false;
    for (const k in ch) if (k.startsWith('icon_')) {
      const v = ch[k].newValue;
      if (v) icons.set(k.slice(5), v); else icons.delete(k.slice(5));
      iconChanged = true;
    }
    if (iconChanged) { clearTimeout(thumbTimer); thumbTimer = setTimeout(safeRender, 250); }
    if (ch.data) {
      if (JSON.stringify(ch.data.newValue) === JSON.stringify(data)) return;
      const nd = normalizeData(ch.data.newValue);
      if (nd) { data = nd; applySettings(); await loadThumbs(); await loadIcons(); safeRender(); renderPad(true); renderCountdowns(); }
    }
  } else if (area === 'sync') {
    if (!S().sync || !ch.sd_meta?.newValue) return;
    if (ch.sd_meta.newValue.updatedAt <= data.updatedAt) return;
    try {
      const remote = await pullSync();
      if (remote && remote.updatedAt > data.updatedAt) {
        data = mergeRemote(remote, data);
        await saveLocalOnly(data);
        applySettings();
        safeRender();
        renderPad(true);
      }
    } catch (e) { console.warn(e); }
  } else if (area === 'session' && ch.unlockedUntil) {
    unlockedUntil = ch.unlockedUntil.newValue || 0;
    safeRender();
  }
}

function save() { return saveData(data); }

const S = () => data.settings;
const currentGroup = () => data.groups.find(g => g.id === data.activeGroup) || data.groups[0];

/* ================= blokada PIN ================= */

const isUnlocked = () => Date.now() < unlockedUntil;
const groupVisible = g => !g.locked || !S().pinHash || isUnlocked();
const hasLockedGroups = () => !!S().pinHash && data.groups.some(g => g.locked);

async function setUnlocked(on) {
  unlockedUntil = on ? Date.now() + UNLOCK_MS : 0;
  try { await chrome.storage.session.set({ unlockedUntil }); } catch {}
  render();
}

let wasUnlocked = false;
function checkLockExpiry() {
  const now = isUnlocked();
  if (wasUnlocked && !now) render();
  wasUnlocked = now;
}

async function verifyPin(pin) {
  const s = S();
  if (!s.pinHash) return true;
  return (await hashPin(pin, s.pinSalt)) === s.pinHash;
}

/* ================= wygląd ================= */

function applySettings() {
  const s = S();
  // język z ustawień (np. zmieniony na innym komputerze) – zapamiętaj i przeładuj stronę, jeśli trzeba
  const pref = s.lang || 'auto';
  if (pref !== storedPref()) {
    storePref(pref);
    if (setLang(pref) !== document.documentElement.dataset.lang && !sessionStorage.getItem('langReload')) {
      sessionStorage.setItem('langReload', '1'); // zabezpieczenie przed pętlą przeładowań
      location.reload();
      return;
    }
  }
  const root = document.documentElement.style;
  root.setProperty('--cols', s.columns);
  root.setProperty('--tile-w', (s.layout === 'classic' ? TILE_W_CLASSIC : TILE_W)[s.tileSize] + 'px');
  root.setProperty('--gap', s.tileSize === 's' ? '16px' : s.tileSize === 'l' ? '26px' : '20px');
  document.body.classList.toggle('light', s.theme === 'light');
  if (s.accent) root.setProperty('--accent', s.accent); else root.removeProperty('--accent');
  document.body.classList.toggle('classic', s.layout === 'classic');
  document.body.classList.toggle('dash', s.layout === 'dashboard');
  document.documentElement.style.setProperty('--cell', (DASH_CELL?.[s.tileSize] || 106) + 'px');
  if (s.layout !== 'dashboard' && typeof dashEdit !== 'undefined' && dashEdit) { dashEdit = false; document.body.classList.remove('dash-editing'); }
  const de = document.getElementById('btn-dash-edit');
  if (de) de.hidden = s.layout !== 'dashboard' || !!s.readOnly;
  root.setProperty('--title-font', TITLE_FONTS[s.titleFont] || 'inherit');
  root.setProperty('--title-size', (s.titleSize || 13) + 'px');
  root.setProperty('--title-weight', s.titleBold ? '700' : '500');
  document.body.classList.toggle('custom-title-color', !!s.titleColor);
  if (s.titleColor) root.setProperty('--title-color', s.titleColor); else root.removeProperty('--title-color');
  document.body.dataset.frame = s.frame || 'normal';
  root.setProperty('--tile-bg-a', String((s.tileBgAlpha ?? 0) / 100));
  document.body.classList.toggle('glass', s.tileStyle === 'glass');
  document.body.classList.toggle('clear-tiles', s.tileStyle === 'clear');
  document.body.classList.toggle('clear-icons', s.iconStyle !== 'box');
  document.body.classList.toggle('custom-icon-size', s.iconSize > 0);
  if (s.iconSize > 0) {
    root.setProperty('--icon-size', s.iconSize + '%');
    root.setProperty('--icon-size-n', String(s.iconSize / 100 * 0.8));
  } else { root.removeProperty('--icon-size'); root.removeProperty('--icon-size-n'); }
  document.body.classList.toggle('no-titles', !s.showTitles);
  $('#clock').hidden = !s.showClock || s.layout === 'dashboard';
  document.body.dataset.hover = s.tileHover || 'lift';
  if (typeof updatePadButton === 'function' && data.pad) updatePadButton();
  if (typeof updateNasButton === 'function' && document.getElementById('btn-nas')) updateNasButton();
  if (s.fx !== appliedFx.k || s.fxAmount !== appliedFx.a) { appliedFx = { k: s.fx, a: s.fxAmount }; setFx(s.fx, s.fxAmount); }
  $('#search').hidden = !s.showSearch;
  applyBackground();
}

const groupBgImages = new Map();   // id grupy -> zdjęcie tła
let appliedFx = { k: null, a: null };
let cropDraft = null;              // kadr ustawiany na żywo
let rotateImages = [];             // zmieniające się zdjęcia
let rotateOpenIdx = null;

function effectiveBg() {
  const s = S();
  const g = !viewRecent && currentGroup();
  const o = g?.bg;
  if (o && o.type) {
    return { type: o.type, gradient: o.i ?? s.bgGradient, color: o.v || s.bgColor,
      image: o.type === 'image' ? groupBgImages.get(g.id) : bgImage, pos: o.pos || null, owner: g };
  }
  return { type: s.bgType, gradient: s.bgGradient, color: s.bgColor, image: bgImage, pos: s.bgPos || null, owner: null };
}
const PHOTO_BG = ['image', 'bing', 'rotate', 'wood'];

// kadr zdjęcia: położenie (x, y w %) i przybliżenie (z w %)
function applyCrop(pos, type) {
  const bg = $('#bg');
  if (!PHOTO_BG.includes(type)) { bg.style.transform = ''; return; }
  const p = pos || { x: 50, y: 50, z: 100 };
  bg.style.backgroundPosition = `${p.x}% ${p.y}%`;
  bg.style.transformOrigin = `${p.x}% ${p.y}%`;
  bg.style.transform = p.z > 100 ? `scale(${p.z / 100})` : '';
}

function rotatePick() {
  const n = rotateImages.length;
  if (!n) return null;
  const mode = S().rotateMode;
  let i;
  if (mode === 'hour') i = Math.floor(Date.now() / 36e5) % n;
  else if (mode === 'open') { if (rotateOpenIdx === null || rotateOpenIdx >= n) rotateOpenIdx = Math.floor(Math.random() * n); i = rotateOpenIdx; }
  else { const d = new Date(); i = (d.getFullYear() * 400 + d.getMonth() * 31 + d.getDate()) % n; }
  return rotateImages[i];
}

function applyBackground() {
  const s = S();
  const e = effectiveBg();
  const bg = $('#bg');
  const dim = $('#bg-dim');
  const credit = $('#bing-credit');
  credit.hidden = true;
  dim.style.opacity = 0;
  if (e.type === 'rotate' && rotatePick()) {
    bg.style.background = `#000 url("${rotatePick()}") center / cover no-repeat`;
    dim.style.opacity = s.bgDim / 100;
  } else if (e.type === 'image' && e.image) {
    bg.style.background = `#000 url("${e.image}") center / cover no-repeat`;
    dim.style.opacity = s.bgDim / 100;
  } else if (e.type === 'bing') {
    dim.style.opacity = s.bgDim / 100;
    loadBing();
  } else if (e.type === 'wood') {
    bg.style.background = `#262626 url("${woodTexture()}") center / cover no-repeat`;
    dim.style.opacity = s.bgDim / 100;
  } else if (e.type === 'color') {
    bg.style.background = e.color;
  } else {
    bg.style.background = GRADIENTS[e.gradient] || GRADIENTS[0];
  }
  applyCrop(cropDraft || e.pos, e.type);
}

/* ---------- tło: ciemne deski (rysowane w przeglądarce) ---------- */

let woodCache = null;
function woodTexture() {
  if (woodCache) return woodCache;
  const W = 1920, H = 1200;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const plankW = 120;
  for (let x = 0, i = 0; x < W; x += plankW, i++) {
    const base = 34 + Math.floor(rnd() * 16);            // odcień deski
    g.fillStyle = `rgb(${base},${base},${base + 1})`;
    g.fillRect(x, 0, plankW, H);
    // słoje
    for (let k = 0; k < 70; k++) {
      const gx = x + rnd() * plankW;
      const amp = 1 + rnd() * 5, freq = 0.002 + rnd() * 0.01, ph = rnd() * 6.28;
      const light = rnd() < 0.5;
      g.strokeStyle = light ? `rgba(255,255,255,${0.02 + rnd() * 0.05})` : `rgba(0,0,0,${0.05 + rnd() * 0.12})`;
      g.lineWidth = 0.5 + rnd() * 1.6;
      g.beginPath();
      for (let y = 0; y <= H; y += 12) {
        const px = gx + Math.sin(y * freq + ph) * amp;
        y === 0 ? g.moveTo(px, y) : g.lineTo(px, y);
      }
      g.stroke();
    }
    // sęki
    for (let k = 0; k < 2; k++) if (rnd() < 0.35) {
      const kx = x + 20 + rnd() * (plankW - 40), ky = rnd() * H;
      const r = 6 + rnd() * 10;
      const grad = g.createRadialGradient(kx, ky, 1, kx, ky, r * 2.2);
      grad.addColorStop(0, 'rgba(0,0,0,.45)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grad;
      g.beginPath(); g.ellipse(kx, ky, r, r * 2.2, 0, 0, 6.28); g.fill();
    }
    // szczelina między deskami
    const sh = g.createLinearGradient(x, 0, x + 6, 0);
    sh.addColorStop(0, 'rgba(0,0,0,.75)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = sh;
    g.fillRect(x, 0, 6, H);
    g.fillStyle = 'rgba(255,255,255,.04)';
    g.fillRect(x + plankW - 1, 0, 1, H);
  }
  // winieta
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.95);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(1, 'rgba(0,0,0,.45)');
  g.fillStyle = v;
  g.fillRect(0, 0, W, H);
  woodCache = c.toDataURL('image/jpeg', 0.85);
  return woodCache;
}

/* ---------- tapeta dnia Bing ---------- */

const todayStr = () => new Date().toLocaleDateString('sv-SE'); // RRRR-MM-DD

async function loadBing() {
  const bg = $('#bg');
  let cache = (await chrome.storage.local.get('bingCache')).bingCache;
  if (!cache || cache.date !== todayStr()) {
    try {
      const r = await fetch(`https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=${lang() === 'pl' ? 'pl-PL' : 'en-US'}`);
      const j = await r.json();
      const im = j.images[0];
      cache = {
        date: todayStr(),
        url: 'https://www.bing.com' + im.url.replace(/_\d+x\d+\./, '_UHD.'),
        fallback: 'https://www.bing.com' + im.url,
        title: im.title || '',
        copyright: im.copyright || '',
        link: im.copyrightlink || 'https://www.bing.com'
      };
      await chrome.storage.local.set({ bingCache: cache });
    } catch (e) {
      if (!cache) { bg.style.background = GRADIENTS[0]; return; }
    }
  }
  if (effectiveBg().type !== 'bing') return;
  const img = new Image();
  img.onload = () => { if (effectiveBg().type === 'bing') { bg.style.background = `#000 url("${img.src}") center / cover no-repeat`; applyCrop(cropDraft || effectiveBg().pos, 'bing'); } };
  img.onerror = () => { if (img.src !== cache.fallback) img.src = cache.fallback; };
  img.src = cache.url;
  const credit = $('#bing-credit');
  credit.textContent = '📷 ' + [cache.title, cache.copyright].filter(Boolean).join(' — ');
  credit.href = cache.link;
  credit.hidden = false;
}

/* ---------- ikony ---------- */

function autoColor(url) {
  const h = hostOf(url);
  let x = 0;
  for (const c of h) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return `hsl(${x % 360} 55% 42%)`;
}

function chromeFavicon(pageUrl, size = 64) {
  if (IS_FIREFOX) return gstaticIcon(pageUrl, Math.max(size, 64)); // Firefox nie ma wbudowanych ikon _favicon
  const u = new URL(chrome.runtime.getURL('/_favicon/'));
  u.searchParams.set('pageUrl', pageUrl);
  u.searchParams.set('size', String(size));
  return u.toString();
}

function gstaticIcon(url, size = 256) {
  let origin = url;
  try { origin = new URL(url).origin; } catch {}
  return `https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=${encodeURIComponent(origin)}&size=${size}`;
}

// prośby o lepsze ikony – zbierane i wysyłane paczką do tła
const iconWanted = new Set();
const iconAsked = new Set();
let iconTimer;
function wantIcon(url, force = false) {
  if (!/^https?:/i.test(url)) return;
  iconWanted.add(url);
  clearTimeout(iconTimer);
  iconTimer = setTimeout(() => {
    const urls = [...iconWanted];
    iconWanted.clear();
    chrome.runtime.sendMessage({ type: 'resolveIcons', urls, force }).catch(() => {});
  }, force ? 0 : 200);
}

function favImg(url, tile) {
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.draggable = false;
  if (tile?.icon) {
    img.src = tile.icon;
    return img;
  }
  const rec = icons.get(hostOf(url));
  if (rec?.img) {
    img.src = rec.img;
    if (rec.opaque) img.classList.add('opaque');
    if (!rec.svg && rec.w < 64) img.classList.add('lowres');
    // ikona pobrana wcześniej tylko z Google albo stara -> poproś o lepszą (raz na otwarcie karty)
    if ((!rec.viaPage || Date.now() - rec.at > 30 * 24 * 3600e3) && !iconAsked.has(hostOf(url))) {
      iconAsked.add(hostOf(url));
      wantIcon(url);
    }
    return img;
  }
  if (!rec?.fail) wantIcon(url);
  img.src = gstaticIcon(url);
  img.onerror = () => { img.onerror = null; img.src = chromeFavicon(url); };
  return img;
}

function applyTileIconSize(wrap, pct) {
  wrap.style.setProperty('width', pct + '%', 'important');
  wrap.style.setProperty('max-width', 'none', 'important');
  wrap.classList.add('sized');
}

function badgeFor(url) {
  if (!S().badges) return 0;
  return badges[hostOf(url)]?.n || 0;
}
function badgeEl(n) {
  const b = document.createElement('span');
  b.className = 'badge';
  b.textContent = n > 99 ? '99+' : n;
  return b;
}

/* ================= rysowanie ================= */

function safeRender() {
  if (dragId) { pendingRender = true; return; }
  render();
}

function render() {
  renderGroups();
  renderGrid(false);
  if (openFolderId) renderFolder();
  $('#btn-lock').hidden = !(hasLockedGroups() && isUnlocked());
}

function renderGroups() {
  const nav = $('#groups');
  nav.innerHTML = '';
  for (const g of data.groups) {
    const b = document.createElement('button');
    b.className = 'group-tab' + (g.id === data.activeGroup && !viewRecent ? ' active' : '');
    b.textContent = (g.locked && S().pinHash ? (isUnlocked() ? '🔓 ' : '🔒 ') : '') + g.name;
    if (g.color) { b.classList.add('colored'); b.style.setProperty('--gc', g.color); }
    b.title = tr('Kliknij dwukrotnie, aby zmienić nazwę');
    b.onclick = () => switchGroup(g.id);
    b.ondblclick = () => renameGroup(g);
    b.oncontextmenu = e => { e.preventDefault(); groupMenu(g, e.clientX, e.clientY); };
    b.dataset.gid = g.id;
    b.draggable = !RO();
    b.ondragstart = e => {
      groupDragId = g.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', '');
      requestAnimationFrame(() => b.classList.add('dragging'));
    };
    b.ondragend = () => {
      b.classList.remove('dragging');
      if (!groupDragId) return;
      groupDragId = null;
      const order = [...document.querySelectorAll('#groups .group-tab[data-gid]')].map(x => x.dataset.gid);
      const byId = new Map(data.groups.map(x => [x.id, x]));
      const next = order.map(id => byId.get(id)).filter(Boolean);
      if (next.length === data.groups.length && next.some((x, i) => x !== data.groups[i])) { data.groups = next; save(); }
      renderGroups();
    };
    b.ondragover = e => {
      if (groupDragId) {
        e.preventDefault();
        const dragging = document.querySelector(`#groups .group-tab[data-gid="${CSS.escape(groupDragId)}"]`);
        if (!dragging || dragging === b) return;
        const r = b.getBoundingClientRect();
        b.parentNode.insertBefore(dragging, e.clientX > r.left + r.width / 2 ? b.nextSibling : b);
        return;
      }
      if (!dragId && !RO() && hasLink(e.dataTransfer) && groupVisible(g)) {
        // link z zewnątrz (inna karta, zakładki, pulpit) – doda się do tej grupy
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        b.classList.add('drop-target');
        return;
      }
      if (!dragId || g.id === data.activeGroup || !groupVisible(g)) return;
      e.preventDefault();
      b.classList.add('drop-target');
      // przytrzymaj kafelek nad zakładką – przeniesie się do tej grupy i grupa się otworzy
      if (!hoverTimer) hoverTimer = setTimeout(() => {
        hoverTimer = null;
        if (!dragId) return;
        const id = dragId;
        dragHandled = true;
        dragId = null;
        pendingRender = false;
        moveItemToGroup(id, g.id);
        switchGroup(g.id);
      }, 750);
    };
    b.ondragleave = () => { b.classList.remove('drop-target'); clearTimeout(hoverTimer); hoverTimer = null; };
    b.ondrop = e => {
      e.preventDefault();
      clearTimeout(hoverTimer); hoverTimer = null;
      b.classList.remove('drop-target');
      if (dragId) { dragHandled = true; moveItemToGroup(dragId, g.id); }
      else if (!groupDragId && !RO()) { e.stopPropagation(); dropLinks(e.dataTransfer, g.id); }
    };
    nav.append(b);
  }
  if (S().showRecent && chrome.sessions) {
    const r = document.createElement('button');
    r.className = 'group-tab recent' + (viewRecent ? ' active' : '');
    r.textContent = tr('🕘 Ostatnio zamknięte');
    r.onclick = () => { viewRecent = true; renderGroups(); renderGrid(true); applyBackground(); };
    nav.append(r);
  }
  const add = document.createElement('button');
  add.className = 'group-tab add';
  add.textContent = '+';
  add.title = tr('Nowa grupa');
  add.onclick = () => newGroup();
  nav.append(add);
}

function switchGroup(id) {
  if (selected.size) clearSelection();
  if (viewRecent) { viewRecent = false; data.activeGroup = id; save(); renderGroups(); renderGrid(true); applyBackground(); return; }
  if (id === data.activeGroup) return;
  data.activeGroup = id;
  save();
  renderGroups();
  renderGrid(true);
  applyBackground();
}

function renderGrid(anim) {
  const grid = $('#grid');
  grid.innerHTML = '';
  grid.classList.remove('anim', 'dash-grid', 'editing');
  const g = currentGroup();

  if (viewRecent) { renderRecent(grid); if (anim) { void grid.offsetWidth; grid.classList.add('anim'); } return; }

  if (!groupVisible(g)) {
    grid.append(lockPanel(g));
    return;
  }

  setTimeout(() => { if (typeof scheduleInteg === 'function') scheduleInteg(); }, 0);
  grid.classList.toggle('dash-grid', isDash());
  if (isDash()) { renderDash(grid, g); if (anim) { void grid.offsetWidth; grid.classList.add('anim'); } return; }
  $('#dash-bar').hidden = true;

  g.tiles.forEach((it, i) => {
    const el = isFolder(it) ? folderEl(it) : tileEl(it, null);
    el.style.setProperty('--i', i);
    if (i < 9) {
      const k = document.createElement('span');
      k.className = 'key-hint';
      k.textContent = i + 1;
      el.append(k);
    }
    grid.append(el);
  });

  if (S().showAddTile && !RO()) {
    const add = addTileEl(() => openTileModal(null, null));
    add.style.setProperty('--i', g.tiles.length);
    grid.append(add);
  } else if (!g.tiles.length) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.textContent = tr('Pusta grupa – kliknij prawym przyciskiem myszy na tle i wybierz „Dodaj stronę…”, albo przeciągnij tu link.');
    grid.append(hint);
  }

  if (anim) { void grid.offsetWidth; grid.classList.add('anim'); }
}

async function renderRecent(grid) {
  let list = [];
  try { list = await chrome.sessions.getRecentlyClosed({ maxResults: 25 }); } catch {}
  if (!viewRecent) return;
  grid.innerHTML = '';
  const tabs = [];
  for (const e of list) {
    if (e.tab) tabs.push({ s: e.tab, at: e.lastModified });
    else if (e.window) tabs.push({ s: e.window, at: e.lastModified, win: true });
  }
  const real = tabs.filter(x => x.win || /^(https?|file|ftp):/.test(x.s.url || ''));
  if (!real.length) {
    const h = document.createElement('div');
    h.className = 'empty-hint';
    h.textContent = tr('Brak ostatnio zamkniętych kart.');
    grid.append(h);
    return;
  }
  real.forEach((x, i) => {
    const a = document.createElement('a');
    a.className = 'tile recent-tile';
    a.href = x.win ? '#' : x.s.url;
    a.style.setProperty('--i', i);
    const thumb = document.createElement('div');
    thumb.className = 'thumb plain';
    thumb.style.background = x.win ? '#4a5068' : autoColor(x.s.url);
    const w = document.createElement('div');
    w.className = 'fav-wrap';
    if (x.win) { w.innerHTML = '<span class="emoji-icon">🗔</span>'; }
    else w.append(favImg(x.s.url));
    thumb.append(w);
    const ago = document.createElement('span');
    ago.className = 'recent-ago';
    ago.textContent = timeAgo(x.at * 1000);
    thumb.append(ago);
    const title = document.createElement('div');
    title.className = 'title';
    const tt = document.createElement('span');
    tt.className = 't-text';
    tt.textContent = x.win ? tr(`Okno ({0} kart)`, x.s.tabs?.length || 0) : (x.s.title || hostOf(x.s.url));
    title.append(tt);
    a.title = x.win ? tr('Przywróć całe okno') : `${x.s.title}\n${x.s.url}`;
    a.append(thumb, title);
    a.onclick = e => { e.preventDefault(); chrome.sessions.restore(x.s.sessionId); };
    a.oncontextmenu = e => {
      e.preventDefault(); e.stopPropagation();
      if (x.win) return;
      showMenu(e.clientX, e.clientY, [
        { label: tr('Przywróć kartę'), action: () => chrome.sessions.restore(x.s.sessionId) },
        { label: tr('Dodaj do kafelków'), action: () => { const t = addTile(data, data.activeGroup, { url: x.s.url, title: x.s.title }); save(); toast(tr(`Dodano „{0}” do „{1}”`, t.title, currentGroup().name)); } }
      ]);
    };
    grid.append(a);
  });
}

function timeAgo(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return tr('przed chwilą');
  if (m < 60) return tr('{0} min temu', m);
  const h = Math.round(m / 60);
  if (h < 24) return tr(`{0} godz. temu`, h);
  return tr('{0} dni temu', Math.round(h / 24));
}

function addTileEl(onClick) {
  const add = document.createElement('a');
  add.className = 'tile add-tile';
  add.href = '#';
  add.innerHTML = `<div class="thumb">+</div><div class="title">${tr('Dodaj')}</div>`;
  add.onclick = e => { e.preventDefault(); onClick(); };
  return add;
}

function lockPanel(g) {
  const p = document.createElement('form');
  p.className = 'lock-panel';
  p.innerHTML = tr(`<div class="big">🔒</div><div>Grupa „<b></b>” jest chroniona PIN-em</div>
    <input type="password" inputmode="numeric" autocomplete="off" placeholder="PIN">
    <button class="btn primary" type="submit">Odblokuj</button><div class="error"></div>`);
  p.querySelector('b').textContent = g.name;
  const inp = p.querySelector('input');
  p.onsubmit = async e => {
    e.preventDefault();
    if (await verifyPin(inp.value)) {
      setUnlocked(true);
      renderGrid(true);
    } else {
      p.querySelector('.error').textContent = tr('Nieprawidłowy PIN');
      inp.value = '';
      p.classList.remove('shake'); void p.offsetWidth; p.classList.add('shake');
    }
  };
  setTimeout(() => inp.focus(), 50);
  return p;
}

function tileEl(t, folder) {
  const a = document.createElement('a');
  a.className = 'tile';
  a.href = t.url;
  a.title = `${t.title}\n${t.url}`;
  a.draggable = !RO();
  a.dataset.id = t.id;
  if (selected.has(t.id)) a.classList.add('selected');
  if (S().openInNewTab) { a.target = '_blank'; a.rel = 'noopener'; }
  a.addEventListener('click', e => {
    if (!RO() && (e.ctrlKey || e.metaKey || e.shiftKey || selected.size)) { e.preventDefault(); toggleSelect(t.id, e.shiftKey); return; }
    if (t.incognito) { e.preventDefault(); openIncognito([t.url]); }
  });
  a.addEventListener('auxclick', e => { if (e.button === 1 && t.incognito) { e.preventDefault(); openIncognito([t.url]); } });

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  if (t.incognito) { const ic = document.createElement('span'); ic.className = 'incog-badge'; ic.title = tr('Otwiera się w oknie incognito'); ic.textContent = '🕶'; setTimeout(() => thumb.append(ic)); }
  const shot = thumbs.get(t.id) && (t.preview === true || (t.preview !== false && S().thumbnails)) && thumbs.get(t.id);

  if (t.image && (t.imageFit || 'contain') === 'contain') {
    // logo „zmieszczone” leży na zwykłym tle kafelka – przezroczystość zostaje zachowana
    thumb.classList.add('plain', 'img-contain');
    thumb.style.background = t.color || autoColor(t.url);
    const im = document.createElement('img');
    im.className = 'tile-img';
    im.alt = '';
    im.draggable = false;
    im.src = t.image;
    thumb.append(im);
  } else if (t.image) {
    thumb.style.backgroundImage = `url("${t.image}")`;
  } else if (t.emoji) {
    thumb.classList.add('plain');
    thumb.style.background = t.color || autoColor(t.url);
    const e = document.createElement('span');
    e.className = 'emoji-icon';
    e.textContent = t.emoji;
    if (t.iconSize > 0) e.style.fontSize = `calc(var(--tile-w) * ${t.iconSize / 100 * 0.8})`;
    thumb.append(e);
  } else if (shot) {
    thumb.classList.add('shot');
    thumb.style.backgroundImage = `url("${shot}")`;
    const m = document.createElement('div');
    m.className = 'mini-fav';
    m.append(favImg(t.url, t));
    thumb.append(m);
  } else {
    thumb.classList.add('plain');
    thumb.style.background = t.color || autoColor(t.url);
    const w = document.createElement('div');
    w.className = 'fav-wrap';
    w.append(favImg(t.url, t));
    if (t.iconSize > 0) applyTileIconSize(w, t.iconSize);
    thumb.append(w);
  }

  const title = document.createElement('div');
  title.className = 'title';
  let tf;
  if (t.emoji && !t.icon) { tf = document.createElement('span'); tf.className = 't-fav t-emoji'; tf.textContent = t.emoji; }
  else { tf = favImg(t.url, t); tf.className = (tf.className + ' t-fav').trim(); }
  const tt = document.createElement('span');
  tt.className = 't-text';
  tt.textContent = t.title;
  title.append(tf, tt);

  const more = document.createElement('button');
  more.className = 'more';
  more.type = 'button';
  more.textContent = '⋯';
  more.title = tr('Opcje');
  more.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    const r = more.getBoundingClientRect();
    tileMenu(t, folder, r.left, r.bottom + 4);
  };

  a.append(thumb, title, more);
  const n = badgeFor(t.url);
  if (n) a.append(badgeEl(n));
  if (t.note) {
    a.title += `\n📝 ${t.note}`;
    if (S().showNotes) {
      const nt = document.createElement('div');
      nt.className = 'tile-note';
      nt.textContent = t.note;
      a.append(nt);
    }
  }
  const h = health[t.id];
  if (h && !h.ok) {
    const d = document.createElement('span');
    d.className = 'down-dot';
    d.title = tr(`Strona nie odpowiada{0} – sprawdzono {1}`, h.status ? tr(' (kod {0})', h.status) : '', new Date(h.at).toLocaleString(LOCALE()));
    thumb.append(d);
    a.title += '\n⚠ ' + d.title;
  }
  const c = changes[t.id];
  if (t.watch && c?.n) {
    const nb = document.createElement('span');
    nb.className = 'new-badge';
    nb.textContent = `NOWE ${c.n > 9 ? '9+' : c.n}`;
    nb.title = tr('Nowości na stronie:\n• ') + (c.items || []).join('\n• ');
    thumb.append(nb);
  } else if (t.watch) {
    const w = document.createElement('span');
    w.className = 'watch-eye';
    w.title = tr('Obserwujesz zmiany na tej stronie');
    w.textContent = '👁';
    thumb.append(w);
  }
  if (t.svc?.kind) decorateSvcTile(a, thumb, t);
  a.addEventListener('mousedown', ev => { if (ev.button <= 1 && changes[t.id]) clearChanges(t.id); });

  a.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); tileMenu(t, folder, e.clientX, e.clientY); };
  bindDrag(a, t.id);
  return a;
}

function folderEl(f) {
  const a = document.createElement('a');
  a.className = 'tile folder-tile';
  a.href = '#';
  a.title = `${f.title} (${f.tiles.length})`;
  a.draggable = true;
  a.dataset.id = f.id;
  a.dataset.folder = '1';

  const thumb = document.createElement('div');
  thumb.className = 'thumb folder';
  const icons = document.createElement('div');
  icons.className = 'folder-icons';
  f.tiles.slice(0, 4).forEach(t => {
    const s = document.createElement('span');
    if (t.emoji) s.textContent = t.emoji; else s.append(favImg(t.url, t));
    icons.append(s);
  });
  thumb.append(icons);

  const title = document.createElement('div');
  title.className = 'title';
  title.innerHTML = '<span class="t-folder">📁</span><span class="t-text"></span>';
  title.querySelector('.t-text').textContent = f.title;

  const more = document.createElement('button');
  more.className = 'more';
  more.type = 'button';
  more.textContent = '⋯';
  more.onclick = e => {
    e.preventDefault(); e.stopPropagation();
    const r = more.getBoundingClientRect();
    folderMenu(f, r.left, r.bottom + 4);
  };

  a.append(thumb, title, more);
  const n = f.tiles.reduce((s, t) => s + badgeFor(t.url), 0);
  if (n) a.append(badgeEl(n));

  a.onclick = e => {
    e.preventDefault();
    if (!RO() && (e.ctrlKey || e.metaKey || e.shiftKey || selected.size)) { toggleSelect(f.id, e.shiftKey); return; }
    openFolder(f.id);
  };
  if (selected.has(f.id)) a.classList.add('selected');
  a.draggable = !RO();
  a.onauxclick = e => { if (e.button === 1) { e.preventDefault(); openAll(f.tiles); } };
  a.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); folderMenu(f, e.clientX, e.clientY); };
  bindDrag(a, f.id);
  return a;
}

/* ================= menu ================= */

function tileMenu(t, folder, x, y) {
  if (RO()) {
    return showMenu(x, y, [
      { label: t.incognito ? tr('🕶 Otwórz (incognito)') : tr('Otwórz'), action: () => t.incognito ? openIncognito([t.url]) : (location.href = t.url) },
      { label: tr('Otwórz w nowej karcie'), action: () => chrome.tabs.create({ url: t.url, active: false }) },
      { label: tr('🕶 Otwórz w oknie incognito'), action: () => openIncognito([t.url]) },
      { label: tr('Kopiuj adres'), action: () => navigator.clipboard.writeText(t.url).then(() => toast(tr('Skopiowano adres'))) },
      '-',
      { label: tr('🔓 Odblokuj edycję'), action: () => setReadOnly(false) }
    ]);
  }
  const g = findItem(data, t.id).group;
  const others = data.groups.filter(x => x.id !== g?.id && groupVisible(x));
  const items = [
    { label: tr('Otwórz w nowej karcie'), action: () => chrome.tabs.create({ url: t.url, active: false }) },
    { label: tr('🕶 Otwórz w oknie incognito'), action: () => openIncognito([t.url]) },
    { label: tr('Edytuj'), action: () => openTileModal(t, folder) },
    { label: selected.has(t.id) ? tr('☐ Odznacz') : tr('☑ Zaznacz (Ctrl+klik)'), action: () => toggleSelect(t.id) },
    { label: t.incognito ? tr('🕶 Otwieraj normalnie') : tr('🕶 Zawsze otwieraj w incognito'), action: () => { const it = findItem(data, t.id).item; if (it.incognito) delete it.incognito; else it.incognito = true; save(); render(); } },
    { label: tr('Kopiuj adres'), action: () => navigator.clipboard.writeText(t.url).then(() => toast(tr('Skopiowano adres'))) }
  ];
  items.push('-', ...tileSvcMenuItems(t), '-');
  if (/^https?:/.test(t.url)) {
    items.push({ label: t.watch ? tr('👁 Przestań obserwować zmiany') : tr('👁 Obserwuj zmiany na stronie'), action: () => toggleWatch(t) });
    if (changes[t.id]) items.push({ label: tr('Oznacz nowości jako przeczytane'), action: () => clearChanges(t.id) });
  }
  if (!t.image) {
    items.push({ label: tr('➕ Większa ikona'), action: () => bumpIconSize(t, +6) });
    items.push({ label: tr('➖ Mniejsza ikona'), action: () => bumpIconSize(t, -6) });
  }
  if (!t.icon && /^https?:/.test(t.url))
    items.push({ label: tr('Odśwież ikonę'), action: async () => {
      await chrome.storage.local.remove('icon_' + hostOf(t.url));
      wantIcon(t.url, true);
      toast(tr('Szukam lepszej ikony…'));
    } });
  if (/^https?:/.test(t.url)) {
    const hasShot = thumbs.has(t.id);
    const showing = hasShot && (t.preview === true || (t.preview !== false && S().thumbnails));
    items.push('-', { text: tr('Podgląd strony') });
    items.push({ label: hasShot ? tr('📸 Odśwież podgląd') : tr('📸 Zrób podgląd strony'), action: () => captureOne(t) });
    if (hasShot && !showing) items.push({ label: tr('🖼️ Pokaż podgląd zamiast logo'), action: () => setPreview(t, true) });
    if (showing) items.push({ label: tr('🔷 Pokaż logo zamiast podglądu'), action: () => setPreview(t, false) });
    if (hasShot) items.push({ label: tr('Usuń podgląd'), action: () => { setPreview(t, null); chrome.storage.local.remove('thumb_' + t.id); } });
  }
  if (folder) items.push({ label: tr('Wyjmij z folderu'), action: () => moveOutOfFolder(t.id) });
  if (others.length) {
    items.push('-', { text: tr('Przenieś do grupy') });
    others.forEach(o => items.push({ label: '→ ' + o.name, action: () => moveItemToGroup(t.id, o.id) }));
  }
  items.push('-', { label: tr('Usuń'), danger: true, action: () => deleteItem(t.id) });
  showMenu(x, y, items);
}

function folderMenu(f, x, y) {
  const others = data.groups.filter(g => g.id !== data.activeGroup && groupVisible(g));
  const items = [
    { label: tr('Otwórz folder'), action: () => openFolder(f.id) },
    { label: tr(`Otwórz wszystkie ({0})`, f.tiles.length), action: () => openAll(f.tiles), disabled: !f.tiles.length },
    { label: tr('Zmień nazwę'), action: () => openNameModal({ title: tr('Nazwa folderu'), value: f.title, onSave: v => { f.title = v; save(); render(); } }) },
    { label: tr('Rozwiąż folder'), action: () => dissolveFolder(f.id) }
  ];
  if (others.length) {
    items.push('-', { text: tr('Przenieś do grupy') });
    others.forEach(o => items.push({ label: '→ ' + o.name, action: () => moveItemToGroup(f.id, o.id) }));
  }
  items.push('-', { label: tr('Usuń folder'), danger: true, action: () => {
    if (f.tiles.length && !confirm(tr(`Usunąć folder „{0}” razem z {1} kafelkami?`, f.title, f.tiles.length))) return;
    deleteItem(f.id);
  } });
  showMenu(x, y, items);
}

function groupMenu(g, x, y) {
  const visible = groupVisible(g);
  const flat = g.tiles.flatMap(it => isFolder(it) ? it.tiles : [it]);
  if (RO()) {
    return showMenu(x, y, [
      { label: tr(`Otwórz wszystkie ({0})`, flat.length), action: () => openAll(flat), disabled: !visible || !flat.length },
      '-',
      { label: tr('🔓 Odblokuj edycję'), action: () => setReadOnly(false) }
    ]);
  }
  const items = [
    { label: tr(`Otwórz wszystkie ({0})`, flat.length), action: () => openAll(flat), disabled: !visible || !flat.length },
    { label: tr('Zmień nazwę'), action: () => renameGroup(g) },
    { label: tr('🎨 Kolor zakładki…'), action: () => openGroupColor(g) },
    { label: tr('🖼️ Tło tej grupy…'), action: () => openGroupBg(g) },
    { label: tr('Przesuń w lewo'), action: () => moveGroup(g, -1), disabled: data.groups[0] === g },
    { label: tr('Przesuń w prawo'), action: () => moveGroup(g, 1), disabled: data.groups.at(-1) === g },
    '-'
  ];
  if (g.locked && S().pinHash) {
    items.push({ label: tr('🔓 Usuń blokadę PIN'), action: () => {
      if (!isUnlocked()) { switchGroup(g.id); toast(tr('Najpierw odblokuj grupę PIN-em')); return; }
      g.locked = false; save(); render();
    } });
  } else {
    items.push({ label: tr('🔒 Zablokuj PIN-em'), action: () => {
      if (!S().pinHash) {
        openPinModal('set', () => { g.locked = true; save(); setUnlocked(false); });
      } else { g.locked = true; save(); setUnlocked(false); }
    } });
  }
  items.push('-', { label: tr('Usuń grupę'), danger: true, action: () => deleteGroup(g), disabled: data.groups.length < 2 || !visible });
  showMenu(x, y, items);
}

function showMenu(x, y, items) {
  const m = $('#menu');
  m.innerHTML = '';
  for (const it of items) {
    if (it === '-') { if (m.lastChild && m.lastChild.tagName !== 'HR') m.append(document.createElement('hr')); continue; }
    if (it.text) {
      const d = document.createElement('div');
      d.className = 'label';
      d.textContent = it.text;
      m.append(d);
      continue;
    }
    if (it.disabled) continue;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = it.label;
    if (it.danger) b.className = 'danger';
    b.onclick = () => { hideMenu(); it.action(); };
    m.append(b);
  }
  if (m.lastChild?.tagName === 'HR') m.lastChild.remove();
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
  m.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
function hideMenu() { $('#menu').hidden = true; }

/* ================= operacje ================= */

function bumpIconSize(t, delta) {
  const it = findItem(data, t.id).item;
  if (!it) return;
  const base = it.iconSize || S().iconSize || 42;
  it.iconSize = Math.max(15, Math.min(60, base + delta));
  save();
  render();
  toast(tr(`Wielkość ikony: {0}%`, it.iconSize));
}

async function clearChanges(id) {
  delete changes[id];
  await chrome.storage.local.set({ changes });
}

function toggleWatch(t) {
  const it = findItem(data, t.id).item;
  if (!it) return;
  if (it.watch) { delete it.watch; clearChanges(it.id); chrome.storage.local.remove('watch_' + it.id); }
  else it.watch = true;
  save();
  render();
  if (it.watch) {
    toast(tr('👁 Obserwuję – pierwsze sprawdzenie zapamięta stan strony'));
    chrome.runtime.sendMessage({ type: 'monitorNow' }).catch(() => {});
  }
}

function setPreview(t, val) {
  const it = findItem(data, t.id).item;
  if (!it) return;
  if (val === null) delete it.preview; else it.preview = val;
  save();
  render();
}

function captureOne(t) {
  const it = findItem(data, t.id).item;
  if (it && it.preview !== true) { it.preview = true; save(); }
  chrome.runtime.sendMessage({ type: 'captureAll', ids: [t.id] }).catch(() => {});
  toast(tr('📸 Robię podgląd – na chwilę otworzy się okno'));
}

/* ---------- incognito ---------- */
function openIncognito(urls) {
  chrome.windows.create({ url: urls, incognito: true }).catch(e => toast(tr('Nie udało się otworzyć okna incognito: ') + (e.message || e)));
}

/* ---------- tryb tylko do odczytu ---------- */
function setReadOnly(on) {
  if (on) clearSelection();
  setSetting('readOnly', on);
  render();
  updateReadOnlyUI();
  toast(on ? tr('🔒 Układ zablokowany – kafelki można tylko otwierać') : tr('🔓 Edycja odblokowana'));
}
function updateReadOnlyUI() {
  document.body.classList.toggle('read-only', RO());
  $('#btn-readonly').hidden = !RO();
  const sw = $('#s-readOnly');
  if (sw) sw.checked = RO();
}

/* ---------- zaznaczanie wielu kafelków ---------- */
let lastSelected = null;
function toggleSelect(id, range = false) {
  const ids = [...document.querySelectorAll('#grid .tile[data-id]')].map(x => x.dataset.id);
  if (range && lastSelected && ids.includes(lastSelected) && ids.includes(id)) {
    const [a, b] = [ids.indexOf(lastSelected), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(a, b + 1).forEach(x => selected.add(x));
  } else if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  lastSelected = id;
  document.querySelectorAll('.tile[data-id]').forEach(el => el.classList.toggle('selected', selected.has(el.dataset.id)));
  updateSelBar();
}
function clearSelection() {
  selected.clear();
  lastSelected = null;
  document.querySelectorAll('.tile.selected').forEach(el => el.classList.remove('selected'));
  updateSelBar();
}
function selectedItems() {
  // w kolejności, w jakiej są na ekranie
  const order = [...document.querySelectorAll('.tile[data-id]')].map(x => x.dataset.id).filter(id => selected.has(id));
  return order.map(id => findItem(data, id)).filter(x => x.item);
}
function updateSelBar() {
  const bar = $('#selbar');
  bar.hidden = !selected.size;
  document.body.classList.toggle('selecting', selected.size > 0);
  $('#sel-count').textContent = tr(`Zaznaczono: {0}`, selected.size);
}
function selTiles() {
  return selectedItems().flatMap(x => isFolder(x.item) ? x.item.tiles : [x.item]);
}
async function selDelete() {
  const items = selectedItems();
  if (!items.length) return;
  if (!confirm(tr(`Przenieść do kosza {0} zaznaczonych elementów?`, items.length))) return;
  for (const x of items) {
    x.list.splice(x.list.indexOf(x.item), 1);
    await addToTrash({ kind: isFolder(x.item) ? 'folder' : 'tile', item: x.item, groupId: x.group.id, groupName: x.group.name, folderId: x.folder?.id });
  }
  cleanupFolders();
  clearSelection();
  await save();
  render();
  toast(tr(`Przeniesiono do kosza: {0} (Ustawienia → Kosz)`, items.length));
}
function selMove(groupId) {
  const target = data.groups.find(g => g.id === groupId);
  const items = selectedItems();
  for (const x of items) {
    if (x.list === target.tiles) continue;
    x.list.splice(x.list.indexOf(x.item), 1);
    target.tiles.push(x.item);
  }
  cleanupFolders();
  clearSelection();
  save();
  render();
  toast(tr(`Przeniesiono {0} do „{1}”`, items.length, target.name));
}
function selFolder() {
  const items = selectedItems().filter(x => !isFolder(x.item));
  if (items.length < 2) return toast(tr('Zaznacz co najmniej 2 kafelki (bez folderów)'));
  const g = currentGroup();
  const first = items.find(x => x.list === g.tiles);
  const pos = first ? g.tiles.indexOf(first.item) : g.tiles.length;
  const tiles = items.map(x => { x.list.splice(x.list.indexOf(x.item), 1); return x.item; });
  const f = makeFolder(tr('Nowy folder'), tiles);
  g.tiles.splice(Math.min(pos, g.tiles.length), 0, f);
  cleanupFolders();
  clearSelection();
  save();
  render();
  openFolder(f.id, true);
}
function selCapture() {
  const tiles = selTiles().filter(t => /^https?:/.test(t.url));
  tiles.forEach(t => { const it = findItem(data, t.id).item; if (it) it.preview = true; });
  save();
  chrome.runtime.sendMessage({ type: 'captureAll', ids: tiles.map(t => t.id) }).catch(() => {});
  clearSelection();
  toast(tr(`📸 Robię podglądy: {0}`, tiles.length));
}

function openAll(tiles) {
  const ok = tiles.filter(t => isAddableUrl(t.url));
  const urls = ok.filter(t => !t.incognito).map(t => t.url);
  const priv = ok.filter(t => t.incognito).map(t => t.url);
  if (!ok.length) return;
  if (ok.length > 10 && !confirm(tr(`Otworzyć {0} kart?`, ok.length))) return;
  urls.forEach(url => chrome.tabs.create({ url, active: false }));
  if (priv.length) openIncognito(priv);
  toast(tr(`Otwarto {0} kart`, urls.length));
}

function moveItemToGroup(id, groupId) {
  const { item, list } = findItem(data, id);
  const target = data.groups.find(g => g.id === groupId);
  if (!item || !target || list === target.tiles) return;
  list.splice(list.indexOf(item), 1);
  target.tiles.push(item);
  cleanupFolders();
  save();
  render();
  toast(tr(`Przeniesiono do „{0}”`, target.name));
}

function moveOutOfFolder(id) {
  const { item, list, folder, group } = findItem(data, id);
  if (!item || !folder) return;
  list.splice(list.indexOf(item), 1);
  group.tiles.splice(group.tiles.indexOf(folder) + 1, 0, item);
  cleanupFolders();
  save();
  render();
}

function dissolveFolder(id) {
  const { item: f, list } = findItem(data, id);
  if (!isFolder(f)) return;
  list.splice(list.indexOf(f), 1, ...f.tiles);
  if (openFolderId === id) closeModals();
  save();
  render();
}

// puste foldery znikają
function cleanupFolders() {
  for (const g of data.groups) g.tiles = g.tiles.filter(it => !isFolder(it) || it.tiles.length > 0);
  if (openFolderId && !findItem(data, openFolderId).item) { openFolderId = null; closeModals(); }
}

/* ---------- kosz (30 dni) ---------- */
const TRASH_DAYS = 30;
async function getTrash() {
  const t = (await chrome.storage.local.get('trash')).trash || [];
  const fresh = t.filter(e => Date.now() - e.deletedAt < TRASH_DAYS * 864e5);
  if (fresh.length !== t.length) await chrome.storage.local.set({ trash: fresh });
  return fresh;
}
async function addToTrash(entry) {
  const t = await getTrash();
  t.unshift({ id: uid(), deletedAt: Date.now(), ...structuredClone(entry) });
  await chrome.storage.local.set({ trash: t.slice(0, 300) });
  return t[0].id;
}
async function removeFromTrash(trashId) {
  const t = await getTrash();
  await chrome.storage.local.set({ trash: t.filter(e => e.id !== trashId) });
}
function restoreEntry(e) {
  if (e.kind === 'group') {
    const g = e.group;
    if (data.groups.some(x => x.id === g.id)) g.id = uid();
    data.groups.push(g);
    return tr(`grupa „{0}”`, g.name);
  }
  const g = data.groups.find(x => x.id === e.groupId) || currentGroup();
  let target = g.tiles;
  if (e.folderId) {
    const f = g.tiles.find(x => x.id === e.folderId);
    if (isFolder(f)) target = f.tiles;
  }
  if (findItem(data, e.item.id).item) e.item.id = uid();
  target.splice(Math.min(e.idx ?? target.length, target.length), 0, e.item);
  return tr(`„{0}” → {1}`, e.item.title, g.name);
}

let lastDeleted = null;
async function deleteItem(id) {
  const { item, list, group, folder } = findItem(data, id);
  if (!item) return;
  const idx = list.indexOf(item);
  list.splice(idx, 1);
  const trashId = await addToTrash({ kind: isFolder(item) ? 'folder' : 'tile', item, groupId: group.id, groupName: group.name, folderId: folder?.id, idx });
  lastDeleted = { item, groupId: group.id, folderId: folder?.id, idx, trashId };
  if (openFolderId === id) closeModals();
  save();
  render();
  toast(tr(`„{0}” przeniesiono do kosza`, item.title), tr('Cofnij'), () => {
    if (!lastDeleted) return;
    const g = data.groups.find(x => x.id === lastDeleted.groupId) || data.groups[0];
    let target = g.tiles;
    if (lastDeleted.folderId) {
      const f = g.tiles.find(x => x.id === lastDeleted.folderId);
      if (f) target = f.tiles;
    }
    target.splice(Math.min(lastDeleted.idx, target.length), 0, lastDeleted.item);
    removeFromTrash(lastDeleted.trashId);
    lastDeleted = null;
    save();
    render();
  });
}

function moveGroup(g, dir) {
  const i = data.groups.indexOf(g);
  const j = i + dir;
  if (j < 0 || j >= data.groups.length) return;
  [data.groups[i], data.groups[j]] = [data.groups[j], data.groups[i]];
  save();
  renderGroups();
}

async function deleteGroup(g) {
  if (data.groups.length < 2) return;
  const n = g.tiles.length;
  if (!confirm(tr(`Przenieść grupę „{0}”{1} do kosza?\n\nMożesz ją przywrócić przez 30 dni (Ustawienia → Kosz).`, g.name, n ? tr(' razem z zawartością ({0})', n) : ''))) return;
  await addToTrash({ kind: 'group', group: g });
  data.groups = data.groups.filter(x => x !== g);
  if (data.activeGroup === g.id) data.activeGroup = data.groups[0].id;
  save();
  render();
}

/* ---------- kolor zakładki grupy ---------- */
const GROUP_COLORS = ['#e5484d', '#f76b15', '#f5a524', '#6aa75c', '#30a46c', '#12a594', '#0090ff', '#3e63dd', '#8e4ec6', '#d6409f', '#8d8d8d', '#3b3b3b'];
let colorTarget = null;
function openGroupColor(g) {
  colorTarget = g;
  $('#gc-title').textContent = tr(`Kolor zakładki „{0}”`, g.name);
  const box = $('#gc-swatches');
  box.innerHTML = '';
  GROUP_COLORS.forEach(c => {
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'swatch round' + (g.color === c ? ' active' : '');
    d.style.background = c;
    d.onclick = () => setGroupColor(c);
    box.append(d);
  });
  $('#gc-custom').value = g.color || '#6aa75c';
  openModal('#gcolor-modal');
}
function setGroupColor(c) {
  if (!colorTarget) return;
  if (c) colorTarget.color = c; else delete colorTarget.color;
  save();
  renderGroups();
  closeModals();
}

/* ---------- tło grupy ---------- */
let bgTarget = null;
function openGroupBg(g) {
  bgTarget = g;
  $('#gb-title').textContent = tr(`Tło grupy „{0}”`, g.name);
  const box = $('#gb-gradients');
  box.innerHTML = '';
  GRADIENTS.forEach((gr, i) => {
    const d = document.createElement('button');
    d.type = 'button';
    d.className = 'swatch' + (g.bg?.type === 'gradient' && g.bg.i === i ? ' active' : '');
    d.style.background = gr;
    d.onclick = () => setGroupBg({ type: 'gradient', i });
    box.append(d);
  });
  $('#gb-color').value = g.bg?.type === 'color' ? g.bg.v : '#1e2433';
  document.querySelectorAll('#gbg-modal .bg-choices [data-bg]').forEach(b => b.classList.toggle('active', (g.bg?.type || 'inherit') === b.dataset.bg));
  openModal('#gbg-modal');
}
async function setGroupBg(bg) {
  const g = bgTarget;
  if (!g) return;
  if (!bg) delete g.bg; else g.bg = bg;
  if (bg?.type !== 'image') { await chrome.storage.local.remove('gbg_' + g.id); groupBgImages.delete(g.id); }
  await save();
  if (g.id === data.activeGroup) applyBackground();
  closeModals();
  toast(bg ? tr('Ustawiono tło grupy') : tr('Grupa używa tła z ustawień'));
}

/* ---------- gotowe motywy ---------- */
const THEMES = [
  { id: 'wood', name: tr('Deski'), prev: '#2a2a2a', set: { layout: 'classic', bgType: 'wood', frame: 'normal', tileBgAlpha: 0, theme: 'dark', showClock: false, columns: 9, tileSize: 'm', bgDim: 0 } },
  { id: 'night', name: tr('Noc'), prev: GRADIENTS[1], set: { layout: 'modern', bgType: 'gradient', bgGradient: 1, tileStyle: 'glass', frame: 'soft', theme: 'dark', showClock: true, columns: 6 } },
  { id: 'glass', name: tr('Szkło'), prev: GRADIENTS[3], set: { layout: 'modern', bgType: 'gradient', bgGradient: 3, tileStyle: 'glass', frame: 'soft', theme: 'dark', showClock: true, columns: 6 } },
  { id: 'light', name: tr('Minimal jasny'), prev: '#eef0f4', set: { layout: 'modern', bgType: 'color', bgColor: '#eef0f4', tileStyle: 'clear', iconStyle: 'clear', frame: 'none', theme: 'light', showClock: true, columns: 7 } },
  { id: 'bing', name: tr('Tapeta dnia'), prev: 'linear-gradient(135deg,#3a7bd5,#00d2ff)', set: { layout: 'modern', bgType: 'bing', bgDim: 25, tileStyle: 'glass', frame: 'normal', theme: 'dark', showClock: true, columns: 6 } },
  { id: 'color', name: tr('Kolorowy'), prev: GRADIENTS[0], set: { layout: 'modern', bgType: 'gradient', bgGradient: 0, tileStyle: 'color', frame: 'none', theme: 'dark', showClock: true, columns: 6 } },
  { id: 'homelab', name: tr('Homelab'), prev: GRADIENTS[8], set: { bgType: 'gradient', bgGradient: 8, tileStyle: 'glass', frame: 'soft', iconStyle: 'clear', theme: 'dark', bgDim: 0, fx: 'off', accent: '#2ec4c4' } },
  { id: 'homelab-smoke', name: tr('Homelab – dym'), prev: GRADIENTS[10], set: { bgType: 'gradient', bgGradient: 10, tileStyle: 'glass', frame: 'soft', iconStyle: 'clear', theme: 'dark', bgDim: 0, fx: 'off', accent: '#4f8cff' } }
];
function renderThemes(box = $('#theme-presets'), inWizard = false) {
  box.innerHTML = '';
  THEMES.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'theme-card';
    b.innerHTML = '<span class="theme-prev"><i></i><i></i><i></i></span><span class="theme-name"></span>';
    b.querySelector('.theme-prev').style.background = t.id === 'wood' ? `#2a2a2a url("${woodTexture()}") center / cover` : t.prev;
    if (t.id === 'light') b.querySelector('.theme-prev').classList.add('lt');
    b.querySelector('.theme-name').textContent = t.name;
    b.onclick = () => {
      const st = S(), set = { ...t.set };
      if (st.layout === 'dashboard') { delete set.layout; delete set.columns; delete set.showClock; delete set.tileSize; }
      else if (set.layout && set.layout !== (st.layout || 'modern')) {
        st.layoutPrefs ||= {};
        st.layoutPrefs[st.layout || 'modern'] = Object.fromEntries(LAYOUT_KEYS.map(k => [k, st[k] ?? null]));
      }
      Object.assign(st, set);
      applySettings();
      save();
      render();
      if (inWizard) { box.querySelectorAll('.theme-card').forEach(x => x.classList.toggle('picked', x === b)); wizSync(); return; }
      openSettings('look');
      toast(tr(`Motyw „{0}”`, t.name));
    };
    box.append(b);
  });
}

function newGroup() {
  openNameModal({ title: tr('Nowa grupa'), value: '', onSave: name => {
    const g = { id: uid(), name, locked: false, tiles: [] };
    data.groups.push(g);
    data.activeGroup = g.id;
    save();
    renderGroups();
    renderGrid(true);
  } });
}
function renameGroup(g) {
  openNameModal({ title: tr('Zmień nazwę grupy'), value: g.name, onSave: name => { g.name = name; save(); renderGroups(); } });
}

/* ================= przeciąganie ================= */

function bindDrag(el, id) {
  el.addEventListener('dragstart', e => {
    dragId = id;
    dragHandled = false;
    mergeTargetId = null;
    e.dataTransfer.effectAllowed = 'move';
    const it = findItem(data, id).item;
    if (it && !isFolder(it)) {
      e.dataTransfer.setData('text/uri-list', it.url);
      e.dataTransfer.setData('text/plain', it.url);
    } else e.dataTransfer.setData('text/plain', '');
    requestAnimationFrame(() => el.classList.add('dragging'));
  });
  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    document.querySelectorAll('.drop-target, .merge-target').forEach(x => x.classList.remove('drop-target', 'merge-target'));
    $('#folder-modal').classList.remove('drag-out');
    if (dragId && !dragHandled) commitOrder(el.parentElement);
    dragId = null;
    mergeTargetId = null;
    if (pendingRender) { pendingRender = false; render(); }
  });
}

function setMergeTarget(el) {
  const id = el?.dataset.id || null;
  if (id === mergeTargetId) return;
  document.querySelectorAll('.merge-target').forEach(x => x.classList.remove('merge-target'));
  mergeTargetId = id;
  if (el) el.classList.add('merge-target');
}

function bindContainerDnD(container, allowMerge, allowExternal) {
  container.addEventListener('dragover', e => {
    if (dragId) {
      const dragging = container.querySelector(`.tile[data-id="${CSS.escape(dragId)}"]`);
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const over = e.target.closest('.tile[data-id]');
      if (!over || over === dragging) { setMergeTarget(null); return; }
      const r = over.getBoundingClientRect();
      const rx = (e.clientX - r.left) / r.width;
      const ry = (e.clientY - r.top) / r.height;
      const draggingIsFolder = !!dragging.dataset.folder;
      if (allowMerge && !draggingIsFolder && rx > .25 && rx < .75 && ry > .15 && ry < .75) {
        setMergeTarget(over);
        return;
      }
      setMergeTarget(null);
      container.insertBefore(dragging, rx > .5 ? over.nextSibling : over);
    } else if (allowExternal && !RO() && !groupDragId && hasLink(e.dataTransfer)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      container.classList.add('external-drop');
    }
  });

  container.addEventListener('dragleave', e => {
    if (!container.contains(e.relatedTarget)) container.classList.remove('external-drop');
  });

  container.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    container.classList.remove('external-drop');
    if (dragId) {
      if (mergeTargetId) { dragHandled = true; mergeInto(dragId, mergeTargetId); }
      return; // zmiana kolejności – w dragend
    }
    if (!allowExternal || RO() || groupDragId || viewRecent) return;
    // wstaw przed kafelkiem, na który upuszczono (prawa połowa = za nim)
    const over = e.target.closest('.tile[data-id]');
    let before = null;
    if (over) {
      const r = over.getBoundingClientRect();
      before = e.clientX > r.left + r.width / 2 ? (over.nextElementSibling?.dataset.id || null) : over.dataset.id;
    }
    dropLinks(e.dataTransfer, data.activeGroup, before, !over);
  });
}

function hasLink(dt) {
  return [...dt.types].some(t => t === 'text/uri-list' || t === 'text/plain' || t === 'text/html' || t === 'Files');
}

// odczyt linków z upuszczenia: adresy, odnośniki z tytułem (text/html), skróty internetowe .url z pulpitu
async function linksFromDrop(snap) {
  const titles = new Map();
  const lines = [];
  if (snap.html) {
    const doc = new DOMParser().parseFromString(snap.html, 'text/html');
    doc.querySelectorAll('a[href]').forEach(a => {
      const u = normalizeUrl(a.getAttribute('href'));
      const t = a.textContent.replace(/\s+/g, ' ').trim();
      if (u && t && !titles.has(u)) titles.set(u, t);
    });
  }
  lines.push(...(snap.uri || '').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')));
  if (!lines.length && snap.plain) {
    lines.push(...snap.plain.split(/\s+/).filter(x => /^(https?:\/\/|www\.)\S+$/i.test(x) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(x)));
  }
  if (!lines.length) lines.push(...titles.keys());
  for (const f of snap.files) {
    if (!/\.url$/i.test(f.name)) continue;
    const m = (await f.text()).match(/^URL=(.+)$/mi);
    if (!m) continue;
    const u = normalizeUrl(m[1].trim());
    lines.push(u);
    if (u && !titles.has(u)) titles.set(u, f.name.replace(/\.url$/i, ''));
  }
  const out = [];
  for (const l of lines) {
    const u = normalizeUrl(l);
    if (u && isAddableUrl(u) && !out.some(x => x.url === u)) out.push({ url: u, title: titles.get(u) || '' });
  }
  return out;
}

function dropLinks(dt, gid, beforeId = null, atEnd = true) {
  // dane z przeciągania trzeba odczytać od razu – po pierwszym await są już niedostępne
  const snap = {
    uri: dt.getData('text/uri-list'),
    html: dt.getData('text/html'),
    plain: dt.getData('text/plain'),
    files: [...(dt.files || [])]
  };
  linksFromDrop(snap).then(links => {
    if (!links.length) {
      toast(snap.files.length ? tr('Upuść link albo skrót internetowy (plik .url)') : tr('To nie wygląda na adres strony'));
      return;
    }
    const g = data.groups.find(x => x.id === gid);
    if (!g || !groupVisible(g)) return;
    const added = links.map(l => addTile(data, gid, l));
    if (beforeId && !atEnd) {
      const rest = g.tiles.filter(t => !added.includes(t));
      const i = rest.findIndex(t => t.id === beforeId);
      if (i >= 0) { rest.splice(i, 0, ...added); g.tiles.splice(0, g.tiles.length, ...rest); }
    }
    save();
    if (gid === data.activeGroup) renderGrid(false);
    const where = gid === data.activeGroup ? '' : tr(` do „{0}”`, g.name);
    toast(added.length === 1 ? tr(`Dodano „{0}”{1}`, added[0].title, where) : tr(`Dodano {0} {1}{2}`, added.length, plural(added.length, 'kafelek', 'kafelki', 'kafelków'), where));
  });
}

// upuszczenie linku w dowolnym miejscu strony (poza siatką) – na koniec bieżącej grupy
function bindPageDrop() {
  const skip = e => dragId || groupDragId || RO() || viewRecent || !hasLink(e.dataTransfer) ||
    e.target.closest?.('.modal, .menu, #grid, #folder-grid, #groups, input, textarea, .news-panel, .pad-panel');
  document.addEventListener('dragover', e => {
    if (skip(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    $('#grid').classList.add('external-drop');
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('#grid').classList.remove('external-drop'); });
  document.addEventListener('drop', e => {
    $('#grid').classList.remove('external-drop');
    if (skip(e)) return;
    e.preventDefault();
    dropLinks(e.dataTransfer, data.activeGroup);
  });
}

function commitOrder(container) {
  if (!container) return;
  let list;
  if (container.id === 'folder-grid') list = findItem(data, openFolderId).item?.tiles;
  else if (container.id === 'grid') list = currentGroup().tiles;
  if (!list) return;
  const ids = [...container.querySelectorAll(':scope > .tile[data-id]')].map(el => el.dataset.id);
  const byId = new Map(list.map(t => [t.id, t]));
  const next = ids.map(id => byId.get(id)).filter(Boolean);
  if (next.length !== list.length) return;
  if (next.every((t, i) => t === list[i])) return;
  list.splice(0, list.length, ...next);
  save();
  if (container.id === 'folder-grid') renderGrid(false); // odśwież miniaturkę folderu
}

function mergeInto(srcId, targetId) {
  const src = findItem(data, srcId);
  const tgt = findItem(data, targetId);
  if (!src.item || !tgt.item || isFolder(src.item) || src.item === tgt.item) return;
  src.list.splice(src.list.indexOf(src.item), 1);
  if (isFolder(tgt.item)) {
    tgt.item.tiles.push(src.item);
    toast(tr(`Dodano do folderu „{0}”`, tgt.item.title));
    save();
    render();
  } else {
    const f = makeFolder('Folder', [tgt.item, src.item]);
    tgt.list.splice(tgt.list.indexOf(tgt.item), 1, f);
    save();
    render();
    openFolder(f.id, true);
  }
}

/* ================= folder ================= */

function openFolder(id, editTitle = false) {
  openFolderId = id;
  renderFolder();
  openModal('#folder-modal');
  if (editTitle) { const t = $('#folder-title'); t.focus(); t.select(); }
}

function renderFolder() {
  const f = findItem(data, openFolderId).item;
  if (!isFolder(f)) { openFolderId = null; closeModals(); return; }
  const titleInp = $('#folder-title');
  if (document.activeElement !== titleInp) titleInp.value = f.title;
  const grid = $('#folder-grid');
  grid.innerHTML = '';
  f.tiles.forEach(t => grid.append(tileEl(t, f)));
  if (!RO()) grid.append(addTileEl(() => openTileModal(null, f)));
  $('#folder-open-all').disabled = !f.tiles.length;
}

/* ================= okno kafelka ================= */

let editingId = null;
let editFolderId = null;
let editImage = null;
let editImageSrc = null;
let editIcon = null;
let editIconSize = 0;

function openTileModal(t, folder) {
  if ($('#f-svc-box')) { $('#f-svc-box').hidden = true; $('#f-svc-q').value = ''; }
  editingId = t ? t.id : null;
  editFolderId = folder ? folder.id : null;
  editImage = t?.image || null;
  editImageSrc = t?.imageSrc || null;
  editIcon = t?.icon || null;
  editIconSize = t?.iconSize || 0;
  updateIconSizeUI();
  $('#tile-modal-title').textContent = t ? tr('Edycja kafelka') : (folder ? tr(`Nowy kafelek w „{0}”`, folder.title) : tr('Nowy kafelek'));
  $('#f-url').value = t?.url || '';
  $('#f-title').value = t?.title || '';
  $('#f-note').value = t?.note || '';
  $('#f-watch').checked = !!t?.watch;
  $('#f-incognito').checked = !!t?.incognito;
  $('#f-emoji').value = t?.emoji || '';
  $('#f-color-auto').checked = !t?.color;
  $('#f-color').disabled = !t?.color;
  $('#f-color').value = t?.color || '#3b6fd8';
  $('#f-error').textContent = '';
  setMode(t?.image ? 'custom' : t?.preview === true ? 'shot' : t?.preview === false ? 'logo' : 'auto');
  $('#f-preview-now').hidden = !t;
  $('#f-img-url').value = t?.imageSrc || '';
  $('#f-img-fit').value = t?.imageFit || 'contain';
  $('#f-gallery-col').hidden = true;
  $('#f-gallery').innerHTML = '';
  galleryFor = null;
  $('#tile-form').querySelector('details.more-opts').open = false;

  const sel = $('#f-group');
  sel.innerHTML = '';
  const owner = t ? findItem(data, t.id).group : currentGroup();
  for (const g of data.groups) if (groupVisible(g)) sel.add(new Option(g.name, g.id, false, g === owner));
  $('#f-group-row').hidden = data.groups.length < 2 || !!folder;

  updateImagePreview();
  // okno kafelka otwiera się nad oknem folderu
  hideMenu();
  $('#tile-modal').hidden = false;
  $('#f-url').focus();
}

function updateIconPreview() {
  const p = $('#f-icon-preview');
  p.innerHTML = '';
  const url = normalizeUrl($('#f-url').value);
  if (editIcon) { const i = document.createElement('img'); i.src = editIcon; p.append(i); }
  else if (url) p.append(favImg(url));
  $('#f-icon-clear').hidden = !editIcon;
}

function updateImagePreview() {
  updateIconPreview();
  $('#f-image-clear').hidden = !editImage;
  updateTilePreview();
}

// żywy podgląd kafelka na górze okna edycji
function updateTilePreview() {
  const box = $('#f-tile-preview');
  if (!box) return;
  box.innerHTML = '';
  box.style.background = '';
  const url = normalizeUrl($('#f-url').value) || '';
  const mode = getMode();
  const classic = S().layout === 'classic';
  const color = !$('#f-color-auto').checked ? $('#f-color').value
    : classic ? '#2a2a2a' : (url ? autoColor(url) : '#4a5068');
  $('#f-tile-preview').classList.toggle('classic', classic);
  const emoji = $('#f-emoji').value.trim();
  const shot = editingId && thumbs.get(editingId);
  const note = txt => { const n = document.createElement('span'); n.className = 'tp-note'; n.textContent = txt; box.append(n); };
  if (mode === 'custom') {
    if (!editImage) { box.style.background = color; note(tr('wybierz obraz')); }
    else if ($('#f-img-fit').value === 'cover') box.style.background = `center / cover no-repeat url("${editImage}")`;
    else { box.style.background = color; const im = new Image(); im.className = 'tp-img'; im.src = editImage; box.append(im); }
  } else if (mode === 'shot' || (mode === 'auto' && S().thumbnails && shot)) {
    if (shot) box.style.background = `top center / cover no-repeat url("${shot}")`;
    else { box.style.background = color; note(tr('📸 brak zrzutu')); }
  } else if (emoji) {
    box.style.background = color;
    const e = document.createElement('span'); e.className = 'tp-emoji'; e.textContent = emoji; box.append(e);
  } else if (url) {
    box.style.background = color;
    const w = document.createElement('div');
    w.className = 'tp-fav';
    w.append(favImg(url, { icon: editIcon }));
    if (editIconSize) w.style.width = editIconSize * 1.2 + '%';
    box.append(w);
  } else { box.style.background = color; note(tr('wpisz adres')); }
  $('#f-tile-preview-title').textContent = $('#f-title').value.trim() || (url ? titleFromUrl(url) : tr('Nowa strona'));
}

const getMode = () => document.querySelector('input[name="f-mode"]:checked')?.value || 'auto';
function setMode(m) {
  document.querySelectorAll('input[name="f-mode"]').forEach(r => r.checked = r.value === m);
  $('#f-custom-box').hidden = m !== 'custom';
  $('#f-shot-row').hidden = m !== 'shot' || !editingId;
  updateTilePreview();
}

async function loadImageFromUrl(src) {
  $('#f-error').textContent = '';
  $('#f-image-preview').textContent = tr('Wczytuję…');
  let r;
  try { r = { ok: true, data: await fetchImageData(src, 640) }; }
  catch (e) { r = { ok: false, error: String(e?.message || e) }; }
  if (!r?.ok) {
    $('#f-error').textContent = tr('Nie udało się pobrać obrazu (') + (r?.error || tr('błąd')) + ').';
    updateImagePreview();
    return false;
  }
  editImage = r.data;
  editImageSrc = src;
  setMode('custom');
  updateImagePreview();
  return true;
}

let galleryFor = null;
async function openGallery(autoPick = false) {
  const url = normalizeUrl($('#f-url').value);
  if (!url) { $('#f-error').textContent = tr('Najpierw wpisz adres strony.'); return; }
  const col = $('#f-gallery-col');
  const gal = $('#f-gallery');
  col.hidden = false;
  setMode('custom');
  if (galleryFor === url && gal.children.length && !gal.querySelector('.gal-empty')) return;
  galleryFor = url;
  gal.innerHTML = tr('<div class="gal-empty">Szukam logo…</div>');
  let r;
  try { r = { ok: true, list: await findSiteImages(url) }; }
  catch (e) { r = { ok: false, error: String(e?.message || e) }; }
  if (galleryFor !== url) return;
  gal.innerHTML = '';
  const list = r?.ok ? r.list : [];
  if (!r?.ok) { gal.innerHTML = tr(`<div class="gal-empty">⚠ Wyszukiwanie nie zadziałało: {0}.<br>Sprawdź połączenie z internetem i spróbuj ponownie.</div>`, (r?.error || tr('brak odpowiedzi')).replace(/</g, '&lt;')); return; }
  if (!list.length) { gal.innerHTML = tr('<div class="gal-empty">Nie znaleziono obrazów – wklej adres obrazu albo wybierz plik.</div>'); return; }

  const loaded = [];
  for (const it of list) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gal-item';
    b.title = '';
    const img = document.createElement('img');
    const cap = document.createElement('small');
    b.append(img);
    loaded.push(new Promise(res => {
      img.onerror = () => { b.remove(); res(null); };
      img.onload = () => {
        if (img.naturalWidth < 24 && !it.src.startsWith('data:image/svg')) { b.remove(); return res(null); }
        b.title = it.src.startsWith('data:image/svg') ? 'SVG' : `${img.naturalWidth}×${img.naturalHeight} px`;
        res({ it, b, w: img.naturalWidth, h: img.naturalHeight });
      };
    }));
    img.src = it.src;
    b.onclick = () => pickGallery(it, b);
    gal.append(b);
  }

  if (autoPick && !editImage) {
    const res = (await Promise.race([Promise.all(loaded), new Promise(r => setTimeout(() => r(null), 6000))])) || [];
    if (galleryFor !== url || editImage) return;
    // najlepszy kandydat: logo (dane strony / SVG / obrazek) w sensownym rozmiarze, potem obraz podglądu, potem ikona
    const ok = res.filter(Boolean).filter(x => x.it.src.startsWith('data:image/svg') || x.w >= 64);
    // najpierw najwyżej oceniane logo z galerii, potem logo ze strony
    const best = ok.find(x => x.it.prio === 0) || ok.find(x => x.it.prio <= 3) || ok.find(x => x.it.prio === 4) || ok[0];
    if (best) pickGallery(best.it, best.b);
  }
}

async function pickGallery(it, b) {
  const gal = $('#f-gallery');
  gal.querySelectorAll('.sel').forEach(x => x.classList.remove('sel'));
  b.classList.add('sel');
  if (it.src.startsWith('data:')) {
    editImage = it.src;
    editImageSrc = null;
    $('#f-img-url').value = '';
    setMode('custom');
    updateImagePreview();
  } else {
    $('#f-img-url').value = it.src;
    await loadImageFromUrl(it.src);
  }
}

function submitTile(e) {
  e.preventDefault();
  const url = normalizeUrl($('#f-url').value);
  if (!url) { $('#f-error').textContent = tr('Nieprawidłowy adres.'); return; }
  const title = $('#f-title').value.trim() || titleFromUrl(url);
  const color = $('#f-color-auto').checked ? null : $('#f-color').value;
  const emoji = $('#f-emoji').value.trim() || null;
  const groupId = $('#f-group').value || data.activeGroup;

  if (editingId) {
    const { item, list, folder } = findItem(data, editingId);
    if (!item) return closeTileModal();
    const urlChanged = item.url !== url;
    if (urlChanged) { wantIcon(url); chrome.storage.local.remove('thumb_' + item.id); }
    const mode = getMode();
    if (mode === 'custom' && !editImage) { $('#f-error').textContent = tr('Wybierz obraz albo zmień tryb kafelka.'); return; }
    Object.assign(item, { url, title, color, emoji, image: mode === 'custom' ? editImage : null, icon: editIcon });
    applyNoteWatch(item);
    applyImageMeta(item, mode);
    if (editIconSize > 0) item.iconSize = editIconSize; else delete item.iconSize;
    applyPreviewChoice(item);
    if (urlChanged && item.preview === true) captureOne(item);
    const target = data.groups.find(g => g.id === groupId);
    if (!folder && target && list !== target.tiles) {
      list.splice(list.indexOf(item), 1);
      target.tiles.push(item);
    }
  } else {
    const dup = allTiles(data).find(x => urlKey(x.tile.url) === urlKey(url));
    if (dup) setTimeout(() => toast(tr(`Uwaga: ta strona jest już w „{0}”`, placeName(dup))), 400);
    const t = makeTile(url, title);
    const mode = getMode();
    if (mode === 'custom' && !editImage) { $('#f-error').textContent = tr('Wybierz obraz albo zmień tryb kafelka.'); return; }
    Object.assign(t, { color, emoji, image: mode === 'custom' ? editImage : null, icon: editIcon });
    applyNoteWatch(t);
    applyImageMeta(t, mode);
    if (editIconSize > 0) t.iconSize = editIconSize;
    applyPreviewChoice(t);
    if (t.preview === true) setTimeout(() => captureOne(t), 300);
    const f = editFolderId && findItem(data, editFolderId).item;
    if (isFolder(f)) f.tiles.push(t);
    else (data.groups.find(g => g.id === groupId) || currentGroup()).tiles.push(t);
  }
  save();
  render();
  closeTileModal();
}

function applyNoteWatch(item) {
  if ($('#f-incognito').checked) item.incognito = true; else delete item.incognito;
  const note = $('#f-note').value.trim();
  if (note) item.note = note.slice(0, 200); else delete item.note;
  const w = $('#f-watch').checked;
  if (w && !item.watch) { item.watch = true; setTimeout(() => chrome.runtime.sendMessage({ type: 'monitorNow' }).catch(() => {}), 500); }
  if (!w && item.watch) { delete item.watch; clearChanges(item.id); }
}

function applyPreviewChoice(item) {
  const v = getMode();
  if (v === 'shot') item.preview = true;
  else if (v === 'logo') item.preview = false;
  else delete item.preview;
}
function applyImageMeta(item, mode) {
  if (mode === 'custom') {
    item.imageFit = $('#f-img-fit').value;
    if (editImageSrc) item.imageSrc = editImageSrc; else delete item.imageSrc;
  } else { delete item.imageFit; delete item.imageSrc; }
  delete item.imageSrcFail;
}

function currentIconSize() {
  return editIconSize || S().iconSize || 0;
}
function updateIconSizeUI() {
  const v = currentIconSize();
  $('#f-isize').value = v || 42;
  $('#f-isize-val').textContent = editIconSize ? editIconSize + '%' : tr('domyślna') + (S().iconSize ? ` (${S().iconSize}%)` : '');
  $('#f-isize-reset').hidden = !editIconSize;
}
// podgląd na żywo na kafelku pod oknem
function previewTileIconSize() {
  if (!editingId) return;
  document.querySelectorAll(`.tile[data-id="${CSS.escape(editingId)}"] .fav-wrap`).forEach(w => {
    if (editIconSize) applyTileIconSize(w, editIconSize);
    else { w.style.removeProperty('width'); w.style.removeProperty('max-width'); w.classList.remove('sized'); }
  });
  document.querySelectorAll(`.tile[data-id="${CSS.escape(editingId)}"] .emoji-icon`).forEach(e => {
    e.style.fontSize = editIconSize ? `calc(var(--tile-w) * ${editIconSize / 100 * 0.8})` : '';
  });
}

function closeTileModal() {
  // cofnij podgląd na żywo, jeśli anulowano
  if (editingId) setTimeout(() => { renderGrid(false); if (openFolderId) renderFolder(); }, 0);
  $('#tile-modal').hidden = true;
}

/* ================= okno nazwy ================= */

let nameSave = null;
function openNameModal({ title, value, onSave, label = tr('Nazwa') }) {
  nameSave = onSave;
  $('#name-modal-title').textContent = title;
  $('#name-modal-label').textContent = label;
  $('#n-name').value = value || '';
  openModal('#name-modal');
  $('#n-name').select();
}

/* ================= PIN ================= */

let pinMode = 'set';
let pinAfter = null;
function openPinModal(mode, after) {
  pinMode = mode;
  pinAfter = after || null;
  const has = !!S().pinHash;
  $('#pin-title').textContent = mode === 'remove' ? tr('Usuń PIN') : (has ? tr('Zmień PIN') : tr('Ustaw PIN'));
  $('#pin-info').textContent = mode === 'remove'
    ? tr('Wszystkie grupy zostaną odblokowane.')
    : tr('PIN chroni prywatne grupy przed przypadkowym podejrzeniem. To nie jest szyfrowanie.');
  $('#pin-old-row').hidden = !has;
  $('#pin-new-row').hidden = mode === 'remove';
  $('#pin-new2-row').hidden = mode === 'remove';
  ['#pin-old', '#pin-new', '#pin-new2'].forEach(s => $(s).value = '');
  $('#pin-error').textContent = '';
  openModal('#pin-modal');
  (has ? $('#pin-old') : $('#pin-new')).focus();
}

async function submitPin(e) {
  e.preventDefault();
  const err = t => $('#pin-error').textContent = t;
  if (S().pinHash && !(await verifyPin($('#pin-old').value))) return err(tr('Nieprawidłowy obecny PIN.'));
  if (pinMode === 'remove') {
    S().pinHash = null;
    S().pinSalt = null;
    data.groups.forEach(g => g.locked = false);
    await save();
    closeModals();
    render();
    updatePinButtons();
    return toast(tr('PIN usunięty'));
  }
  const p1 = $('#pin-new').value, p2 = $('#pin-new2').value;
  if (!/^\d{4,12}$/.test(p1)) return err(tr('PIN musi mieć od 4 do 12 cyfr.'));
  if (p1 !== p2) return err(tr('PIN-y się różnią.'));
  S().pinSalt = uid() + uid();
  S().pinHash = await hashPin(p1, S().pinSalt);
  await save();
  closeModals();
  updatePinButtons();
  toast(tr('PIN zapisany'));
  if (pinAfter) pinAfter();
  render();
}

function updatePinButtons() {
  $('#s-pin-set').textContent = S().pinHash ? tr('Zmień PIN') : tr('Ustaw PIN');
  $('#s-pin-remove').hidden = !S().pinHash;
}

/* ================= pogoda ================= */

function wmo(code, day = 1) {
  if (code === 0) return [day ? '☀️' : '🌙', tr('Bezchmurnie')];
  if (code === 1) return [day ? '🌤️' : '🌙', tr('Przeważnie pogodnie')];
  if (code === 2) return ['⛅', tr('Częściowe zachmurzenie')];
  if (code === 3) return ['☁️', tr('Pochmurno')];
  if (code === 45 || code === 48) return ['🌫️', tr('Mgła')];
  if (code >= 51 && code <= 55) return ['🌦️', tr('Mżawka')];
  if (code === 56 || code === 57) return ['🌧️', tr('Marznąca mżawka')];
  if (code >= 61 && code <= 65) return ['🌧️', tr('Deszcz')];
  if (code === 66 || code === 67) return ['🧊', tr('Marznący deszcz')];
  if (code >= 71 && code <= 77) return ['🌨️', tr('Śnieg')];
  if (code >= 80 && code <= 82) return ['🌦️', tr('Przelotny deszcz')];
  if (code === 85 || code === 86) return ['🌨️', tr('Przelotny śnieg')];
  if (code === 95) return ['⛈️', tr('Burza')];
  if (code === 96 || code === 99) return ['⛈️', tr('Burza z gradem')];
  return ['🌡️', ''];
}

async function loadWeather(force = false) {
  const box = $('#weather');
  const s = S();
  if (!s.weatherLoc || (!s.weatherOn && !dashHas('weather'))) { box.hidden = true; return; }
  const loc = s.weatherLoc;
  const key = `v2:${loc.lat},${loc.lon}`;
  let cache = (await chrome.storage.local.get('weatherCache')).weatherCache;
  if (force || !cache || cache.key !== key || Date.now() - cache.at > 30 * 60 * 1000) {
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${loc.lat}&longitude=${loc.lon}` +
        `&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m` +
        `&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,is_day&forecast_hours=12` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset&timezone=auto&forecast_days=4`;
      const j = await (await fetch(u)).json();
      if (!j.current) throw new Error(tr('brak danych'));
      cache = { key, at: Date.now(), j };
      await chrome.storage.local.set({ weatherCache: cache });
    } catch (e) {
      if (!cache || cache.key !== key) { box.hidden = true; return; }
    }
  }
  dashRefresh('weather');
  const { current: c, daily: d } = cache.j;
  const [icon, desc] = wmo(c.weather_code, c.is_day);
  $('#w-icon').textContent = icon;
  $('#w-temp').textContent = Math.round(c.temperature_2m) + '°';
  $('#w-city').textContent = loc.name;
  const fc = $('#w-forecast');
  fc.innerHTML = '';
  const now = document.createElement('div');
  now.className = 'now';
  now.textContent = tr(`{0} · odczuwalna {1}° · wiatr {2} km/h`, desc, Math.round(c.apparent_temperature), Math.round(c.wind_speed_10m));
  const days = document.createElement('div');
  days.className = 'days';
  d.time.forEach((t, i) => {
    const el = document.createElement('div');
    el.className = 'day';
    const name = i === 0 ? tr('dziś') : new Date(t + 'T12:00').toLocaleDateString(LOCALE(), { weekday: 'short' });
    el.innerHTML = `<b></b><span></span>${Math.round(d.temperature_2m_max[i])}° / ${Math.round(d.temperature_2m_min[i])}°`;
    el.querySelector('b').textContent = name;
    el.querySelector('span').textContent = wmo(d.weather_code[i])[0];
    el.querySelector('span').title = wmo(d.weather_code[i])[1];
    days.append(el);
  });
  fc.append(now);
  const rain = rainSoon(cache.j);
  const wr = $('#w-rain');
  wr.hidden = !(rain && s.weatherRain !== false);
  if (rain) {
    wr.textContent = '☔';
    wr.title = rain.text;
    const al = document.createElement('div');
    al.className = 'rain-alert';
    al.textContent = '☔ ' + rain.text;
    fc.append(al);
  }
  const h = cache.j.hourly;
  if (h?.time?.length) {
    const hours = document.createElement('div');
    hours.className = 'hours';
    const start = Math.max(0, h.time.findLastIndex(t => t <= c.time));
    h.time.slice(start, start + 8).forEach((t, k) => {
      const i = start + k;
      const el = document.createElement('div');
      el.className = 'hour';
      el.innerHTML = '<b></b><span></span><i></i><small></small>';
      el.querySelector('b').textContent = k === 0 ? tr('teraz') : t.slice(11, 13);
      const [ic, ds] = wmo(h.weather_code[i], h.is_day?.[i]);
      el.querySelector('span').textContent = ic;
      el.querySelector('span').title = ds;
      el.querySelector('i').textContent = Math.round(h.temperature_2m[i]) + '°';
      const p = h.precipitation_probability?.[i];
      el.querySelector('small').textContent = p >= 20 ? p + '%' : '';
      hours.append(el);
    });
    fc.append(hours);
  }
  fc.append(days);
  if (d.sunrise?.[0]) {
    const sun = document.createElement('div');
    sun.className = 'sun';
    sun.textContent = tr(`🌅 wschód {0} · 🌇 zachód {1}`, d.sunrise[0].slice(11, 16), d.sunset[0].slice(11, 16));
    fc.append(sun);
  }
  box.hidden = !s.weatherOn;
  if (!box.dataset.fit) {
    box.dataset.fit = '1';
    box.addEventListener('mouseenter', fitForecast);
    window.addEventListener('resize', fitForecast);
  }
}

// przesuń okienko prognozy tak, żeby nie wychodziło poza ekran
function fitForecast() {
  const fc = $('#w-forecast');
  fc.style.left = '0px';
  fc.style.right = 'auto';
  // pomiar od razu (okienko jest już widoczne po najechaniu myszą)
  const prev = fc.style.display;
  fc.style.visibility = 'hidden';
  fc.style.display = 'block';
  const r = fc.getBoundingClientRect();
  fc.style.display = prev;
  fc.style.visibility = '';
  if (!r.width) return;
  const m = 12;
  let shift = 0;
  if (r.right > innerWidth - m) shift = innerWidth - m - r.right;
  if (r.left + shift < m) shift = m - r.left;
  fc.style.left = shift + 'px';
}

async function findCity() {
  const q = $('#s-city').value.trim();
  const info = $('#s-city-info');
  if (!q) return;
  info.textContent = tr('Szukam…');
  try {
    const j = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=${lang()}&format=json`)).json();
    const r = j.results?.[0];
    if (!r) { info.textContent = tr('Nie znaleziono takiej miejscowości.'); return; }
    S().weatherLoc = { name: r.name, lat: +r.latitude.toFixed(3), lon: +r.longitude.toFixed(3), label: [r.name, r.admin1, r.country].filter(Boolean).join(', ') };
    S().weatherOn = true;
    $('#s-weatherOn').checked = true;
    await save();
    info.textContent = '📍 ' + S().weatherLoc.label;
    loadWeather(true);
  } catch {
    info.textContent = tr('Brak połączenia z serwisem pogody.');
  }
}

/* ================= ustawienia ================= */

let settingsPane = 'tiles';

const IS_OPERA = /\bOPR\//.test(navigator.userAgent);
const IS_EDGE = /\bEdg\//.test(navigator.userAgent);
const BROWSER = IS_FIREFOX ? 'Firefox' : IS_OPERA ? 'Opera' : IS_EDGE ? 'Microsoft Edge' : 'Chrome';

function fillAbout() {
  const m = chrome.runtime.getManifest();
  $('#about-url').value = chrome.runtime.getURL('newtab.html');
  $('#about-browser').textContent = BROWSER;
  $('#s-openOnStartup').checked = S().openOnStartup ?? IS_OPERA;
  $('#opera-note').hidden = !IS_OPERA;
  $('#about-name').textContent = m.name;
  $('#about-version').textContent = tr('Wersja ') + m.version;
  $('#about-author').textContent = AUTHOR;
  $('#about-copy').textContent = tr(`© {0} {1}. Wszelkie prawa zastrzeżone.`, new Date().getFullYear(), AUTHOR);
  renderUpdateStatus();
}

/* ================= nowa wersja (GitHub) ================= */
// Wersje ze sklepów mają update_url i aktualizują się same – wtedy nie ma czego pokazywać.
const FROM_STORE = !!chrome.runtime.getManifest().update_url;
const CUR_VERSION = chrome.runtime.getManifest().version;

async function showUpdateBar() {
  const bar = $('#update-bar');
  const { update, updateDismissed } = await chrome.storage.local.get(['update', 'updateDismissed']);
  const show = !FROM_STORE && S().checkUpdates !== false && update?.latest
    && newerVersion(update.latest, CUR_VERSION) && updateDismissed !== update.latest;
  bar.hidden = !show;
  if (!show) return;
  $('#update-bar-text').textContent = tr('Jest nowa wersja Mojej Karty: {0}', update.latest);
  $('#update-bar-get').href = update.url || 'https://github.com/adi82bdg/moja-karta/releases/latest';
}

async function renderUpdateStatus(msg) {
  const el = $('#update-status');
  if (!el) return;
  $('#update-card').hidden = FROM_STORE;
  $('#s-checkUpdates').checked = S().checkUpdates !== false;
  el.classList.remove('new');
  if (msg) { el.textContent = msg; return; }
  const { update } = await chrome.storage.local.get('update');
  if (update?.latest && newerVersion(update.latest, CUR_VERSION)) {
    el.textContent = tr('Dostępna wersja {0} (masz {1})', update.latest, CUR_VERSION);
    el.classList.add('new');
  } else if (update?.checked) {
    el.textContent = tr('Masz najnowszą wersję ({0}) · sprawdzono {1}', CUR_VERSION,
      new Date(update.checked).toLocaleString(LOCALE(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
  } else {
    el.textContent = tr('Wersja {0}', CUR_VERSION);
  }
}

function bindUpdates() {
  $('#s-checkUpdates').onchange = e => { setSetting('checkUpdates', e.target.checked); showUpdateBar(); };
  $('#update-check').onclick = async () => {
    const b = $('#update-check');
    b.disabled = true;
    renderUpdateStatus(tr('Sprawdzam…'));
    try {
      const r = await chrome.runtime.sendMessage({ type: 'updateNow' });
      if (!r || r.error) throw new Error(r?.error);
      await chrome.storage.local.remove('updateDismissed');
      await renderUpdateStatus();
      showUpdateBar();
    } catch {
      renderUpdateStatus(tr('Nie udało się połączyć z GitHubem. Spróbuj później.'));
    } finally { b.disabled = false; }
  };
  $('#update-bar-close').onclick = async () => {
    const { update } = await chrome.storage.local.get('update');
    if (update?.latest) await chrome.storage.local.set({ updateDismissed: update.latest });
    $('#update-bar').hidden = true;
  };
  $('#update-bar-get').onclick = () => { $('#update-bar').hidden = true; };
  $('#update-bar-how').onclick = () => {
    openSettings('about');
    setTimeout(() => $('#update-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
  };
}
function showPane(name) {
  settingsPane = name;
  if (name === 'trash') renderTrash();
  document.querySelectorAll('#set-nav button').forEach(b => b.classList.toggle('active', b.dataset.pane === name));
  document.querySelectorAll('.set-pane').forEach(p => {
    p.hidden = p.dataset.pane !== name;
    if (!p.hidden) $('#set-title').textContent = p.dataset.title;
  });
  $('.set-body').scrollTop = 0;
}

// kopia zapasowa zapisywana bezpośrednio ze strony (pewniejsze przy dużych plikach)
async function backupToDownloads() {
  const st = await chrome.storage.local.get(['bgImage', 'backupIds']);
  const payload = { app: 'moja-karta', version: 2, exported: new Date().toISOString(), data, bgImage: st.bgImage || null, extras: await collectExtras() };
  const json = JSON.stringify(payload);
  if (!chrome.downloads) {
    // zapasowo: zwykłe pobranie pliku (gdy Chrome nie wczytał jeszcze uprawnienia „downloads”)
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    a.download = `moja-karta-${todayStr()}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    await chrome.storage.local.set({ backupLast: Date.now(), backupError: null });
    setTimeout(() => toast(tr(`ℹ Kopia zapisana w Pobranych. Kliknij ↻ przy dodatku w {0}, żeby kopie trafiały do folderu MojaKarta-kopie i działały automatycznie.`, EXT_PAGE)), 2600);
    return { size: json.length, fallback: true };
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const day = todayStr();
  let id;
  try {
    id = await chrome.downloads.download({ url, filename: `MojaKarta-kopie/moja-karta-${day}.json`, conflictAction: 'overwrite', saveAs: false });
  } catch (e) {
    URL.revokeObjectURL(url);
    throw new Error(e?.message || tr('Chrome nie pozwolił zapisać pliku'));
  }
  if (id === undefined) { URL.revokeObjectURL(url); throw new Error(chrome.runtime.lastError?.message || tr('Chrome nie rozpoczął pobierania')); }
  // poczekaj na zakończenie zapisu i sprawdź wynik
  const state = await new Promise(resolve => {
    const done = res => { chrome.downloads.onChanged.removeListener(on); clearTimeout(t); resolve(res); };
    const on = d => {
      if (d.id !== id) return;
      if (d.state?.current === 'complete') done({ ok: true });
      if (d.state?.current === 'interrupted') done({ ok: false, error: d.error?.current });
    };
    chrome.downloads.onChanged.addListener(on);
    const t = setTimeout(async () => {
      const [it] = await chrome.downloads.search({ id });
      done(it?.state === 'complete' ? { ok: true } : { ok: it?.state !== 'interrupted', error: it?.error });
    }, 30000);
    chrome.downloads.search({ id }).then(([it]) => { if (it?.state === 'complete') done({ ok: true }); });
  });
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  if (!state.ok) throw new Error(tr('zapis przerwany') + (state.error ? ` (${state.error})` : ''));
  const ids = [id, ...(st.backupIds || []).filter(x => x !== id)];
  for (const old of ids.slice(8)) {
    try { await chrome.downloads.removeFile(old); } catch {}
    try { await chrome.downloads.erase({ id: old }); } catch {}
  }
  await chrome.storage.local.set({ backupLast: Date.now(), backupIds: ids.slice(0, 8), backupError: null });
  return { id, size: json.length };
}

async function runMonitorNow() {
  $('#s-monitor-info').textContent = tr('Sprawdzam strony…');
  const r = await chrome.runtime.sendMessage({ type: 'monitorNow' }).catch(() => null);
  if (r?.busy) $('#s-monitor-info').textContent = tr('Sprawdzanie już trwa…');
  else if (r?.checked != null) toast(r.down ? tr(`⚠ Nie odpowiada: {0} z {1} stron`, r.down, r.checked) : tr(`✓ Wszystkie strony działają ({0})`, r.checked));
  showMonitorInfo();
}
async function showMonitorInfo() {
  const { monitorLast } = await chrome.storage.local.get('monitorLast');
  const down = Object.values(health).filter(h => !h.ok).length;
  $('#s-monitor-info').textContent = monitorLast
    ? tr('Ostatnio: {0}', new Date(monitorLast).toLocaleString(LOCALE())) + (S().monitorOn ? tr(' · nie działa: {0}', down) : '')
    : tr('Jeszcze nie sprawdzano.');
}
async function showBackupInfo() {
  const { backupLast, backupError } = await chrome.storage.local.get(['backupLast', 'backupError']);
  if (backupError) { $('#s-backup-info').textContent = tr('⚠ Ostatnia automatyczna kopia nie udała się: ') + backupError; return; }
  $('#s-backup-info').textContent = backupLast
    ? tr(`Ostatnia kopia: {0} · folder Pobrane → MojaKarta-kopie (8 ostatnich)`, new Date(backupLast).toLocaleString(LOCALE()))
    : tr('Jeszcze nie zrobiono kopii.');
}

async function renderTrash() {
  const box = $('#trash-list');
  const t = await getTrash();
  box.innerHTML = '';
  $('#trash-empty').hidden = !t.length;
  if (!t.length) { box.innerHTML = `<div class="set-row"><div class="set-desc">${tr('Kosz jest pusty.')}</div></div>`; return; }
  for (const e of t) {
    const row = document.createElement('div');
    row.className = 'set-row';
    const txt = document.createElement('div');
    txt.className = 'set-text';
    const name = document.createElement('div');
    name.className = 'set-name';
    const desc = document.createElement('div');
    desc.className = 'set-desc';
    const days = Math.max(0, TRASH_DAYS - Math.floor((Date.now() - e.deletedAt) / 864e5));
    if (e.kind === 'group') {
      name.textContent = tr('📂 Grupa „') + e.group.name + '”';
      desc.textContent = tr(`{0} elementów · usunięta {1} · zostało {2} dni`, e.group.tiles.length, new Date(e.deletedAt).toLocaleString(LOCALE()), days);
    } else {
      name.textContent = (e.kind === 'folder' ? '📁 ' : '') + e.item.title;
      desc.textContent = tr(`z grupy „{0}” · {1}zostało {2} dni`, e.groupName || '?', e.kind === 'tile' ? hostOf(e.item.url) + ' · ' : '', days);
    }
    txt.append(name, desc);
    const ctl = document.createElement('div');
    ctl.className = 'set-ctl';
    const rb = document.createElement('button');
    rb.type = 'button'; rb.className = 'btn small-btn'; rb.textContent = tr('Przywróć');
    rb.onclick = async () => { const what = restoreEntry(e); await removeFromTrash(e.id); await save(); render(); renderTrash(); toast(tr('Przywrócono ') + what); };
    const db = document.createElement('button');
    db.type = 'button'; db.className = 'btn ghost small-btn'; db.textContent = '✕'; db.title = tr('Usuń na zawsze');
    db.onclick = async () => { await removeFromTrash(e.id); renderTrash(); };
    ctl.append(rb, db);
    row.append(txt, ctl);
    box.append(row);
  }
}

/* ---------- duplikaty ---------- */
function findDuplicates() {
  const map = new Map();
  for (const x of allTiles(data)) {
    const k = urlKey(x.tile.url);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(x);
  }
  return [...map.values()].filter(v => v.length > 1);
}
function placeName(x) {
  return x.group.name + (x.folder ? ' › ' + x.folder.title : '');
}
function openDuplicates() {
  const sets = findDuplicates();
  const box = $('#dup-list');
  box.innerHTML = '';
  $('#dup-all').hidden = !sets.length;
  $('#dup-info').textContent = sets.length
    ? tr(`Znaleziono {0} {1} w kilku miejscach. Przy usuwaniu zostaje pierwszy kafelek, reszta trafia do kosza.`, sets.length, plural(sets.length, 'stronę', 'strony', 'stron'))
    : tr('✓ Brak duplikatów.');
  sets.forEach((set, i) => {
    const card = document.createElement('div');
    card.className = 'dup-set';
    const head = document.createElement('div');
    head.className = 'dup-head';
    const img = favImg(set[0].tile.url);
    img.className = 'dup-fav';
    const t = document.createElement('b');
    t.textContent = set[0].tile.title;
    const u = document.createElement('span');
    u.className = 'hint';
    u.textContent = hostOf(set[0].tile.url);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'btn small-btn'; btn.textContent = tr('Zostaw pierwszy');
    btn.onclick = () => removeDuplicates(i);
    head.append(img, t, u, btn);
    const places = document.createElement('div');
    places.className = 'dup-places';
    set.forEach((x, j) => {
      const p = document.createElement('span');
      p.className = 'dup-place' + (j === 0 ? ' keep' : '');
      p.textContent = (j === 0 ? '✓ ' : '') + placeName(x) + (x.tile.title !== set[0].tile.title ? tr(` („{0}”)`, x.tile.title) : '');
      places.append(p);
    });
    card.append(head, places);
    box.append(card);
  });
  openModal('#dup-modal');
}
async function removeDuplicates(index) {
  const sets = findDuplicates();
  const chosen = index === null ? sets : [sets[index]].filter(Boolean);
  let n = 0;
  for (const set of chosen) {
    for (const x of set.slice(1)) {
      const f = findItem(data, x.tile.id);
      if (!f.item) continue;
      f.list.splice(f.list.indexOf(f.item), 1);
      await addToTrash({ kind: 'tile', item: f.item, groupId: f.group.id, groupName: f.group.name, folderId: f.folder?.id });
      n++;
    }
  }
  cleanupFolders();
  await save();
  render();
  toast(tr('Przeniesiono do kosza {0} {1}', n, plural(n, 'duplikat', 'duplikaty', 'duplikatów')));
  openDuplicates();
}

function openSettings(pane) {
  const s = S();
  showPane(typeof pane === 'string' ? pane : settingsPane);
  $('#s-columns').value = s.columns;
  $('#s-columns-val').textContent = s.columns;
  $('#s-tileSize').value = s.tileSize;
  $('#s-tileStyle').value = s.tileStyle;
  $('#s-iconStyle').value = s.iconStyle;
  $('#s-frame').value = s.frame || 'normal';
  $('#s-tileHover').value = s.tileHover || 'lift';
  $('#s-lang').value = s.lang || 'auto';
  $('#s-weatherRain').checked = s.weatherRain !== false;
  $('#s-showPad').checked = s.showPad !== false;
  if (typeof fillNasSettings === 'function') fillNasSettings();
  $('#s-ratesOn').checked = !!s.ratesOn;
  $('#s-countdownOn').checked = s.countdownOn !== false;
  renderRatePicks();
  renderCdList();
  $('#s-tileBgAlpha').value = s.tileBgAlpha ?? 0;
  $('#s-tileBgAlpha-val').textContent = (s.tileBgAlpha ?? 0) + '%';
  $('#s-iconSize').value = s.iconSize || 42;
  $('#s-iconSize-val').textContent = s.iconSize ? s.iconSize + '%' : 'auto';
  $('#s-showTitles').checked = s.showTitles;
  $('#s-showAddTile').checked = s.showAddTile;
  $('#s-showRecent').checked = s.showRecent;
  $('#s-showNotes').checked = s.showNotes;
  $('#s-readOnly').checked = !!s.readOnly;
  $('#s-rssOn').checked = s.rssOn;
  $('#s-rssMax').value = String(s.rssMax || 50);
  renderFeedList();
  $('#s-monitorOn').checked = s.monitorOn;
  $('#s-monitorEvery').value = String(s.monitorEvery || 60);
  $('#s-watchNotify').checked = s.watchNotify;
  $('#s-backupMode').value = s.backupMode || 'weekly';
  showMonitorInfo();
  showBackupInfo();
  $('#s-openInNewTab').checked = s.openInNewTab;
  $('#s-thumbnails').checked = s.thumbnails;
  $('#s-badges').checked = s.badges;
  $('#s-theme').value = s.theme;
  renderAccentPicks();
  renderThemes();
  $('#s-titleFont').value = s.titleFont || 'system';
  $('#s-titleSize').value = s.titleSize || 13;
  $('#s-titleSize-val').textContent = (s.titleSize || 13) + ' px';
  $('#s-titleBold').checked = !!s.titleBold;
  $('#s-titleColorAuto').checked = !s.titleColor;
  $('#s-titleColor').value = s.titleColor || '#ffffff';
  $('#s-titleColor').disabled = !s.titleColor;
  $('#s-rotateMode').value = s.rotateMode || 'day';
  $('#s-fx').value = s.fx || 'off';
  $('#s-fxAmount').value = String(s.fxAmount || 2);
  renderRotateList();
  $('#s-layout').value = s.layout;
  $('#s-showClock').checked = s.showClock;
  $('#s-showSearch').checked = s.showSearch;
  $('#s-engine').value = s.engine;
  $('#s-bgType').value = s.bgType;
  $('#s-bgColor').value = s.bgColor;
  $('#s-bgDim').value = s.bgDim;
  $('#s-bgDim-val').textContent = s.bgDim + '%';
  $('#s-weatherOn').checked = s.weatherOn;
  $('#s-city').value = s.weatherLoc?.name || '';
  $('#s-city-info').textContent = s.weatherLoc ? '📍 ' + (s.weatherLoc.label || s.weatherLoc.name) : tr('Nie ustawiono');
  $('#s-sync').checked = s.sync;
  updateIconPermUI();
  fillAbout();
  showSyncInfo();
  updatePinButtons();
  renderSwatches();
  updateBgOpts();
  openModal('#settings-modal');
}

async function showSyncInfo() {
  const el = $('#s-sync-info');
  if (!S().sync) {
    el.textContent = tr('Kafelki, grupy i ustawienia będą takie same na każdym komputerze, na którym jesteś zalogowany w Chrome. Własne obrazki i tło z pliku zostają lokalnie (limit Chrome).');
    return;
  }
  const st = (await chrome.storage.local.get('syncStatus')).syncStatus;
  if (!st) el.textContent = tr('Synchronizacja włączona.');
  else if (st.ok) el.textContent = tr(`Zsynchronizowano: {0} · {1} KB z ~95 KB`, new Date(st.at).toLocaleString(LOCALE()), Math.round(st.size / 1024));
  else el.textContent = tr(`⚠ Błąd synchronizacji: {0}`, st.error);
}

const ACCENTS = ['#4f8cff', '#2ec4c4', '#2fb164', '#e6b450', '#e07a48', '#e04848', '#f25ca8', '#a463f2'];
function renderAccentPicks() {
  const box = $('#s-accent');
  if (!box) return;
  box.textContent = '';
  const cur = S().accent || '#4f8cff';
  for (const c of ACCENTS) {
    const b = mk('button', 'accent-pick' + (c === cur ? ' on' : ''));
    b.type = 'button'; b.style.background = c; b.title = c;
    b.onclick = () => { setSetting('accent', c === '#4f8cff' ? null : c); renderAccentPicks(); };
    box.append(b);
  }
  const inp = mk('input'); inp.type = 'color'; inp.value = cur; inp.title = tr('Własny kolor');
  inp.oninput = () => { setSetting('accent', inp.value); };
  inp.onchange = renderAccentPicks;
  box.append(inp);
}

function renderSwatches() {
  const box = $('#bg-gradient-opts');
  box.innerHTML = '';
  GRADIENTS.forEach((gr, i) => {
    const d = document.createElement('div');
    d.className = 'swatch' + (i === S().bgGradient ? ' active' : '');
    d.style.background = gr;
    d.onclick = () => { setSetting('bgGradient', i); renderSwatches(); };
    box.append(d);
  });
}

/* ---------- ustawianie kadru tła ---------- */
let cropStart = null;
function startCrop() {
  const e = effectiveBg();
  if (!PHOTO_BG.includes(e.type)) return toast(tr('Kadr ustawisz dla zdjęcia, tapety dnia, desek lub zmieniających się zdjęć'));
  closeModals();
  cropStart = { ...(e.pos || { x: 50, y: 50, z: 100 }) };
  cropDraft = { ...cropStart };
  document.body.classList.add('cropping');
  $('#crop-layer').hidden = false;
  $('#crop-who').textContent = e.owner ? tr(`tło grupy „{0}”`, e.owner.name) : tr('tło strony');
  updateCropInfo();
}
function updateCropInfo() {
  $('#crop-zoom').textContent = cropDraft.z + '%';
  applyCrop(cropDraft, effectiveBg().type);
}
function endCrop(saveIt) {
  if (!cropDraft) { $('#crop-layer').hidden = true; document.body.classList.remove('cropping'); return; }
  const e = effectiveBg();
  if (saveIt) {
    const p = { x: Math.round(cropDraft.x), y: Math.round(cropDraft.y), z: cropDraft.z };
    if (e.owner) e.owner.bg.pos = p; else S().bgPos = p;
    save();
    toast(tr('Zapisano kadr tła'));
  }
  cropDraft = null;
  document.body.classList.remove('cropping');
  $('#crop-layer').hidden = true;
  applyBackground();
}
function bindCrop() {
  const layer = $('#crop-layer');
  let drag = null;
  layer.addEventListener('pointerdown', ev => {
    if (ev.target.closest('.crop-bar')) return;
    drag = { x: ev.clientX, y: ev.clientY, px: cropDraft.x, py: cropDraft.y };
    layer.setPointerCapture(ev.pointerId);
    layer.classList.add('grabbing');
  });
  layer.addEventListener('pointermove', ev => {
    if (!drag) return;
    // przesunięcie myszą w prawo przesuwa zdjęcie w prawo (pokazuje jego lewą część)
    const k = 120 / (cropDraft.z / 100);
    cropDraft.x = Math.min(100, Math.max(0, drag.px - (ev.clientX - drag.x) / innerWidth * k));
    cropDraft.y = Math.min(100, Math.max(0, drag.py - (ev.clientY - drag.y) / innerHeight * k));
    updateCropInfo();
  });
  const stop = () => { drag = null; layer.classList.remove('grabbing'); };
  layer.addEventListener('pointerup', stop);
  layer.addEventListener('pointercancel', stop);
  layer.addEventListener('wheel', ev => {
    ev.preventDefault();
    cropDraft.z = Math.min(250, Math.max(100, cropDraft.z + (ev.deltaY < 0 ? 5 : -5)));
    updateCropInfo();
  }, { passive: false });
  $('#crop-plus').onclick = () => { cropDraft.z = Math.min(250, cropDraft.z + 10); updateCropInfo(); };
  $('#crop-minus').onclick = () => { cropDraft.z = Math.max(100, cropDraft.z - 10); updateCropInfo(); };
  $('#crop-reset').onclick = () => { cropDraft = { x: 50, y: 50, z: 100 }; updateCropInfo(); };
  $('#crop-ok').onclick = () => endCrop(true);
  $('#crop-cancel').onclick = () => endCrop(false);
  document.addEventListener('keydown', ev => {
    if (layer.hidden) return;
    if (ev.key === 'Enter') { ev.preventDefault(); endCrop(true); }
    if (ev.key === 'Escape') { ev.stopImmediatePropagation(); endCrop(false); }
  }, true);
}

function renderRotateList() {
  const box = $('#rotate-list');
  if (!box) return;
  box.innerHTML = '';
  rotateImages.forEach((src, i) => {
    const d = document.createElement('div');
    d.className = 'rot-item';
    d.style.backgroundImage = `url("${src}")`;
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.title = tr('Usuń z rotacji');
    x.onclick = async () => {
      rotateImages.splice(i, 1);
      await chrome.storage.local.set({ bgRotate: rotateImages });
      renderRotateList();
      applyBackground();
    };
    d.append(x);
    box.append(d);
  });
  $('#rotate-count').textContent = rotateImages.length ? tr(`{0} zdjęć`, rotateImages.length) : tr('Brak zdjęć – dodaj kilka.');
}

function updateBgOpts() {
  const t = S().bgType;
  $('#bg-rotate-opts').hidden = t !== 'rotate';
  $('#bg-gradient-row').hidden = t !== 'gradient';
  $('#bg-color-opts').hidden = t !== 'color';
  $('#bg-image-opts').hidden = t !== 'image';
  $('#bg-dim-row').hidden = !['image', 'bing', 'wood', 'rotate'].includes(t);
  $('#bg-crop-row').hidden = !PHOTO_BG.includes(t);
}

// ustawienia wyglądu zapamiętywane osobno dla każdego układu – po powrocie do układu wracają
const LAYOUT_KEYS = ['accent', 'columns', 'tileSize', 'tileStyle', 'iconStyle', 'iconSize', 'frame', 'tileBgAlpha', 'showTitles', 'showClock',
  'theme', 'bgType', 'bgGradient', 'bgColor', 'bgDim', 'bgPos', 'titleFont', 'titleSize', 'titleBold', 'titleColor', 'tileHover',
  'fx', 'fxAmount', 'thumbnails', 'dashCols'];
const LAYOUT_NAMES = () => ({ modern: tr('Nowoczesny'), classic: tr('Klasyczny'), dashboard: tr('Pulpit') });

function applyLayout(layout) {
  const s = S();
  const prev = s.layout || 'modern';
  if (prev === layout) return;
  s.layoutPrefs ||= {};
  s.layoutPrefs[prev] = Object.fromEntries(LAYOUT_KEYS.map(k => [k, s[k] ?? null]));
  s.layout = layout;
  const mem = s.layoutPrefs[layout];
  if (mem) {
    for (const k of LAYOUT_KEYS) if (k in mem) { if (mem[k] === null) delete s[k]; else s[k] = mem[k]; }
    for (const k of LAYOUT_KEYS) if (s[k] === undefined && DEFAULT_SETTINGS[k] !== undefined) s[k] = DEFAULT_SETTINGS[k];
    if (typeof dashEdit !== 'undefined' && dashEdit) toggleDashEdit(false);
    applySettings();
    save();
    render();
    loadWeather(); loadRates();
    openSettings('look');
    toast(tr('Przywrócono Twoje ustawienia układu „{0}”', LAYOUT_NAMES()[layout] || layout));
    return;
  }
  if (layout === 'classic') {
    Object.assign(s, { showClock: false, showTitles: true, columns: 9, tileSize: 'm', iconStyle: 'clear', frame: 'normal', tileBgAlpha: 0 });
    if (s.bgType === 'gradient') s.bgType = 'wood';
  } else if (layout === 'dashboard') {
    if (s.bgType === 'wood') s.bgType = 'gradient';
    if (s.tileStyle === 'color') s.tileStyle = 'glass';   // pulpit zaczyna od ciemnych kart; kolorowe kafelki – Wygląd → Styl
    applySettings(); save(); render();
    closeModals();
    setTimeout(openDashWiz, 50);
    return;
  } else {
    Object.assign(s, { showClock: true, columns: 6, frame: 'none' });
    if (s.bgType === 'wood') s.bgType = 'gradient';
  }
  applySettings();
  save();
  render();
  openSettings('look');
  if (layout === 'classic' && !s.thumbnails && confirm(tr('W układzie klasycznym kafelki pokazują podgląd strony.\n\nWłączyć podglądy i utworzyć je teraz dla wszystkich stron? (na chwilę otworzy się osobne okno)'))) {
    startCaptureAll();
    render();
  }
}

function setSetting(key, value) {
  S()[key] = value;
  applySettings();
  save();
}

function startCaptureAll() {
  if (!S().thumbnails) { S().thumbnails = true; $('#s-thumbnails').checked = true; applySettings(); save(); }
  chrome.runtime.sendMessage({ type: 'captureAll' }).catch(() => {});
}

function showCaptureProgress(p) {
  const el = $('#s-capture-status');
  const btn = $('#s-capture-all');
  if (p) {
    el.textContent = tr(`Robię podglądy: {0} / {1} – {2}`, p.done + 1, p.total, p.title);
    btn.textContent = tr('Przerwij');
    btn.dataset.running = '1';
    toastPersistent(tr(`📸 Podglądy: {0} / {1}`, p.done + 1, p.total));
  } else {
    el.textContent = tr('Strony otworzą się kolejno w osobnym oknie, które zamknie się samo.');
    btn.textContent = tr('Utwórz teraz');
    delete btn.dataset.running;
    if (btn.dataset.wasRunning) { toast(tr('Podglądy gotowe ✓')); }
  }
  btn.dataset.wasRunning = p ? '1' : '';
}

async function updateIconPermUI() {
  let ok = false;
  try { ok = await chrome.permissions.contains({ origins: ['<all_urls>'] }); } catch {}
  $('#s-icons-allow').hidden = ok;
  $('#s-icons-ok').hidden = !ok;
  const hosts = [...new Set(allTiles(data).map(({ tile }) => hostOf(tile.url)))];
  const recs = hosts.map(h => icons.get(h)).filter(Boolean);
  const hd = recs.filter(r => r.img && (r.svg || r.w >= 96)).length;
  $('#s-icons-stat').textContent = tr(`Ikony w wysokiej jakości: {0} z {1} stron`, hd, hosts.length) + (recs.length < hosts.length ? tr(` (pobieranie: {0})`, hosts.length - recs.length) : '');
}

async function refreshAllIcons() {
  const keys = [...new Set(allTiles(data).map(({ tile }) => 'icon_' + hostOf(tile.url)))];
  await chrome.storage.local.remove(keys);
  icons.clear();
  allTiles(data).forEach(({ tile }) => { if (!tile.icon) wantIcon(tile.url, true); });
  render();
  toast(tr('Pobieram ikony od nowa…'));
}

async function requestSites() {
  try { return await chrome.permissions.request({ origins: ['<all_urls>'] }); }
  catch { return false; }
}

function bindSettings() {
  document.querySelectorAll('#set-nav button').forEach(b => b.onclick = () => showPane(b.dataset.pane));
  $('#settings-modal').addEventListener('keydown', e => {
    if (!e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target.closest('#set-nav')) {
      e.preventDefault();
      const btns = [...document.querySelectorAll('#set-nav button')];
      const i = btns.findIndex(b => b.dataset.pane === settingsPane);
      const n = btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length];
      showPane(n.dataset.pane); n.focus();
    }
  });
  const sel = $('#s-engine');
  for (const [k, v] of Object.entries(ENGINES)) sel.add(new Option(k === 'chrome' ? tr(`Domyślna wyszukiwarka ({0})`, BROWSER) : v.name, k));

  $('#s-columns').oninput = e => {
    $('#s-columns-val').textContent = e.target.value;
    setSetting('columns', +e.target.value);
  };
  $('#s-tileSize').onchange = e => setSetting('tileSize', e.target.value);
  $('#s-tileStyle').onchange = e => setSetting('tileStyle', e.target.value);
  $('#s-iconStyle').onchange = e => setSetting('iconStyle', e.target.value);
  $('#s-frame').onchange = e => setSetting('frame', e.target.value);
  $('#s-tileHover').onchange = e => setSetting('tileHover', e.target.value);
  $('#s-lang').onchange = async e => {
    S().lang = e.target.value;
    storePref(e.target.value);
    await save();
    location.reload();
  };
  $('#s-weatherRain').onchange = e => { setSetting('weatherRain', e.target.checked); loadWeather(); };
  $('#s-showPad').onchange = e => { setSetting('showPad', e.target.checked); if (!e.target.checked) togglePad(false); };
  $('#s-ratesOn').onchange = e => { setSetting('ratesOn', e.target.checked); loadRates(); };
  $('#s-countdownOn').onchange = e => { setSetting('countdownOn', e.target.checked); renderCountdowns(); };
  $('#cd-add').onsubmit = e => {
    e.preventDefault();
    const name = $('#cd-name').value.trim(), date = $('#cd-date').value;
    if (!name || !date) return;
    S().countdowns = [...(S().countdowns || []), { id: uid(), name, date, yearly: $('#cd-yearly').checked }];
    save();
    $('#cd-name').value = ''; $('#cd-date').value = ''; $('#cd-yearly').checked = false;
    renderCdList(); renderCountdowns();
  };
  bindTilt();
  $('#s-tileBgAlpha').oninput = e => {
    $('#s-tileBgAlpha-val').textContent = e.target.value + '%';
    setSetting('tileBgAlpha', +e.target.value);
  };
  $('#s-iconSize').oninput = e => {
    $('#s-iconSize-val').textContent = e.target.value + '%';
    setSetting('iconSize', +e.target.value);
  };
  $('#s-iconSize-reset').onclick = () => {
    setSetting('iconSize', 0);
    $('#s-iconSize').value = 42;
    $('#s-iconSize-val').textContent = 'auto';
  };
  $('#s-showTitles').onchange = e => setSetting('showTitles', e.target.checked);
  $('#s-showAddTile').onchange = e => { setSetting('showAddTile', e.target.checked); renderGrid(false); };
  $('#s-readOnly').onchange = e => setReadOnly(e.target.checked);
  $('#s-openOnStartup').onchange = e => setSetting('openOnStartup', e.target.checked);
  bindUpdates();
  $('#about-copy-url').onclick = () => navigator.clipboard.writeText($('#about-url').value).then(() => toast(tr('Skopiowano adres – wklej go jako stronę startową')));
  $('#s-rssOn').onchange = e => { setSetting('rssOn', e.target.checked); refreshNews(false); };
  $('#s-rssMax').onchange = e => { setSetting('rssMax', +e.target.value); refreshNews(false); };
  $('#rss-add').onclick = () => addFeed($('#rss-url').value);
  $('#rss-url').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addFeed(e.target.value); } };
  $('#rss-detect').onclick = detectFeedsFromTiles;
  $('#s-showNotes').onchange = e => { setSetting('showNotes', e.target.checked); render(); };
  $('#s-monitorOn').onchange = e => {
    setSetting('monitorOn', e.target.checked);
    if (e.target.checked) { runMonitorNow(); } else { health = {}; chrome.storage.local.set({ health: {} }); render(); }
  };
  $('#s-monitorEvery').onchange = e => { setSetting('monitorEvery', +e.target.value); chrome.runtime.sendMessage({ type: 'monitorConfig' }).catch(() => {}); };
  $('#s-watchNotify').onchange = e => setSetting('watchNotify', e.target.checked);
  $('#s-monitorNow').onclick = runMonitorNow;
  $('#s-backupMode').onchange = e => setSetting('backupMode', e.target.value);
  $('#s-backupNow').onclick = async () => {
    const btn = $('#s-backupNow');
    btn.disabled = true;
    $('#s-backup-info').textContent = tr('Zapisuję kopię…');
    try {
      const r = await backupToDownloads();
      if (!r.fallback) toast(tr(`💾 Kopia zapisana ({0} MB) – Pobrane → MojaKarta-kopie`, (r.size / 1048576).toFixed(1)));
      else toast(tr(`💾 Kopia zapisana ({0} MB) w folderze Pobrane`, (r.size / 1048576).toFixed(1)));
    } catch (e) {
      const msg = String(e?.message || e || tr('nieznany błąd'));
      $('#s-backup-info').textContent = '⚠ ' + msg;
      toast(tr('Nie udało się zapisać kopii: ') + msg);
      btn.disabled = false;
      return;
    }
    btn.disabled = false;
    showBackupInfo();
  };
  $('#s-restore').onclick = () => $('#s-import-file').click();
  $('#s-backupShow').onclick = async () => {
    const { backupIds } = await chrome.storage.local.get('backupIds');
    if (backupIds?.[0]) chrome.downloads.show(backupIds[0]); else toast(tr('Nie ma jeszcze żadnej kopii'));
  };
  $('#s-showRecent').onchange = e => { setSetting('showRecent', e.target.checked); if (!e.target.checked) viewRecent = false; render(); };
  $('#s-dups').onclick = openDuplicates;
  $('#dup-all').onclick = () => removeDuplicates(null);
  $('#trash-empty').onclick = async () => {
    if (!confirm(tr('Opróżnić kosz? Tego nie da się cofnąć.'))) return;
    await chrome.storage.local.set({ trash: [] });
    renderTrash();
  };
  $('#s-openInNewTab').onchange = e => { setSetting('openInNewTab', e.target.checked); render(); };

  $('#s-thumbnails').onchange = async e => {
    if (e.target.checked && !(await requestSites())) {
      e.target.checked = false;
      return toast(tr('Bez zgody Chrome podglądy nie mogą działać'));
    }
    setSetting('thumbnails', e.target.checked);
    render();
    if (e.target.checked && confirm(tr('Utworzyć teraz podglądy wszystkich stron?\n\nNa chwilę otworzy się osobne okno, które samo przejdzie przez Twoje strony i się zamknie.'))) startCaptureAll();
  };
  $('#s-badges').onchange = async e => {
    if (e.target.checked && !(await requestSites())) toast(tr('Bez zgody działa tylko licznik Gmaila'));
    setSetting('badges', e.target.checked);
    if (e.target.checked) chrome.runtime.sendMessage({ type: 'refreshBadges' }).catch(() => {});
    render();
  };

  $('#s-icons-allow').onclick = async () => {
    if (await requestSites()) { await updateIconPermUI(); refreshAllIcons(); }
    else toast(tr('Bez zgody ikony będą pobierane tylko z serwisu Google'));
  };
  $('#s-icons-refresh').onclick = refreshAllIcons;
  $('#s-capture-all').onclick = e => {
    if (e.target.dataset.running) chrome.runtime.sendMessage({ type: 'captureCancel' }).catch(() => {});
    else startCaptureAll();
  };
  $('#s-theme').onchange = e => setSetting('theme', e.target.value);
  $('#s-titleFont').onchange = e => setSetting('titleFont', e.target.value);
  $('#s-titleSize').oninput = e => { $('#s-titleSize-val').textContent = e.target.value + ' px'; setSetting('titleSize', +e.target.value); };
  $('#s-titleBold').onchange = e => setSetting('titleBold', e.target.checked);
  $('#s-titleColorAuto').onchange = e => { $('#s-titleColor').disabled = e.target.checked; setSetting('titleColor', e.target.checked ? null : $('#s-titleColor').value); };
  $('#s-titleColor').oninput = e => setSetting('titleColor', e.target.value);
  $('#s-fx').onchange = e => setSetting('fx', e.target.value);
  $('#s-fxAmount').onchange = e => setSetting('fxAmount', +e.target.value);
  $('#s-crop').onclick = startCrop;
  $('#s-crop-reset').onclick = () => { S().bgPos = null; save(); applyBackground(); toast(tr('Kadr przywrócony do środka')); };
  $('#s-rotateMode').onchange = e => { rotateOpenIdx = null; setSetting('rotateMode', e.target.value); };
  $('#s-rotate-add').onclick = () => $('#s-rotate-file').click();
  $('#s-rotate-file').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const f of files) {
      try { rotateImages.push(await resizeImage(f, 2560, 0.85)); } catch {}
    }
    await chrome.storage.local.set({ bgRotate: rotateImages });
    renderRotateList();
    if (S().bgType !== 'rotate') { setSetting('bgType', 'rotate'); $('#s-bgType').value = 'rotate'; updateBgOpts(); }
    else applyBackground();
    toast(tr(`Zdjęć w rotacji: {0}`, rotateImages.length));
  };
  $('#gc-none').onclick = () => setGroupColor(null);
  $('#gc-apply').onclick = () => setGroupColor($('#gc-custom').value);
  document.querySelectorAll('#gbg-modal [data-bg]').forEach(b => b.onclick = async () => {
    const t = b.dataset.bg;
    if (t === 'inherit') return setGroupBg(null);
    if (t === 'crop') { closeModals(); if (bgTarget && bgTarget.id !== data.activeGroup) switchGroup(bgTarget.id); return startCrop(); }
    if (t === 'image') return $('#gb-file').click();
    if (t === 'color') return setGroupBg({ type: 'color', v: $('#gb-color').value });
    setGroupBg({ type: t });
  });
  $('#gb-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !bgTarget) return;
    try {
      const img = await resizeImage(f, 2560, 0.85);
      await chrome.storage.local.set({ ['gbg_' + bgTarget.id]: img });
      groupBgImages.set(bgTarget.id, img);
      setGroupBg({ type: 'image' });
    } catch { toast(tr('Nie udało się wczytać zdjęcia')); }
  };
  $('#s-layout').onchange = e => applyLayout(e.target.value);
  $('#s-showClock').onchange = e => setSetting('showClock', e.target.checked);
  $('#s-showSearch').onchange = e => setSetting('showSearch', e.target.checked);
  $('#s-engine').onchange = e => setSetting('engine', e.target.value);
  $('#s-bgType').onchange = e => {
    setSetting('bgType', e.target.value);
    updateBgOpts();
    if (e.target.value === 'image' && !bgImage) $('#s-bgImage-file').click();
  };
  $('#s-bgColor').oninput = e => setSetting('bgColor', e.target.value);
  $('#s-bgDim').oninput = e => {
    $('#s-bgDim-val').textContent = e.target.value + '%';
    S().bgDim = +e.target.value;
    $('#bg-dim').style.opacity = S().bgDim / 100;
    save();
  };
  $('#s-bgImage-pick').onclick = () => $('#s-bgImage-file').click();
  $('#s-bgImage-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      bgImage = await resizeImage(f, 2560, 0.85);
      await chrome.storage.local.set({ bgImage });
      setSetting('bgType', 'image');
      $('#s-bgType').value = 'image';
      updateBgOpts();
    } catch { toast(tr('Nie udało się wczytać obrazu')); }
  };

  $('#s-weatherOn').onchange = e => {
    S().weatherOn = e.target.checked;
    save();
    if (e.target.checked && !S().weatherLoc) { $('#s-city').focus(); $('#s-city-info').textContent = tr('Wpisz miasto i kliknij „Ustaw”.'); }
    loadWeather();
  };
  $('#s-city-find').onclick = findCity;
  $('#s-city').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); findCity(); } };

  $('#s-sync').onchange = async e => {
    if (e.target.checked) {
      try {
        const remote = await pullSync();
        if (remote) {
          const n = allTiles(remote).length;
          const useRemote = confirm(tr(`Na Twoim koncie Google są już kafelki z innego komputera ({0} stron, {1} grup).\n\nOK – użyj ich na tym komputerze\nAnuluj – zastąp je kafelkami z tego komputera`, n, remote.groups.length));
          if (useRemote) {
            data = mergeRemote(remote, data);
            await saveLocalOnly(data);
            applySettings();
            render();
            toast(tr('Pobrano kafelki z konta Google'));
            showSyncInfo();
            return;
          }
        }
        S().sync = true;
        await saveData(data, { syncNow: true });
        toast(tr('Synchronizacja włączona'));
      } catch (err) {
        e.target.checked = false;
        S().sync = false;
        save();
        toast(tr('Nie udało się włączyć synchronizacji: ') + (err.message || err));
      }
    } else {
      S().sync = false;
      save();
    }
    showSyncInfo();
  };

  $('#s-pin-set').onclick = () => openPinModal('set');
  $('#s-pin-remove').onclick = () => openPinModal('remove');

  $('#s-bookmarks').onclick = openBookmarks;
  $('#s-export').onclick = exportData;
  $('#s-import').onclick = () => $('#s-import-file').click();
  $('#s-import-file').onchange = importData;
  bindImportsAndDrive();
  $('#s-reset').onclick = async () => {
    if (!confirm(tr('Przywrócić ustawienia domyślne? Wszystkie kafelki i grupy zostaną usunięte.'))) return;
    const keepSync = S().sync;
    data = defaultData();
    data.settings.sync = keepSync;
    bgImage = null;
    await chrome.storage.local.remove('bgImage');
    await save();
    applySettings();
    render();
    closeModals();
    toast(tr('Przywrócono ustawienia domyślne'));
  };
}

/* ================= import zakładek ================= */

let bmSelected = null;

async function openBookmarks() {
  let ok = false;
  try { ok = await chrome.permissions.request({ permissions: ['bookmarks'] }); } catch {}
  if (!ok || !chrome.bookmarks) return toast(tr('Bez zgody Chrome nie można odczytać zakładek'));
  const tree = await chrome.bookmarks.getTree();
  const box = $('#bm-tree');
  box.innerHTML = '';
  bmSelected = null;
  $('#bm-import').disabled = true;

  const count = n => (n.children || []).reduce((s, c) => s + (c.url ? 1 : count(c)), 0);
  const walk = (node, depth) => {
    for (const c of node.children || []) {
      if (c.url) continue;
      const n = count(c);
      const b = document.createElement('button');
      b.type = 'button';
      b.style.paddingLeft = (8 + depth * 18) + 'px';
      b.innerHTML = '<span>📁</span><span class="nm"></span><span class="cnt"></span>';
      b.querySelector('.nm').textContent = c.title || tr('(bez nazwy)');
      b.querySelector('.cnt').textContent = n;
      b.onclick = () => {
        box.querySelectorAll('.sel').forEach(x => x.classList.remove('sel'));
        b.classList.add('sel');
        bmSelected = c;
        $('#bm-import').disabled = n === 0;
      };
      box.append(b);
      walk(c, depth + 1);
    }
  };
  walk(tree[0], 0);
  openModal('#bm-modal');
}

function importBookmarks() {
  if (!bmSelected) return;
  const links = n => (n.children || []).flatMap(c => c.url ? [c] : links(c));
  const items = [];
  for (const c of bmSelected.children || []) {
    if (c.url) {
      if (isAddableUrl(c.url)) items.push(makeTile(c.url, c.title || titleFromUrl(c.url)));
    } else {
      const tiles = links(c).filter(x => isAddableUrl(x.url)).map(x => makeTile(x.url, x.title || titleFromUrl(x.url)));
      if (tiles.length) items.push(makeFolder(c.title || 'Folder', tiles));
    }
  }
  if (!items.length) return toast(tr('Ten folder nie zawiera stron'));
  const asNew = document.querySelector('input[name="bm-target"]:checked').value === 'new';
  if (asNew) {
    const g = { id: uid(), name: bmSelected.title || tr('Zakładki'), locked: false, tiles: items };
    data.groups.push(g);
    data.activeGroup = g.id;
  } else {
    currentGroup().tiles.push(...items);
  }
  save();
  closeModals();
  render();
  renderGrid(true);
  const n = items.reduce((s, it) => s + (isFolder(it) ? it.tiles.length : 1), 0);
  toast(tr(`Zaimportowano {0} stron`, n));
}

/* ================= kopia zapasowa ================= */

async function exportData() {
  const extras = await collectExtras();
  const payload = { app: 'moja-karta', version: 2, exported: new Date().toISOString(), data, bgImage, extras };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `moja-karta-${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function importData(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  let json;
  try { json = JSON.parse(await f.text()); } catch { return toast(tr('To nie jest prawidłowy plik kopii Mojej Karty')); }
  if (isDialExport(json)) return importDialJson(json, false); // plik eksportu innej strony startowej wskazany w „Przywróć kopię”
  await restoreBackupJson(json);
}

// przywraca kopię (plik, Google Drive, kreator); ask = pytanie o potwierdzenie
async function restoreBackupJson(json, ask = true) {
  try {
    const nd = normalizeData(structuredClone(json.data || json));
    if (!nd) throw new Error();
    const count = allTiles(nd).length;
    const ex = json.extras ? Object.keys(json.extras) : [];
    const shots = ex.filter(k => k.startsWith('thumb_')).length;
    const more = json.extras ? tr(`\n\nRazem z: {0} podglądami stron, tłami grup, zdjęciami tła i ikonami.`, shots) : '';
    if (ask && !confirm(tr(`Przywrócić kopię z {0}?\n\n{1} grup(y), {2} stron i wszystkie ustawienia.{3}\n\nObecne dane zostaną zastąpione.`, json.exported ? new Date(json.exported).toLocaleString(LOCALE()) : 'pliku', nd.groups.length, count, more))) return;
    nd.settings.sync = S().sync;
    nd.settings.onboarded = true;
    data = nd;
    if (json.bgImage) { bgImage = json.bgImage; await chrome.storage.local.set({ bgImage }); }
    if (json.extras) await restoreExtras(json.extras);
    await save();
    toast(tr('Przywrócono kopię – odświeżam…'));
    setTimeout(() => location.reload(), 700);
  } catch {
    toast(tr('To nie jest prawidłowy plik kopii Mojej Karty'));
  }
}

/* ================= pomocnicze ================= */

// ikona: kwadrat 256 px, z zachowaniem przezroczystości; SVG bez zmian
function resizeIcon(file) {
  if (file.type === 'image/svg+xml' && file.size < 300000) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const S = Math.min(256, Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = c.height = S;
      const k = S / Math.max(img.width, img.height);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (S - img.width * k) / 2, (S - img.height * k) / 2, img.width * k, img.height * k);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(); };
    img.src = url;
  });
}

// obraz kafelka: zachowuje przezroczystość PNG/WebP/SVG
function resizeKeep(file, max) {
  if (file.type === 'image/svg+xml' && file.size < 400000) return resizeIcon(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(/jpe?g/.test(file.type) ? c.toDataURL('image/jpeg', 0.9) : c.toDataURL('image/png'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(); };
    img.src = url;
  });
}

function resizeImage(file, maxW, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxW / img.width);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const isPng = file.type === 'image/png' || file.type === 'image/svg+xml';
      resolve(c.toDataURL(isPng && scale === 1 && file.size < 500_000 ? 'image/png' : 'image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(); };
    img.src = url;
  });
}

function openModal(sel) {
  hideMenu();
  if (sel !== '#folder-modal') openFolderId = null;
  document.querySelectorAll('.modal').forEach(m => m.hidden = true);
  $(sel).hidden = false;
}
function closeModals() {
  document.querySelectorAll('.modal').forEach(m => m.hidden = true);
  openFolderId = null;
}
// Esc / tło: najpierw okno kafelka (może być nad folderem), potem reszta
function closeTop() {
  if (!$('#tile-modal').hidden && !$('#folder-modal').hidden) { closeTileModal(); return; }
  closeModals();
}

function toastPersistent(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, 30000);
}

let toastTimer;
function toast(msg, actionLabel, action) {
  const t = $('#toast');
  t.innerHTML = '';
  t.append(document.createTextNode(msg));
  if (actionLabel) {
    const b = document.createElement('button');
    b.className = 'btn ghost';
    b.style.marginLeft = '12px';
    b.style.padding = '3px 10px';
    b.textContent = actionLabel;
    b.onclick = () => { t.hidden = true; action(); };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, actionLabel ? 6000 : 2500);
}

function tickClock() {
  if (!S().showClock) return;
  const now = new Date();
  $('#time').textContent = now.toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit' });
  $('#date').textContent = now.toLocaleDateString(LOCALE(), { weekday: 'long', day: 'numeric', month: 'long' });
}

function doSearch(e) {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  if (!/\s/.test(q) && /^([a-z]+:\/\/)?[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/i.test(q)) {
    location.href = normalizeUrl(q);
    return;
  }
  const eng = ENGINES[S().engine];
  if (!eng?.url && chrome.search?.query) {
    chrome.search.query({ text: q, disposition: 'CURRENT_TAB' });
  } else if (!eng?.url && chrome.search?.search) {
    chrome.search.search({ query: q, disposition: 'CURRENT_TAB' }); // Firefox
  } else {
    location.href = (eng?.url || ENGINES.google.url) + encodeURIComponent(q);
  }
}

/* ================= skróty klawiszowe ================= */

function onKey(e) {
  if (e.key === 'Escape' && selected.size && ![...document.querySelectorAll('.modal')].some(m => !m.hidden)) { clearSelection(); return; }
  if (e.key === 'Escape' && !$('#nas-panel').hidden && ![...document.querySelectorAll('.modal')].some(m => !m.hidden)) { toggleNas(false); return; }
  if (e.key === 'Escape' && !$('#pad-panel').hidden && ![...document.querySelectorAll('.modal')].some(m => !m.hidden)) { togglePad(false); return; }
  if (e.key === 'Escape' && !$('#news-panel').hidden && ![...document.querySelectorAll('.modal')].some(m => !m.hidden)) { toggleNews(false); return; }
  if (e.key === 'Escape') { hideMenu(); closeTop(); return; }
  const inField = e.target.closest?.('input, textarea, select, [contenteditable]');
  const modalOpen = [...document.querySelectorAll('.modal')].some(m => !m.hidden);

  if (e.key === 'Alt') { document.body.classList.add('show-keys'); return; }
  if (inField || modalOpen) return;

  if (e.altKey && /^Digit[1-9]$/.test(e.code)) {
    e.preventDefault();
    const g = currentGroup();
    if (!groupVisible(g)) return;
    const it = g.tiles[+e.code.slice(5) - 1];
    if (!it) return;
    if (isFolder(it)) return openFolder(it.id);
    if (it.incognito) return openIncognito([it.url]);
    if (e.shiftKey) chrome.tabs.create({ url: it.url, active: false });
    else if (S().openInNewTab) chrome.tabs.create({ url: it.url });
    else location.href = it.url;
    return;
  }
  if (e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    const i = data.groups.findIndex(g => g.id === data.activeGroup);
    const j = (i + (e.key === 'ArrowRight' ? 1 : -1) + data.groups.length) % data.groups.length;
    switchGroup(data.groups[j].id);
    return;
  }
  if (e.key === '/' && S().showSearch) { e.preventDefault(); $('#q').focus(); }
  if (!RO() && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !viewRecent) {
    e.preventDefault();
    document.querySelectorAll('#grid .tile[data-id]').forEach(el => selected.add(el.dataset.id));
    document.querySelectorAll('#grid .tile[data-id]').forEach(el => el.classList.add('selected'));
    updateSelBar();
  }
  if (e.key === 'Delete' && selected.size) { e.preventDefault(); selDelete(); }
}

/* ================= zdarzenia stałe ================= */

function bindStatic() {
  bindContainerDnD($('#grid'), true, true);
  bindPageDrop();
  bindContainerDnD($('#folder-grid'), false, false);
  bindSettings();

  // wyjmowanie z folderu: upuść poza oknem folderu
  const fm = $('#folder-modal');
  fm.addEventListener('dragover', e => {
    if (!dragId || e.target !== fm) return;
    e.preventDefault();
    fm.classList.add('drag-out');
  });
  fm.addEventListener('dragleave', e => { if (e.target === fm) fm.classList.remove('drag-out'); });
  fm.addEventListener('drop', e => {
    if (!dragId || e.target !== fm) return;
    e.preventDefault();
    fm.classList.remove('drag-out');
    dragHandled = true;
    moveOutOfFolder(dragId);
  });
  $('#folder-title').onchange = e => {
    const f = findItem(data, openFolderId).item;
    if (!isFolder(f)) return;
    f.title = e.target.value.trim() || 'Folder';
    save();
    renderGrid(false);
  };
  $('#folder-title').onkeydown = e => { if (e.key === 'Enter') e.target.blur(); };
  $('#folder-open-all').onclick = () => {
    const f = findItem(data, openFolderId).item;
    if (isFolder(f)) openAll(f.tiles);
  };

  $('#btn-settings').onclick = openSettings;
  bindCrop();
  $('#btn-readonly').onclick = () => setReadOnly(false);
  $('#btn-news').onclick = () => toggleNews();
  bindPad();
  bindNas();
  loadHist();
  bindDash();
  $('#news-close').onclick = () => toggleNews(false);
  $('#news-refresh').onclick = () => refreshNews(true);
  $('#news-settings').onclick = () => { toggleNews(false); openSettings('rss'); };
  $('#sel-open').onclick = () => { openAll(selTiles()); clearSelection(); };
  $('#sel-move').onclick = e => {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.top - 8 - 36 * data.groups.length, data.groups.filter(groupVisible).map(g => ({ label: '→ ' + g.name, action: () => selMove(g.id) })));
  };
  $('#sel-folder').onclick = selFolder;
  $('#sel-shot').onclick = selCapture;
  $('#sel-del').onclick = selDelete;
  $('#sel-cancel').onclick = clearSelection;
  updateReadOnlyUI();
  $('#btn-lock').onclick = () => { setUnlocked(false); toast(tr('Prywatne grupy zablokowane')); };
  $('#search').onsubmit = doSearch;
  $('#tile-form').onsubmit = submitTile;
  $('#name-form').onsubmit = e => {
    e.preventDefault();
    const v = $('#n-name').value.trim();
    if (!v) return;
    closeModals();
    nameSave?.(v);
  };
  $('#pin-form').onsubmit = submitPin;
  $('#bm-import').onclick = importBookmarks;

  // emoji
  const picker = $('#emoji-picker');
  EMOJIS.forEach(em => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = em;
    b.onclick = () => { $('#f-emoji').value = em; updateTilePreview(); };
    picker.append(b);
  });
  $('#f-emoji-clear').onclick = () => { $('#f-emoji').value = ''; updateTilePreview(); };

  $('#f-isize').oninput = e => { editIconSize = +e.target.value; updateIconSizeUI(); previewTileIconSize(); updateTilePreview(); };
  $('#f-isize-reset').onclick = () => { editIconSize = 0; updateIconSizeUI(); previewTileIconSize(); updateTilePreview(); };
  document.querySelectorAll('input[name="f-mode"]').forEach(r => r.onchange = () => {
    setMode(getMode());
    if (getMode() === 'custom') openGallery(true); // od razu szukaj logo strony
  });
  $('#f-url').addEventListener('change', () => { if (getMode() === 'custom' && !$('#f-gallery-col').hidden) { galleryFor = null; openGallery(false); } });
  // ikony usług z biblioteki dashboard-icons – w oknie edycji każdego kafelka
  let svcTm;
  const svcRun = async () => {
    const box = $('#f-svc-results');
    const q = $('#f-svc-q').value.trim() || $('#f-title').value.trim() || titleFromUrl(normalizeUrl($('#f-url').value) || '');
    box.textContent = '';
    if (!q) return;
    box.append(mk('span', 'nas-dim', tr('Szukam…')));
    let list;
    try { list = await loadIconIndex(); } catch { box.textContent = ''; box.append(mk('span', 'nas-dim', tr('Nie udało się pobrać biblioteki ikon – sprawdź internet.'))); return; }
    const found = iconSearch(list, q);
    box.textContent = '';
    if (!found.length) { box.append(mk('span', 'nas-dim', tr('Brak ikon dla „{0}”.', q))); return; }
    for (const n of found) {
      const bt = mk('button', 'icon-opt'); bt.type = 'button'; bt.title = n;
      const im = mk('img'); im.loading = 'lazy'; im.alt = n; im.src = `${ICON_CDN}/png/${n}.png`;
      im.onerror = () => { if (!im.dataset.svg) { im.dataset.svg = 1; im.src = `${ICON_CDN}/svg/${n}.svg`; } else bt.remove(); };
      bt.append(im);
      bt.onclick = async () => { $('#f-img-url').value = im.src; $('#f-img-fit').value = 'contain'; if (await loadImageFromUrl(im.src)) $('#f-svc-box').hidden = true; };
      box.append(bt);
    }
  };
  $('#f-svc-icon').onclick = () => {
    const b = $('#f-svc-box');
    b.hidden = !b.hidden;
    if (!b.hidden) { $('#f-svc-q').value ||= $('#f-title').value.trim(); svcRun(); setTimeout(() => $('#f-svc-q').focus(), 30); }
  };
  $('#f-svc-q').oninput = () => { clearTimeout(svcTm); svcTm = setTimeout(svcRun, 250); };
  $('#f-svc-q').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); svcRun(); } };
  $('#f-img-load').onclick = () => { const u = $('#f-img-url').value.trim(); if (u) loadImageFromUrl(normalizeUrl(u) || u); };
  $('#f-img-url').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#f-img-load').click(); } };
  $('#f-img-gallery').onclick = () => { galleryFor = null; openGallery(true); };
  $('#f-img-fit').onchange = updateImagePreview;
  $('#f-preview-now').onclick = () => {
    const it = editingId && findItem(data, editingId).item;
    if (!it) return;
    setMode('shot');
    captureOne(it);
  };
  $('#f-icon-pick').onclick = () => $('#f-icon-file').click();
  $('#f-icon-clear').onclick = () => { editIcon = null; updateIconPreview(); updateTilePreview(); };
  $('#f-icon-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { editIcon = await resizeIcon(f); updateIconPreview(); updateTilePreview(); }
    catch { $('#f-error').textContent = tr('Nie udało się wczytać ikony.'); }
  };
  $('#f-url').addEventListener('change', updateIconPreview);
  ['#f-url', '#f-title', '#f-emoji'].forEach(sel => $(sel).addEventListener('input', () => updateTilePreview()));
  $('#f-color').addEventListener('input', updateTilePreview);
  $('#f-color-auto').addEventListener('change', updateTilePreview);
  $('#f-color-auto').onchange = e => { $('#f-color').disabled = e.target.checked; };
  $('#f-image-pick').onclick = () => $('#f-image-file').click();
  $('#f-image-clear').onclick = () => { editImage = null; updateImagePreview(); };
  $('#f-image-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { editImage = await resizeKeep(f, 640); editImageSrc = null; setMode('custom'); updateImagePreview(); }
    catch { $('#f-error').textContent = tr('Nie udało się wczytać obrazka.'); }
  };

  $('#tile-modal').querySelector('[data-close]').onclick = closeTileModal;
  document.querySelectorAll('.modal:not(#tile-modal) [data-close]').forEach(b => b.onclick = closeModals);
  document.querySelectorAll('.modal').forEach(m =>
    m.addEventListener('mousedown', e => { if (e.target === m) closeTop(); }));

  document.addEventListener('click', e => { if (!e.target.closest('#menu')) hideMenu(); });
  document.addEventListener('scroll', e => { const m = $('#menu'); if (e.target !== m && !(e.target instanceof Element && m.contains(e.target))) hideMenu(); }, true);
  window.addEventListener('blur', () => { hideMenu(); document.body.classList.remove('show-keys'); });
  window.addEventListener('resize', hideMenu);
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', e => { if (e.key === 'Alt' || !e.altKey) document.body.classList.remove('show-keys'); });

  document.addEventListener('contextmenu', e => {
    if (e.target.closest?.('.tile, .group-tab, input, textarea, .modal, .menu, #weather, .news-panel, .crop-layer, .selbar')) return;
    e.preventDefault();
    const g = currentGroup();
    const flat = g.tiles.flatMap(it => isFolder(it) ? it.tiles : [it]);
    if (RO()) {
      return showMenu(e.clientX, e.clientY, [
        { label: tr(`Otwórz wszystkie z tej grupy ({0})`, flat.length), action: () => openAll(flat), disabled: !groupVisible(g) || !flat.length },
        { label: tr('🔓 Odblokuj edycję'), action: () => setReadOnly(false) },
        { label: tr('Ustawienia'), action: openSettings }
      ]);
    }
    showMenu(e.clientX, e.clientY, [
      { label: tr('Dodaj stronę…'), action: () => openTileModal(null, null), disabled: !groupVisible(g) },
      { label: tr('🔒 Zablokuj układ (tylko do odczytu)'), action: () => setReadOnly(true) },
      { label: tr(`Otwórz wszystkie z tej grupy ({0})`, flat.length), action: () => openAll(flat), disabled: !groupVisible(g) || !flat.length },
      { label: tr('Nowa grupa…'), action: newGroup },
      { label: S().showSearch ? tr('Ukryj wyszukiwarkę') : tr('Pokaż wyszukiwarkę'), action: () => setSetting('showSearch', !S().showSearch) },
      '-',
      { label: tr('Importuj z zakładek…'), action: openBookmarks },
      { label: tr('Zmień tło…'), action: () => openSettings('bg') },
      { label: tr('✋ Ustaw kadr tła…'), action: startCrop, disabled: !PHOTO_BG.includes(effectiveBg().type) },
      { label: tr('Ustawienia'), action: openSettings }
    ]);
  });
}



/* ================= Notatnik i zadania ================= */

const P = () => data.pad;
let padTimer = null;

function togglePad(show) {
  const p = $('#pad-panel');
  const open = show ?? p.hidden;
  if (open && !$('#news-panel').hidden) toggleNews(false);
  if (open && !$('#nas-panel').hidden) toggleNas(false);
  p.hidden = !open;
  document.body.classList.toggle('news-open', open);
  if (open) {
    renderPad();
    setTimeout(() => (padTab() === 'notes' ? $('#pad-notes') : $('#pad-new')).focus(), 50);
  } else flushPad();
}

const padTab = () => document.querySelector('.pad-tab.active')?.dataset.tab || 'todo';

function setPadTab(t) {
  document.querySelectorAll('.pad-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.pad-body').forEach(b => { b.hidden = b.dataset.tab !== t; });
  try { localStorage.setItem('padTab', t); } catch {}
  (t === 'notes' ? $('#pad-notes') : $('#pad-new')).focus();
}

function updatePadButton() {
  const btn = $('#btn-pad');
  btn.hidden = !S().showPad;
  const left = P().todos.filter(t => !t.done).length;
  const c = $('#pad-count');
  c.hidden = !left;
  c.textContent = left > 99 ? '99+' : left;
  btn.title = left ? tr(`Notatnik i zadania – {0}`, left + ' ' + plural(left, 'zadanie do zrobienia', 'zadania do zrobienia', 'zadań do zrobienia')) : tr('Notatnik i zadania');
}

// soft = odświeżenie po zmianie z innej karty/komputera: nie przeszkadza w pisaniu
function renderPad(soft = false) {
  updatePadButton();
  if (!soft) dashRefresh('todo');
  if ($('#pad-panel').hidden) return;
  const notes = $('#pad-notes');
  if (!(soft && document.activeElement === notes) && notes.value !== P().notes) notes.value = P().notes;
  $('#pad-chars').textContent = P().notes.length ? tr(`{0} znaków`, P().notes.length) : '';
  if (soft && document.activeElement?.closest?.('#pad-list')) return;
  const list = $('#pad-list');
  list.innerHTML = '';
  const todos = P().todos;
  if (!todos.length) {
    const li = document.createElement('li');
    li.className = 'pad-empty';
    li.textContent = tr('Brak zadań. Wpisz pierwsze powyżej.');
    list.append(li);
  }
  for (const t of todos) {
    const li = document.createElement('li');
    li.className = 'pad-item' + (t.done ? ' done' : '');
    li.dataset.id = t.id;
    li.draggable = true;
    li.innerHTML = tr('<input type="checkbox"><span class="pad-text" title="Kliknij dwukrotnie, aby edytować"></span><button type="button" class="pad-del" title="Usuń">✕</button>');
    const cb = li.querySelector('input');
    cb.checked = !!t.done;
    cb.onchange = () => { t.done = cb.checked; t.doneAt = t.done ? Date.now() : null; save(); renderPad(); };
    const tx = li.querySelector('.pad-text');
    tx.textContent = t.text;
    tx.ondblclick = () => editTodo(li, t);
    li.querySelector('.pad-del').onclick = () => {
      P().todos = P().todos.filter(x => x !== t);
      save(); renderPad();
      toast(tr('Usunięto zadanie'), tr('Cofnij'), () => { P().todos.push(t); save(); renderPad(); });
    };
    li.addEventListener('dragstart', e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-pad', t.id); li.classList.add('dragging'); });
    li.addEventListener('dragend', () => { li.classList.remove('dragging'); commitPadOrder(); });
    list.append(li);
  }
  const left = todos.filter(t => !t.done).length;
  const done = todos.length - left;
  $('#pad-todo-n').textContent = left ? `(${left})` : '';
  $('#pad-left').textContent = todos.length ? tr('{0} do zrobienia · {1} wykonanych', left, done) : '';
  $('#pad-clear').hidden = !done;
}

function editTodo(li, t) {
  const tx = li.querySelector('.pad-text');
  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'pad-edit';
  inp.value = t.text;
  inp.maxLength = 300;
  tx.replaceWith(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = ok => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    if (ok && v && v !== t.text) { t.text = v; save(); }
    renderPad();
  };
  inp.onkeydown = e => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  };
  inp.onblur = () => finish(true);
}

function commitPadOrder() {
  const ids = [...document.querySelectorAll('#pad-list .pad-item')].map(li => li.dataset.id);
  const byId = new Map(P().todos.map(t => [t.id, t]));
  const next = ids.map(id => byId.get(id)).filter(Boolean);
  if (next.length === P().todos.length && next.some((t, i) => t !== P().todos[i])) { P().todos = next; save(); }
}

function flushPad() {
  if (!padTimer) return;
  clearTimeout(padTimer);
  padTimer = null;
  save();
  $('#pad-saved').textContent = tr('Zapisano');
}

function bindPad() {
  $('#btn-pad').onclick = () => togglePad();
  $('#pad-close').onclick = () => togglePad(false);
  document.querySelectorAll('.pad-tab').forEach(b => b.onclick = () => setPadTab(b.dataset.tab));
  try { const t = localStorage.getItem('padTab'); if (t === 'notes') setPadTab('notes'); } catch {}
  $('#pad-add').onsubmit = e => {
    e.preventDefault();
    const v = $('#pad-new').value.trim();
    if (!v) return;
    P().todos.push({ id: uid(), text: v, done: false, at: Date.now() });
    $('#pad-new').value = '';
    save();
    renderPad();
  };
  $('#pad-clear').onclick = () => {
    const removed = P().todos.filter(t => t.done);
    const before = P().todos.slice();
    P().todos = P().todos.filter(t => !t.done);
    save(); renderPad();
    toast(tr(`Usunięto {0} {1}`, removed.length, plural(removed.length, 'wykonane zadanie', 'wykonane zadania', 'wykonanych zadań')), tr('Cofnij'), () => { P().todos = before; save(); renderPad(); });
  };
  $('#pad-notes').addEventListener('input', () => {
    P().notes = $('#pad-notes').value;
    $('#pad-saved').textContent = tr('Zapisywanie…');
    $('#pad-chars').textContent = P().notes.length ? tr(`{0} znaków`, P().notes.length) : '';
    clearTimeout(padTimer);
    padTimer = setTimeout(flushPad, 600);
  });
  $('#pad-notes').addEventListener('blur', flushPad);
  window.addEventListener('beforeunload', flushPad);
  const list = $('#pad-list');
  list.addEventListener('dragover', e => {
    const dragging = list.querySelector('.pad-item.dragging');
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
    const over = e.target.closest('.pad-item');
    if (!over || over === dragging) return;
    const r = over.getBoundingClientRect();
    list.insertBefore(dragging, e.clientY > r.top + r.height / 2 ? over.nextSibling : over);
  });
  list.addEventListener('drop', e => { if (list.querySelector('.dragging')) { e.preventDefault(); e.stopPropagation(); } });
  updatePadButton();
}


/* ================= Pogoda: deszcz w najbliższych godzinach ================= */

function rainSoon(j) {
  const h = j.hourly, c = j.current;
  if (!h?.time || !c) return null;
  if (c.weather_code >= 51 && c.weather_code !== 45 && c.weather_code !== 48) return null; // już pada
  const start = Math.max(0, h.time.findLastIndex(t => t <= c.time));
  for (let i = start; i < Math.min(h.time.length, start + 4); i++) {
    const p = h.precipitation_probability?.[i] ?? 0, mm = h.precipitation?.[i] ?? 0;
    if (p >= 60 || mm >= 0.3) {
      const snow = [71, 73, 75, 77, 85, 86].includes(h.weather_code[i]);
      const what = snow ? tr('śnieg') : tr('deszcz');
      const when = i === start ? tr('w ciągu godziny') : tr(`około {0}`, h.time[i].slice(11, 16));
      return { text: `${what[0].toUpperCase() + what.slice(1)} ${when}${p ? ` (${p}%)` : ''}`, at: h.time[i] };
    }
  }
  return null;
}

/* ================= Kursy walut (NBP) ================= */

const RATE_CODES = [['EUR', '€'], ['USD', '$'], ['CHF', 'CHF'], ['GBP', '£'], ['CZK', 'Kč'], ['NOK', 'NOK'], ['SEK', 'SEK'], ['UAH', '₴'], ['JPY', '¥']];
const CURRENCY_EN = { EUR: 'Euro', USD: 'US dollar', CHF: 'Swiss franc', GBP: 'British pound', CZK: 'Czech koruna', NOK: 'Norwegian krone', SEK: 'Swedish krona', UAH: 'Ukrainian hryvnia', JPY: 'Japanese yen' };
const fmtPl = (n, d = 4) => n.toLocaleString(LOCALE(), { minimumFractionDigits: d, maximumFractionDigits: d });

async function loadRates(force = false) {
  const box = $('#rates');
  const s = S();
  if (!s.ratesOn && !dashHas('rates')) { box.hidden = true; return; }
  let cache = (await chrome.storage.local.get('ratesCache')).ratesCache;
  if (force || !cache || Date.now() - cache.at > 3 * 3600 * 1000) {
    try {
      const [t, g] = await Promise.all([
        fetch('https://api.nbp.pl/api/exchangerates/tables/A/last/2/?format=json').then(r => r.ok ? r.json() : Promise.reject(r.status)),
        fetch('https://api.nbp.pl/api/cenyzlota/last/2/?format=json').then(r => r.ok ? r.json() : null).catch(() => null)
      ]);
      cache = { at: Date.now(), tables: t, gold: g };
      await chrome.storage.local.set({ ratesCache: cache });
    } catch {
      if (!cache) { box.hidden = true; return; }
    }
  }
  renderRates(cache);
}

function rateItems(cache) {
  const s = S();
  const [prev, cur] = cache.tables.length > 1 ? cache.tables : [null, cache.tables[0]];
  const items = [];
  const arrow = (a, b) => (b == null || a === b) ? '' : a > b ? '▲' : '▼';
  for (const [code, sym] of RATE_CODES) {
    if (!(s.rates || []).includes(code)) continue;
    const r = cur.rates.find(x => x.code === code);
    if (!r) continue;
    const p = prev?.rates.find(x => x.code === code)?.mid;
    items.push({ sym, val: r.mid, d: code === 'JPY' ? 4 : 2, arrow: arrow(r.mid, p), tip: tr(`{0} ({1}): {2} zł{3}`, lang() === 'pl' ? r.currency : (CURRENCY_EN[code] || r.currency), code, fmtPl(r.mid), p ? tr(', poprzednio {0} zł', fmtPl(p)) : '') });
  }
  if (s.ratesGold && cache.gold?.length) {
    const g = cache.gold.at(-1), gp = cache.gold.length > 1 ? cache.gold[0].cena : null;
    items.push({ sym: 'Au', val: g.cena, d: 0, arrow: arrow(g.cena, gp), tip: tr(`Złoto: {0} zł za gram ({1})`, fmtPl(g.cena, 2), g.data) });
  }
  return { items, cur };
}

function renderRates(cache) {
  const box = $('#rates');
  const { items, cur } = rateItems(cache);
  dashRefresh('rates');
  box.innerHTML = '';
  for (const it of items) {
    const el = document.createElement('span');
    el.className = 'rate';
    el.title = it.tip;
    el.innerHTML = '<b></b> <span></span><i></i>';
    el.querySelector('b').textContent = it.sym;
    el.querySelector('span').textContent = fmtPl(it.val, it.d);
    const a = el.querySelector('i');
    a.textContent = it.arrow;
    a.className = it.arrow === '▲' ? 'up' : it.arrow === '▼' ? 'down' : '';
    box.append(el);
  }
  box.title = tr(`Średnie kursy NBP z {0} (tabela {1})`, cur.effectiveDate, cur.no);
  box.hidden = !items.length || !S().ratesOn;
  const info = $('#s-rates-info');
  if (info) info.textContent = tr(`Tabela NBP {0} z {1}`, cur.no, cur.effectiveDate);
}

function renderRatePicks() {
  const box = $('#s-rates');
  box.innerHTML = '';
  const s = S();
  const pick = (code, label, on, set) => {
    const l = document.createElement('label');
    l.className = 'rate-pick' + (on ? ' on' : '');
    l.innerHTML = '<input type="checkbox"><span></span>';
    l.querySelector('span').textContent = label;
    const cb = l.querySelector('input');
    cb.checked = on;
    cb.onchange = () => { set(cb.checked); l.classList.toggle('on', cb.checked); save(); loadRates(); };
    box.append(l);
  };
  for (const [code] of RATE_CODES) pick(code, code, (s.rates || []).includes(code), on => {
    const set = new Set(S().rates || []);
    on ? set.add(code) : set.delete(code);
    S().rates = RATE_CODES.map(x => x[0]).filter(c => set.has(c));
  });
  pick('XAU', tr('Złoto'), !!s.ratesGold, on => { S().ratesGold = on; });
}

/* ================= Odliczanie ================= */

const DAY_MS = 864e5;
function cdTarget(c, today) {
  let d = new Date(c.date + 'T00:00');
  if (c.yearly) {
    d.setFullYear(today.getFullYear());
    if (d < today) d.setFullYear(today.getFullYear() + 1);
  }
  return d;
}

function renderCountdowns() {
  const box = $('#countdowns');
  const s = S();
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const list = (s.countdowns || [])
    .map(c => ({ c, d: cdTarget(c, today) }))
    .map(x => ({ ...x, days: Math.round((x.d - today) / DAY_MS) }))
    .filter(x => x.days >= 0)
    .sort((a, b) => a.days - b.days);
  box.innerHTML = '';
  for (const { c, d, days } of list) {
    const el = document.createElement('span');
    el.className = 'cd' + (days === 0 ? ' today' : days <= 7 ? ' soon' : '');
    el.title = d.toLocaleDateString(LOCALE(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    el.innerHTML = '<b></b><span></span>';
    el.querySelector('b').textContent = c.name;
    el.querySelector('span').textContent = days === 0 ? tr('dziś!') : days === 1 ? tr('jutro') : tr('za {0} dni', days);
    box.append(el);
  }
  box.hidden = s.countdownOn === false || !list.length || s.layout === 'dashboard';
  dashRefresh(['countdown', 'calendar']);
}

function renderCdList() {
  const box = $('#cd-list');
  box.innerHTML = '';
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (const c of S().countdowns || []) {
    const row = document.createElement('div');
    row.className = 'set-row cd-row';
    const d = cdTarget(c, today);
    const days = Math.round((d - today) / DAY_MS);
    row.innerHTML = tr('<div class="set-text"><div class="set-name"></div><div class="set-desc"></div></div><div class="set-ctl"><button type="button" class="btn ghost">Usuń</button></div>');
    row.querySelector('.set-name').textContent = c.name;
    row.querySelector('.set-desc').textContent = `${new Date(c.date + 'T00:00').toLocaleDateString(LOCALE())}${c.yearly ? tr(' · co roku') : ''} · ${days < 0 ? tr('minęło') : days === 0 ? tr('dziś') : tr('za {0} dni', days)}`;
    row.querySelector('button').onclick = () => {
      S().countdowns = S().countdowns.filter(x => x !== c);
      save(); renderCdList(); renderCountdowns();
    };
    box.append(row);
  }
}

/* ================= Efekt 3D kafelków ================= */

function bindTilt() {
  const grid = document.querySelector('main');
  let raf = 0;
  grid.addEventListener('mousemove', e => {
    if (S().tileHover !== 'tilt') return;
    const tile = e.target.closest('.tile');
    if (!tile || dragId) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const r = tile.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      tile.style.setProperty('--ry', ((x - .5) * 16).toFixed(2) + 'deg');
      tile.style.setProperty('--rx', ((.5 - y) * 16).toFixed(2) + 'deg');
      tile.style.setProperty('--mx', (x * 100).toFixed(1) + '%');
      tile.style.setProperty('--my', (y * 100).toFixed(1) + '%');
    });
  });
  grid.addEventListener('mouseout', e => {
    const tile = e.target.closest?.('.tile');
    if (tile && !tile.contains(e.relatedTarget)) ['--rx', '--ry', '--mx', '--my'].forEach(v => tile.style.removeProperty(v));
  });
}

/* ================= Import z innej strony startowej (plik eksportu) ================= */

// replace = zastąp obecne grupy (kreator), inaczej dopisz na końcu
async function importDialJson(json, replace) {
  const { groups, tiles } = dialToGroups(json);
  if (!tiles) { toast(tr('W pliku nie ma żadnych stron')); return false; }
  if (replace) data.groups = groups;
  else data.groups.push(...groups);
  data.activeGroup = groups[0].id;
  await save();
  applySettings();
  render();
  downloadImportedImages();
  toast(tr('Zaimportowano: {0} {1} w {2} {3}', tiles, plural(tiles, 'kafelek', 'kafelki', 'kafelków'), groups.length, plural(groups.length, 'grupie', 'grupach', 'grupach')));
  return true;
}

async function readJsonFile(file) {
  try { return JSON.parse(await file.text()); } catch { return null; }
}

/* ================= Google Drive ================= */

async function buildBackupJson() {
  const st = await chrome.storage.local.get(['bgImage']);
  return JSON.stringify({ app: 'moja-karta', version: 2, exported: new Date().toISOString(), data, bgImage: st.bgImage || null, extras: await collectExtras() });
}

const driveErr = e => {
  const m = e?.message || String(e);
  if (m === 'reconnect') return tr('połącz ponownie z Google Drive');
  if (m === 'not-configured') return tr('funkcja nie jest skonfigurowana');
  if (/access_denied|did not approve|canceled|cancelled|closed/i.test(m)) return tr('logowanie anulowane');
  return m;
};

async function renderDrive() {
  if (!$('#drive-card')) return;
  const ok = driveConfigured();
  const st = await driveState();
  const on = ok && !!st.connected;
  $('#drive-setup').hidden = ok;
  $('#drive-redirect').textContent = driveRedirectUrl();
  $('#drive-connect').hidden = on || !ok;
  $('#drive-connect').disabled = !ok;
  $('#drive-disconnect').hidden = !on;
  document.querySelectorAll('#drive-card .drive-on').forEach(r => { r.hidden = !on; });
  $('#drive-auto').checked = st.auto !== false;
  let s;
  if (!ok) s = tr('Niedostępne w tej wersji dodatku.');
  else if (!on) s = tr('Kopie zapasowe w folderze na Twoim Dysku Google – dostępne z każdego komputera.');
  else if (st.error) s = '⚠ ' + driveErr({ message: st.error });
  else if (st.last) s = tr('Połączono · ostatnia kopia: {0} ({1} MB)', new Date(st.last).toLocaleString(LOCALE()), ((st.size || 0) / 1048576).toFixed(1));
  else s = tr('Połączono · jeszcze nie wysłano kopii');
  $('#drive-status').textContent = s;
  const w = document.querySelector('.wiz-option[data-src="drive"]');
  if (w) w.hidden = !ok;
}

async function openDriveRestore(fromWizard = false) {
  try {
    const files = await driveList(true);
    if (fromWizard) {
      if (!files.length) return wizMsg(tr('Na Twoim Dysku nie ma jeszcze kopii Mojej Karty.'));
      const json = await driveDownload(files[0].id);
      return restoreBackupJson(json, false);
    }
    const box = $('#drive-list');
    box.innerHTML = '';
    if (!files.length) {
      box.innerHTML = `<div class="set-desc">${tr('Na Twoim Dysku nie ma jeszcze kopii Mojej Karty.')}</div>`;
    }
    for (const f of files) {
      const row = document.createElement('div');
      row.className = 'dup-row drive-row';
      row.innerHTML = '<div class="drive-file"><b></b><small></small></div><button type="button" class="btn small-btn"></button>';
      row.querySelector('b').textContent = f.name;
      row.querySelector('small').textContent = `${new Date(f.modifiedTime || f.createdTime).toLocaleString(LOCALE())} · ${(Number(f.size || 0) / 1048576).toFixed(1)} MB`;
      const b = row.querySelector('button');
      b.textContent = tr('Przywróć');
      b.onclick = async () => {
        b.disabled = true;
        try { await restoreBackupJson(await driveDownload(f.id)); } catch (e) { toast('⚠ ' + driveErr(e)); }
        b.disabled = false;
      };
      box.append(row);
    }
    openModal('#drive-modal');
  } catch (e) {
    if (fromWizard) wizMsg('⚠ ' + driveErr(e));
    else toast('⚠ ' + driveErr(e));
  }
}

function bindImportsAndDrive() {
  $('#s-dialimp').onclick = () => $('#s-dialimp-file').click();
  $('#s-dialimp-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const json = await readJsonFile(f);
    if (!json || !isDialExport(json)) return toast(tr('To nie jest obsługiwany plik eksportu kafelków'));
    importDialJson(json, false);
  };
  $('#drive-connect').onclick = async () => {
    try { await driveConnect(); toast(tr('Połączono z Google Drive')); } catch (e) { toast('⚠ ' + driveErr(e)); }
    renderDrive();
  };
  $('#drive-disconnect').onclick = async () => { await driveDisconnect(); renderDrive(); toast(tr('Rozłączono z Google Drive')); };
  $('#drive-auto').onchange = async e => {
    const st = await driveState();
    await chrome.storage.local.set({ drive: { ...st, auto: e.target.checked } });
  };
  $('#drive-now').onclick = async () => {
    const b = $('#drive-now');
    b.disabled = true;
    toast(tr('Wysyłam kopię na Google Drive…'));
    try {
      const r = await driveUpload(await buildBackupJson(), true);
      toast(tr('☁️ Kopia na Google Drive ({0} MB)', (r.size / 1048576).toFixed(1)));
    } catch (e) { toast('⚠ ' + driveErr(e)); }
    b.disabled = false;
    renderDrive();
  };
  $('#drive-restore').onclick = () => openDriveRestore(false);
  $('#about-wizard').onclick = () => { closeModals(); openWizard(1); };
  $('#support-nav').onclick = e => {
    e.preventDefault();
    openSettings('about');
    setTimeout(() => $('.support-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };
  renderDrive();
  bindWizard();
  const resume = Number(sessionStorage.getItem('wizStep'));
  sessionStorage.removeItem('wizStep');
  if (resume || S().onboarded === false) setTimeout(() => openWizard(resume || 1), 50);
}

/* ================= Kreator pierwszego uruchomienia ================= */

let wizStep = 1;

function wizMsg(text, ok) {
  const m = $('#wiz-msg');
  m.textContent = text || '';
  m.classList.toggle('ok', !!ok);
}

function wizSync() {
  document.querySelectorAll('.wiz-lang .wiz-choice').forEach(b => b.classList.toggle('picked', b.dataset.lang === lang()));
  document.querySelectorAll('.wiz-layout .wiz-choice').forEach(b => b.classList.toggle('picked', b.dataset.layout === (S().layout || 'modern')));
}

function openWizard(step = 1) {
  hideMenu();
  $('#wizard').hidden = false;
  wizGo(step);
}

var wizDashUi = null;
const wizLast = () => (S().layout === 'dashboard' ? 4 : 3);
function wizGo(step) {
  wizStep = Math.max(1, Math.min(wizLast(), step));
  document.querySelectorAll('.wiz-dash-only').forEach(x => { x.hidden = S().layout !== 'dashboard'; });
  if (wizStep === 4) wizDashUi = renderDashWiz($('#wiz-dash'), { inWizard: true });
  document.querySelectorAll('.wiz-step').forEach(s => { s.hidden = Number(s.dataset.step) !== wizStep; });
  document.querySelectorAll('.wiz-steps span').forEach(s => s.classList.toggle('on', Number(s.dataset.step) <= wizStep));
  $('#wiz-back').hidden = wizStep === 1;
  $('#wiz-next').textContent = wizStep === wizLast() ? tr('Gotowe') : tr('Dalej');
  if (wizStep === 2) renderThemes($('#wiz-themes'), true);
  wizMsg('');
  wizSync();
  renderDrive();
}

async function wizFinish() {
  if (wizStep === 4 && wizDashUi && S().layout === 'dashboard') { wizDashUi.apply(true); wizDashUi = null; }
  S().onboarded = true;
  await save();
  $('#wizard').hidden = true;
}

function bindWizard() {
  $('#wiz-skip').onclick = wizFinish;
  $('#wiz-back').onclick = () => wizGo(wizStep - 1);
  $('#wiz-next').onclick = () => (wizStep === wizLast() ? wizFinish() : wizGo(wizStep + 1));
  document.querySelectorAll('.wiz-lang .wiz-choice').forEach(b => b.onclick = async () => {
    const l = b.dataset.lang;
    if (l === lang()) { wizSync(); return; }
    S().lang = l;
    storePref(l);
    await save();
    sessionStorage.setItem('wizStep', '2'); // po przeładowaniu w nowym języku – krok 2
    location.reload();
  });
  document.querySelectorAll('.wiz-layout .wiz-choice').forEach(b => b.onclick = () => {
    S().layout = b.dataset.layout;
    if (b.dataset.layout === 'classic' && S().bgType === 'gradient') S().bgType = 'wood';
    if (b.dataset.layout !== 'classic' && S().bgType === 'wood') S().bgType = 'gradient';
    document.querySelectorAll('.wiz-dash-only').forEach(x => { x.hidden = S().layout !== 'dashboard'; });
    applySettings();
    save();
    render();
    wizSync();
  });
  let pending = null;
  document.querySelectorAll('.wiz-option').forEach(b => b.onclick = async () => {
    wizMsg('');
    const src = b.dataset.src;
    if (src === 'keep') return S().layout === 'dashboard' ? wizGo(4) : wizFinish();
    if (src === 'bookmarks') { await wizFinish(); return openBookmarks(); }
    if (src === 'drive') { wizMsg(tr('Łączę z Google Drive…'), true); return openDriveRestore(true); }
    pending = src;
    $('#wiz-file').click();
  });
  $('#wiz-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const json = await readJsonFile(f);
    if (!json) return wizMsg('⚠ ' + tr('Nie udało się odczytać pliku'));
    if (isDialExport(json)) {
      if (await importDialJson(json, true)) { wizMsg(tr('✓ Zaimportowano strony. Kliknij „Dalej”.'), true); }
      return;
    }
    if (pending === 'dialimp') return wizMsg('⚠ ' + tr('To nie jest obsługiwany plik eksportu kafelków'));
    await restoreBackupJson(json, false);
  };
}

/* ================= Mój serwer (serwer domowy w Dockerze) ================= */
// Adres i klucz są w chrome.storage.local pod „nas” – nie synchronizują się i nie trafiają do kopii.
var nasConf = null;          // { url, key, downloads }
var nasData = null;          // ostatnia odpowiedź /api/status
var nasErr = '';
var nasTimer = null;
var nasBusy = false;

const nasReady = () => !!(nasConf?.url && nasConf?.key);
const nasBase = () => nasConf.url.trim().replace(/\/+$/, '');

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return v.toLocaleString(LOCALE(), { maximumFractionDigits: v < 10 && i > 1 ? 1 : 0 }) + ' ' + u[i];
}
const fmtUptime = s => {
  if (!Number.isFinite(s)) return '';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
};

async function nasFetch(pathname, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || 12000);
  try {
    const r = await fetch(nasBase() + pathname, {
      method: opts.method || 'GET', signal: ctl.signal, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + nasConf.key.trim(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const j = await r.json().catch(() => null);
    if (r.status === 401) throw new Error(tr('Zły klucz dostępu'));
    if (!r.ok) throw new Error(j?.error || 'HTTP ' + r.status);
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(tr('Serwer nie odpowiada'));
    if (e instanceof TypeError) throw new Error(tr('Nie można połączyć się z serwerem – sprawdź adres i czy kontener działa'));
    throw e;
  } finally { clearTimeout(timer); }
}

// problemy, które warto zauważyć: liczba na przycisku 🖥
function nasProblems(d) {
  if (!d) return [];
  const out = [];
  for (const s of d.services || []) if (s.up === false) out.push(tr('Usługa nie działa: {0}', s.name));
  for (const c of d.docker?.containers || []) {
    if (c.health === 'unhealthy') out.push(tr('Kontener ma problem: {0}', c.name));
    else if (c.state === 'restarting' || c.state === 'dead') out.push(tr('Kontener ma problem: {0}', c.name));
  }
  for (const k of d.dsm?.disks || []) if (!k.ok) out.push(tr('Dysk wymaga uwagi: {0}', k.name));
  for (const v of d.dsm?.volumes || []) if (!v.ok) out.push(tr('Wolumen wymaga uwagi: {0}', v.name));
  for (const v of nasVolumes(d)) if (v.total && v.used / v.total >= 0.9) out.push(tr('Mało miejsca: {0}', v.name));
  if (d.dsm?.tempWarn) out.push(tr('Za wysoka temperatura serwera'));
  return out;
}
const nasVolumes = d => (d?.dsm?.volumes?.length ? d.dsm.volumes : (d?.system?.volumes || []).filter(v => !v.error));

function updateNasButton() {
  const btn = $('#btn-nas');
  btn.hidden = !S().showNas;
  const c = $('#nas-count');
  const probs = nasProblems(nasData);
  const bad = !!nasErr && nasReady();
  c.hidden = !(probs.length || bad);
  c.textContent = bad ? '!' : probs.length > 9 ? '9+' : probs.length;
  btn.title = bad ? tr('Mój serwer – brak połączenia')
    : probs.length ? tr('Mój serwer') + ' – ' + probs.join(', ') : tr('Mój serwer');
}

async function refreshNas(force = false) {
  if ((!S().showNas && !dashUsesServer()) || !nasReady() || nasBusy) { updateNasButton(); renderNas(); return; }
  if (!force && document.hidden) return;
  nasBusy = true;
  $('#nas-refresh')?.classList.add('spin');
  try {
    nasData = await nasFetch('/api/status');
    nasErr = '';
    { const m = nasData.system?.mem; pushHist('nas', { cpu: nasData.system?.cpu ?? null, mem: m?.total ? m.used * 100 / m.total : null }); }
    const dl = !!(nasData.downloads && !nasData.downloads.error);
    if (dl !== !!nasConf.downloads) { nasConf.downloads = dl; chrome.storage.local.set({ nas: nasConf }); }
  } catch (e) {
    nasErr = e.message || String(e);
  } finally {
    nasBusy = false;
    $('#nas-refresh')?.classList.remove('spin');
  }
  updateNasButton();
  renderNas();
  dashRefresh(['server', 'docker', 'services', 'downloads']);
}

function scheduleNas() {
  clearInterval(nasTimer);
  if ((!S().showNas && !dashUsesServer()) || !nasReady()) return;
  const open = !$('#nas-panel').hidden;
  nasTimer = setInterval(() => refreshNas(), open ? 15000 : 60000);
}

function toggleNas(show) {
  const p = $('#nas-panel');
  const open = show ?? p.hidden;
  if (open && !$('#news-panel').hidden) toggleNews(false);
  if (open && !$('#pad-panel').hidden) togglePad(false);
  p.hidden = !open;
  document.body.classList.toggle('news-open', open || !$('#news-panel').hidden || !$('#pad-panel').hidden);
  if (open) { renderNas(); refreshNas(true); }
  scheduleNas();
}

function nasBar(label, used, total, extra) {
  const row = mk('div', 'nas-meter');
  const pct = total ? Math.min(100, Math.round(100 * used / total)) : (Number.isFinite(used) ? used : 0);
  const head = mk('div', 'nas-meter-head');
  head.append(mk('span', '', label), mk('span', 'nas-dim', extra ?? pct + '%'));
  const bar = mk('div', 'nas-bar');
  const fill = mk('i');
  fill.style.width = pct + '%';
  if (pct >= 90) fill.classList.add('bad'); else if (pct >= 75) fill.classList.add('warn');
  bar.append(fill);
  row.append(head, bar);
  return row;
}
function nasSection(title, count) {
  const sec = mk('section', 'nas-sec');
  const h = mk('h3', '', title);
  if (count) h.append(mk('span', 'nas-dim', ' ' + count));
  sec.append(h);
  return sec;
}
const DL_STATUS = () => ({
  downloading: tr('pobieranie'), paused: tr('wstrzymane'), waiting: tr('w kolejce'), done: tr('gotowe'),
  seeding: tr('udostępnianie'), checking: tr('sprawdzanie'), error: tr('błąd')
});

function renderNas() {
  const body = $('#nas-body');
  if (!body || $('#nas-panel').hidden) return;
  body.textContent = '';
  if (!nasReady()) {
    const box = mk('div', 'nas-empty');
    box.append(mk('p', '', tr('Podłącz swój serwer domowy, a zobaczysz tu stan serwera NAS, kontenery Dockera, domowe usługi i pobieranie.')));
    const b = mk('button', 'btn primary', tr('Ustaw serwer'));
    b.type = 'button';
    b.onclick = openNasSettings;
    box.append(b);
    body.append(box);
    return;
  }
  if (nasErr) {
    const box = mk('div', 'nas-error');
    box.append(mk('b', '', tr('Brak połączenia z serwerem')), mk('p', '', nasErr));
    const b = mk('button', 'btn', tr('Spróbuj ponownie'));
    b.type = 'button';
    b.onclick = () => refreshNas(true);
    box.append(b);
    body.append(box);
  }
  const d = nasData;
  if (!d) { if (!nasErr) body.append(mk('p', 'nas-dim nas-pad', tr('Łączę z serwerem…'))); return; }
  $('#nas-title').textContent = '🖥 ' + (d.name || tr('Mój serwer'));

  const probs = nasProblems(d);
  if (probs.length) {
    const ul = mk('ul', 'nas-probs');
    for (const p of probs) ul.append(mk('li', '', p));
    body.append(ul);
  }

  const parts = [nasSecServer(d), nasSecDocker(d), nasSecServices(d), nasSecDownloads(d)].filter(Boolean);
  body.append(...parts);
  const foot = mk('p', 'nas-dim nas-foot', tr('Zaktualizowano {0}', new Date(d.time || Date.now()).toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })));
  body.append(foot);
}

async function nasDocker(c, action, btn) {
  btn.disabled = true;
  try {
    await nasFetch(`/api/docker/${c.id}/${action}`, { method: 'POST', timeout: 30000 });
    toast({ start: tr('Uruchomiono: {0}', c.name), stop: tr('Zatrzymano: {0}', c.name), restart: tr('Uruchomiono ponownie: {0}', c.name) }[action]);
    setTimeout(() => refreshNas(true), 800);
  } catch (e) { toast(e.message); btn.disabled = false; }
}

function openNasSettings() {
  openSettings('widgets');
  setTimeout(() => $('#nas-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
}

function fillNasSettings() {
  $('#s-showNas').checked = !!S().showNas;
  $('#s-nas-url').value = nasConf?.url || '';
  $('#s-nas-key').value = nasConf?.key || '';
  const st = $('#s-nas-status');
  st.classList.remove('ok', 'bad');
  if (!nasReady()) st.textContent = tr('Wpisz adres i klucz serwera, potem kliknij „Połącz”.');
  else if (nasErr) { st.textContent = nasErr; st.classList.add('bad'); }
  else if (nasData) { st.textContent = tr('Połączono: {0}', nasData.name || nasBase()); st.classList.add('ok'); }
  else st.textContent = nasBase();
}

async function bindNas() {
  nasConf = (await chrome.storage.local.get('nas')).nas || null;
  $('#btn-nas').onclick = () => toggleNas();
  $('#nas-close').onclick = () => toggleNas(false);
  $('#nas-refresh').onclick = () => refreshNas(true);
  $('#nas-settings').onclick = openNasSettings;
  $('#s-showNas').onchange = e => {
    setSetting('showNas', e.target.checked);
    if (!e.target.checked) toggleNas(false);
    else refreshNas(true);
    scheduleNas();
  };
  $('#s-nas-test').onclick = async () => {
    let url = $('#s-nas-url').value.trim();
    const key = $('#s-nas-key').value.trim();
    if (url && !/^https?:\/\//i.test(url)) url = 'http://' + url;
    if (url && !/:\d+(\/|$)/.test(url.replace(/^https?:\/\//i, '')) ) url = url.replace(/\/+$/, '') + ':8787';
    $('#s-nas-url').value = url;
    if (!url || !key) { fillNasSettings(); return; }
    nasConf = { ...(nasConf || {}), url, key };
    await chrome.storage.local.set({ nas: nasConf });
    if (!S().showNas) { setSetting('showNas', true); $('#s-showNas').checked = true; }
    const b = $('#s-nas-test');
    b.disabled = true;
    $('#s-nas-status').textContent = tr('Łączę z serwerem…');
    nasData = null;
    await refreshNas(true);
    b.disabled = false;
    fillNasSettings();
    scheduleNas();
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S().showNas && nasReady()) refreshNas(); });
  updateNasButton();
  if ((S().showNas || dashUsesServer()) && nasReady()) { refreshNas(true); scheduleNas(); }
}

/* ---------- części panelu serwera (też jako widżety pulpitu) ---------- */
function nasSecServer(d, opts = {}) {
  const sys = d.system || {};
  const s1 = nasSection(tr('Serwer'));
  const facts = mk('div', 'nas-facts');
  const fact = (k, v) => { if (v == null || v === '') return; const f = mk('div'); f.append(mk('span', 'nas-dim', k), mk('b', '', v)); facts.append(f); };
  fact(tr('Temperatura'), Number.isFinite(d.dsm?.temp) ? d.dsm.temp + ' °C' : null);
  fact(tr('Czas pracy'), fmtUptime(sys.uptime ?? d.dsm?.uptime));
  fact(tr('Model'), d.dsm?.model);
  if (facts.children.length) s1.append(facts);
  if (Number.isFinite(sys.cpu)) s1.append(nasBar(tr('Procesor'), sys.cpu, 0));
  if (sys.mem?.total) s1.append(nasBar(tr('Pamięć'), sys.mem.used, sys.mem.total, `${fmtBytes(sys.mem.used)} / ${fmtBytes(sys.mem.total)}`));
  for (const v of nasVolumes(d)) {
    s1.append(nasBar(tr('Dysk {0}', v.name), v.used, v.total, tr('{0} wolne z {1}', fmtBytes(v.total - v.used), fmtBytes(v.total))));
  }
  if (d.dsm?.disks?.length) {
    const ul = mk('ul', 'nas-list');
    for (const k of d.dsm.disks) {
      const li = mk('li');
      li.append(mk('i', 'dot ' + (k.ok ? 'ok' : 'bad')), mk('span', 'nas-name', k.name + (k.model ? ' · ' + k.model : '')),
        mk('span', 'nas-dim', [Number.isFinite(k.temp) ? k.temp + ' °C' : '', k.ok ? tr('dobry') : tr('wymaga uwagi')].filter(Boolean).join(' · ')));
      ul.append(li);
    }
    s1.append(ul);
  }
  if (d.dsm?.error || d.dsm?.storageError) s1.append(mk('p', 'nas-dim nas-note', 'DSM: ' + (d.dsm.error || d.dsm.storageError).replace(/^DSM: /, '')));
  return s1;
}

function nasSecDocker(d, opts = {}) {
  if (!d.docker) return null;
  {
    const list = d.docker.containers || [];
    const running = list.filter(c => c.state === 'running').length;
    const s2 = nasSection(tr('Kontenery'), list.length ? tr('{0} z {1} działa', running, list.length) : '');
    if (d.docker.error) s2.append(mk('p', 'nas-dim nas-note', d.docker.error));
    const ul = mk('ul', 'nas-list');
    const host = (() => { try { return new URL(nasBase()).hostname; } catch { return ''; } })();
    for (const c of list) {
      const li = mk('li');
      const cls = c.health === 'unhealthy' || c.state === 'restarting' || c.state === 'dead' ? 'bad' : c.state === 'running' ? 'ok' : 'off';
      li.append(mk('i', 'dot ' + cls));
      const name = c.ports?.length && c.state === 'running' && host ? mk('a', 'nas-name', c.name) : mk('span', 'nas-name', c.name);
      if (name.tagName === 'A') { name.href = `http://${host}:${c.ports[0]}`; name.target = '_blank'; name.rel = 'noopener'; name.title = name.href; }
      li.append(name, mk('span', 'nas-dim nas-status', c.status || c.state));
      if (d.docker.control) {
        const acts = mk('span', 'nas-acts');
        const act = (sym, title, action) => {
          const b = mk('button', 'icon-btn mini', sym);
          b.type = 'button'; b.title = title;
          b.onclick = () => nasDocker(c, action, b);
          acts.append(b);
        };
        if (c.state === 'running') { act('⟳', tr('Uruchom ponownie'), 'restart'); if (!c.self) act('■', tr('Zatrzymaj'), 'stop'); }
        else act('▶', tr('Uruchom'), 'start');
        li.append(acts);
      }
      ul.append(li);
    }
    s2.append(ul);
    return s2;
  }
}

function nasSecServices(d, opts = {}) {
  if (!d.services?.length) return null;
  {
    const up = d.services.filter(s => s.up).length;
    const s3 = nasSection(tr('Usługi'), tr('{0} z {1} działa', up, d.services.length));
    const ul = mk('ul', 'nas-list');
    for (const s of d.services) {
      const li = mk('li');
      const a = mk('a', 'nas-name', s.name);
      a.href = s.url; a.target = '_blank'; a.rel = 'noopener'; a.title = s.url;
      li.append(mk('i', 'dot ' + (s.up == null ? 'off' : s.up ? 'ok' : 'bad')), a,
        mk('span', 'nas-dim', s.up == null ? tr('sprawdzanie') : s.up ? (s.ms != null ? s.ms + ' ms' : '') : (s.code ? 'HTTP ' + s.code : tr('nie odpowiada'))));
      ul.append(li);
    }
    s3.append(ul);
    return s3;
  }
}

function nasSecDownloads(d, opts = {}) {
  if (!d.downloads) return null;
  {
    const dl = d.downloads;
    const src = dl.source === 'qbit' ? 'qBittorrent' : 'Download Station';
    const s4 = nasSection(tr('Pobieranie'), src);
    const f = mk('form', 'nas-add');
    const inp = mk('input');
    inp.type = 'text'; inp.placeholder = tr('Wklej link albo magnet i naciśnij Enter'); inp.autocomplete = 'off';
    const go = mk('button', 'btn primary', tr('Dodaj'));
    go.type = 'submit';
    f.append(inp, go);
    f.onsubmit = async ev => {
      ev.preventDefault();
      const url = inp.value.trim();
      if (!url) return;
      go.disabled = true;
      try { await nasFetch('/api/downloads', { method: 'POST', body: { url } }); inp.value = ''; toast(tr('Dodano do pobierania')); refreshNas(true); }
      catch (e) { toast(e.message); }
      finally { go.disabled = false; }
    };
    s4.append(f);
    if (dl.error) s4.append(mk('p', 'nas-dim nas-note', dl.error));
    const ul = mk('ul', 'nas-list nas-dl');
    const L = DL_STATUS();
    for (const t of dl.tasks || []) {
      const li = mk('li');
      const pct = t.size ? Math.min(100, Math.floor(100 * t.done / t.size)) : 0;
      const top = mk('div', 'nas-dl-top');
      top.append(mk('span', 'nas-name', t.name));
      top.title = t.name;
      const info = [L[t.status] || t.status, t.size ? pct + '%' : '', t.status === 'downloading' && t.speed ? fmtBytes(t.speed) + '/s' : '', t.size ? fmtBytes(t.size) : ''].filter(Boolean).join(' · ');
      const bar = mk('div', 'nas-bar');
      const fill = mk('i');
      fill.style.width = pct + '%';
      if (t.status === 'error') fill.classList.add('bad');
      bar.append(fill);
      li.append(top, bar, mk('div', 'nas-dim', info));
      ul.append(li);
    }
    if (!dl.error && !(dl.tasks || []).length) ul.append(mk('li', 'nas-dim', tr('Nic się teraz nie pobiera')));
    s4.append(ul);
    return s4;
  }
}

/* ================= Układ „Pulpit” (dashboard) ================= */
// Każda grupa ma własny pulpit: g.dash = { sections: [{ id, name, collapsed }], items: [...] }
// element: { id, t: 'tile', ref: id kafelka, w, h, s: id sekcji } albo { id, t: 'w', kind, w, h, s, o: {} }
// Kolejność elementów = kolejność w tablicy; siatka układa je sama (grid-auto-flow: dense).
var dashEdit = false;
var dashPendingSection = null;
var dashCal = null;                 // miesiąc pokazany w kalendarzu { y, m }
var dashTimer = null;
var DASH_CELL = { s: 86, m: 106, l: 132 };
var DASH_GAP = 14;
var isDash = () => S().layout === 'dashboard';

// rodzaje widżetów; server: dane z serwera domowego (Mój serwer)
var WIDGETS = {
  clock:     { icon: '🕒', name: () => tr('Zegar'), def: [2, 1], min: [1, 1] },
  weather:   { icon: '🌤️', name: () => tr('Pogoda'), def: [2, 2], min: [1, 1] },
  calendar:  { icon: '📅', name: () => tr('Kalendarz'), def: [2, 2], min: [2, 2] },
  todo:      { icon: '✅', name: () => tr('Zadania'), def: [2, 2], min: [2, 1] },
  notes:     { icon: '📝', name: () => tr('Notatki'), def: [2, 2], min: [2, 1] },
  rates:     { icon: '💶', name: () => tr('Kursy walut'), def: [2, 1], min: [1, 1] },
  countdown: { icon: '⏳', name: () => tr('Odliczanie'), def: [2, 1], min: [1, 1] },
  server:    { icon: '🖥', name: () => tr('Stan serwera'), def: [3, 2], min: [2, 1], server: true },
  docker:    { icon: '🐳', name: () => tr('Kontenery'), def: [3, 2], min: [2, 1], server: true },
  services:  { icon: '🟢', name: () => tr('Usługi'), def: [2, 2], min: [2, 1], server: true },
  downloads: { icon: '⬇️', name: () => tr('Pobieranie'), def: [3, 2], min: [2, 1], server: true }
};

function dashHas(kind) {
  if (!isDash() || !data) return false;
  return data.groups.some(g => g.dash?.items?.some(it => it.t === 'w' && it.kind === kind));
}
var dashUsesServer = () => isDash() && data.groups.some(g => g.dash?.items?.some(it => it.t === 'w' && WIDGETS[it.kind]?.server));

// utwórz / uzgodnij pulpit grupy z jej kafelkami; zwraca true, gdy coś zmieniono
function ensureDash(g) {
  let changed = false;
  if (!g.dash) {
    const first = g === data.groups[0] || g.id === data.activeGroup;
    const widgets = first ? DASH_WIZ_WIDGETS().filter(([, on]) => on).map(([k]) => k).filter(k => k !== 'rates' && k !== 'countdown') : [];
    buildDash(g, { widgets, split: g.tiles.length >= 6 });
    changed = true;
  }
  const d = g.dash;
  if (!Array.isArray(d.sections) || !d.sections.length) { d.sections = [{ id: uid(), name: '' }]; changed = true; }
  if (!Array.isArray(d.items)) { d.items = []; changed = true; }
  const secIds = new Set(d.sections.map(x => x.id));
  const ids = new Set(g.tiles.map(t => t.id));
  const before = d.items.length;
  d.items = d.items.filter(it => (it.t === 'w' ? !!WIDGETS[it.kind] || it.kind?.startsWith('i:') : ids.has(it.ref)));
  if (d.items.length !== before) changed = true;
  const seen = new Set();
  d.items = d.items.filter(it => it.t !== 'tile' || (!seen.has(it.ref) && seen.add(it.ref)));
  for (const it of d.items) {
    if (!secIds.has(it.s)) { it.s = d.sections[0].id; changed = true; }
    it.w = Math.max(1, Math.min(24, it.w | 0 || 1));
    it.h = Math.max(1, Math.min(12, it.h | 0 || 1));
  }
  const have = new Set(d.items.filter(i => i.t === 'tile').map(i => i.ref));
  // nowa strona: wskazana sekcja, sekcja jej kategorii, „Inne” albo ostatnia sekcja
  const pick = t => {
    if (dashPendingSection && secIds.has(dashPendingSection)) return dashPendingSection;
    const cat = d.sections.some(x => x.cat) ? tileCategory(t) : null;
    return (cat && d.sections.find(x => x.cat === cat)?.id) || d.sections.find(x => x.cat === 'other')?.id
      || [...d.sections].reverse().find(x => d.items.some(i => i.s === x.id && i.t === 'tile'))?.id || d.sections[d.sections.length - 1].id;
  };
  const main = isMainPage(g);
  const seenSet = new Set(d.seen || []);
  const pendingHere = dashPendingSection && secIds.has(dashPendingSection);
  for (const t of g.tiles) {
    if (have.has(t.id)) continue;
    // główny pulpit: każda strona grupy; dodatkowy: tylko strona dodana właśnie z tego pulpitu
    if (main || (pendingHere && !seenSet.has(t.id))) { d.items.push({ id: uid(), t: 'tile', ref: t.id, w: 1, h: 1, s: pick(t) }); changed = true; }
  }
  if (!main) {
    const ids = g.tiles.map(t => t.id);
    if (ids.length !== seenSet.size || ids.some(i => !seenSet.has(i))) { d.seen = ids; changed = true; }
  }
  return changed;
}

function dashCols() { return Math.max(4, Math.min(24, S().dashCols || 12)); }
// szerokość sekcji w kolumnach (sekcje mogą stać obok siebie)
function secCols(sec) { const C = dashCols(); return Math.max(2, Math.min(C, sec?.w || C)); }
const secOf = (g, it) => g.dash.sections.find(x => x.id === it.s);

// stałe miejsca: x, y (kolumna, wiersz od 1) w obrębie sekcji; brakujące lub kolidujące – pierwsze wolne pole
const dashFits = (occ, x, y, w, h, cols) => {
  if (x < 1 || y < 1 || x + w - 1 > cols) return false;
  for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) if (occ.has(r * 100 + c)) return false;
  return true;
};
const dashOccupy = (occ, it) => { for (let r = it.y; r < it.y + it.h; r++) for (let c = it.x; c < it.x + it.w; c++) occ.add(r * 100 + c); };
function dashPlace(items, cols) {
  const occ = new Set();
  let changed = false;
  const later = [];
  for (const it of items) {
    if (it.w > cols) { it.w = cols; changed = true; }
    if (Number.isInteger(it.x) && Number.isInteger(it.y) && dashFits(occ, it.x, it.y, it.w, it.h, cols)) dashOccupy(occ, it);
    else later.push(it);
  }
  for (const it of later) {
    let done = false;
    for (let y = 1; !done && y < 400; y++) for (let x = 1; x + it.w - 1 <= cols; x++) {
      if (dashFits(occ, x, y, it.w, it.h, cols)) { it.x = x; it.y = y; dashOccupy(occ, it); done = true; break; }
    }
    changed = true;
  }
  return changed;
}
// po przeniesieniu / powiększeniu elementu „moved” zsuń w dół te, które na niego nachodzą
function dashPushDown(items, moved) {
  const overlap = (a, b) => a !== b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const fixed = [moved];
  const rest = items.filter(i => i !== moved).sort((a, b) => a.y - b.y || a.x - b.x);
  for (let guard = 0; guard < 500; guard++) {
    const hit = rest.find(i => !fixed.includes(i) && fixed.some(f => overlap(i, f)));
    if (!hit) break;
    // zsuń poniżej przeszkód – aż przestanie nachodzić na którykolwiek ustalony element
    for (let k = 0; k < 100 && fixed.some(f => overlap(hit, f)); k++) {
      hit.y = fixed.filter(f => overlap(hit, f)).reduce((m, f) => Math.max(m, f.y + f.h), hit.y);
    }
    fixed.push(hit);
  }
}

function dashMetrics(grid) {
  const cols = dashCols();
  const W = grid.clientWidth || innerWidth * 0.9;
  const colW = (W - DASH_GAP * (cols - 1)) / cols;
  return { cols, colW, flow: colW < 46 };
}

function renderDash(grid, g) {
  if (ensureDash(g)) save();
  if (dashUsesServer() && nasReady() && !nasData && !nasBusy && !nasTimer) { refreshNas(true); scheduleNas(); }
  grid.classList.toggle('editing', dashEdit);
  const { cols, colW, flow } = dashMetrics(grid);
  grid.classList.toggle('dash-flow', flow);
  grid.style.setProperty('--dcols', cols);
  grid.style.setProperty('--cell', Math.round(flow ? (DASH_CELL[S().tileSize] || 106) : colW) + 'px');
  grid.dataset.colw = Math.round(colW);
  renderDashPages(grid, g);
  const d = g.dash;
  let changed = false;
  for (const sec of d.sections) changed = dashPlace(d.items.filter(x => x.s === sec.id), flow ? cols : secCols(sec)) || changed;
  if (changed) save();
  d.sections.forEach((sec, si) => {
    const box = mk('section', 'dash-sec');
    box.dataset.sec = sec.id;
    const sw = flow ? cols : secCols(sec);
    box.style.gridColumn = `span ${sw}`;
    box.style.setProperty('--sw', sw);
    if (sw < cols) box.classList.add('part');
    if (sec.frame && sec.frame !== 'none') box.classList.add('fr-' + sec.frame);
    if (sec.color) { box.style.setProperty('--sec-c', sec.color); box.classList.add('sec-colored'); }
    const collapsed = sec.collapsed && !dashEdit;
    if (collapsed) box.classList.add('collapsed');
    if (dashEdit) {
      const head = mk('div', 'dash-sec-head edit');
      const name = mk('input', 'dash-sec-name');
      name.type = 'text';
      name.value = sec.name || '';
      name.placeholder = si === 0 ? tr('Sekcja bez nazwy') : tr('Nazwa sekcji');
      name.maxLength = 60;
      name.onchange = () => { sec.name = name.value.trim(); save(); };
      head.append(name);
      const btn = (sym, title, fn, dis) => { const b = mk('button', 'icon-btn mini', sym); b.type = 'button'; b.title = title; b.disabled = !!dis; b.onclick = fn; head.append(b); };
      btn('↑', tr('Przesuń wyżej'), () => dashMoveSection(g, si, -1), si === 0);
      btn('↓', tr('Przesuń niżej'), () => dashMoveSection(g, si, 1), si === d.sections.length - 1);
      btn('↔', tr('Szerokość sekcji'), e => { e.stopPropagation(); dashSecWidthMenu(g, sec, e.clientX, e.clientY); });
      btn('🖼', tr('Obramowanie i kolor sekcji'), e => { e.stopPropagation(); dashSecStyleMenu(g, sec, e.clientX, e.clientY); });
      btn('🗑', tr('Usuń sekcję'), () => dashDeleteSection(g, sec), d.sections.length < 2);
      head.append(mk('span', 'dash-sec-w nas-dim', sw >= cols ? tr('pełna szerokość') : `${sw} / ${cols}`));
      box.append(head);
      if (!flow) {
        const grip = mk('span', 'dash-sec-grip');
        grip.title = tr('Przeciągnij, aby zmienić szerokość sekcji');
        grip.addEventListener('pointerdown', e => dashSecResizeStart(e, g, sec, box));
        box.append(grip);
      }
    } else if (sec.name) {
      const head = mk('button', 'dash-sec-head');
      head.type = 'button';
      head.append(mk('span', 'dash-chev', collapsed ? '▸' : '▾'), mk('span', '', sec.name));
      head.onclick = () => { sec.collapsed = !sec.collapsed; save(); renderGrid(false); };
      box.append(head);
    }
    const cells = mk('div', 'dash-cells');
    cells.dataset.sec = sec.id;
    cells.dataset.cols = sw;
    if (!flow) cells.style.gridTemplateColumns = `repeat(${sw}, minmax(0, 1fr))`;
    if (!collapsed) {
      const list = d.items.filter(x => x.s === sec.id);
      const rows = list.reduce((m, it) => Math.max(m, it.y + it.h - 1), 0);
      if (!flow) cells.style.gridTemplateRows = `repeat(${Math.max(1, rows + (dashEdit ? 1 : 0))}, var(--cell))`;
      const ordered = flow ? [...list].sort((a, b) => a.y - b.y || a.x - b.x) : list;
      for (const it of ordered) {
        const el = dashItemEl(it, g, sw, flow);
        if (el) cells.append(el);
      }
      if (dashEdit) {
        const add = mk('button', 'dash-add', '+');
        add.type = 'button';
        add.title = tr('Dodaj stronę lub widżet');
        add.onclick = e => { e.stopPropagation(); dashAddMenu(g, sec, e.clientX, e.clientY); };
        cells.append(add);
      } else if (!list.length && si === 0 && d.sections.length === 1) {
        cells.append(mk('div', 'empty-hint', tr('Pusty pulpit – kliknij ✏️ w prawym górnym rogu, aby dodać strony i widżety.')));
      }
    }
    box.append(cells);
    grid.append(box);
  });
  if (dashEdit) {
    const ns = mk('button', 'btn dash-new-sec', tr('+ Nowa sekcja'));
    ns.type = 'button';
    ns.onclick = () => dashNewSection(g);
    grid.append(ns);
  }
  $('#dash-bar').hidden = !dashEdit;
  if (dashEdit) {
    $('#dash-cols').textContent = cols;
    $('#dash-restore').disabled = !g.dashSaved;
    $('#dash-restore').title = g.dashSaved ? tr('Przywróć układ zapisany {0}', new Date(g.dashSaved.at).toLocaleString(LOCALE())) : tr('Nie ma jeszcze zapisanego układu');
  }
}

function dashItemEl(it, g, cols, flow) {
  let content;
  if (it.t === 'tile') {
    const t = g.tiles.find(x => x.id === it.ref);
    if (!t) return null;
    if (t.svc?.kind && t.svc.view !== 'icon' && (it.w > 1 || it.h > 1) && INTEGRATIONS[t.svc.kind]) {
      const pi = svcItem(t, it.w, it.h);
      content = mk('div', 'dash-widget w-i-' + t.svc.kind);
      content.dataset.kind = pi.kind;
      content.dataset.id = pi.id;
      renderWidget(content, pi);
    } else content = dashTile(t);
  } else {
    content = mk('div', 'dash-widget w-' + it.kind.replace(/[^a-z0-9]/gi, '-'));
    content.dataset.kind = it.kind;
    content.dataset.id = it.id;
    renderWidget(content, it);
  }
  const el = mk('div', 'dash-item' + (it.t === 'tile' ? ' is-tile' : ' is-widget'));
  el.dataset.id = it.id;
  dashSize(el, it, flow);
  el.append(content);
  if (dashEdit) {
    const bar = mk('div', 'dash-tools');
    const b = (sym, title, fn, cls = '') => { const x = mk('button', 'dash-tool ' + cls, sym); x.type = 'button'; x.title = title; x.onclick = e => { e.stopPropagation(); fn(e); }; bar.append(x); };
    if (it.t === 'tile') {
      const t = g.tiles.find(x => x.id === it.ref);
      b('✎', tr('Edytuj'), () => isFolder(t) ? openFolder(t.id, true) : openTileModal(t, null));
      if (isMainPage(g)) b('✕', tr('Usuń'), () => deleteItem(t.id), 'danger');
      else b('✕', tr('Usuń z tego pulpitu'), () => { g.dash.items = g.dash.items.filter(x => x !== it); save(); renderGrid(false); }, 'danger');
    } else {
      if (widgetHasOptions(it)) b('⚙', tr('Ustawienia widżetu'), e => widgetOptions(it, e.clientX, e.clientY));
      b('✕', tr('Usuń widżet'), () => {
        g.dash.items = g.dash.items.filter(x => x !== it);
        if (it.kind.startsWith('i:')) { chrome.storage.local.remove('integ_' + it.id); delete integCache[it.id]; }
        save(); renderGrid(false);
      }, 'danger');
    }
    const grip = mk('span', 'dash-grip');
    grip.title = tr('Przeciągnij, aby zmienić rozmiar');
    grip.addEventListener('pointerdown', e => dashResizeStart(e, el, it));
    el.append(bar, grip);
    el.addEventListener('pointerdown', e => dashDragStart(e, el, it));
  }
  return el;
}

function dashSize(el, it, flow, w = it.w, h = it.h, x = it.x, y = it.y) {
  if (flow) { el.style.gridColumn = `span ${Math.min(w, 4)}`; el.style.gridRow = `span ${h}`; }
  else { el.style.gridColumn = `${x} / span ${w}`; el.style.gridRow = `${y} / span ${h}`; }
  el.style.setProperty('--w', w);
  el.style.setProperty('--h', h);
}

// adres w sieci domowej – dla takich stron szukamy ikony w bibliotece ikon usług
function isLanUrl(u) {
  try {
    const h = new URL(u).hostname;
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home') || !h.includes('.');
  } catch { return false; }
}
var iconSlug = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l')
  .replace(/\+/g, 'plus').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function dashTile(t) {
  const folder = isFolder(t);
  const a = mk('a', 'dash-tile' + (folder ? ' dash-folder' : ''));
  a.href = folder ? '#' : t.url;
  a.title = folder ? `${t.title} (${t.tiles.length})` : `${t.title}\n${t.url}`;
  a.draggable = false;
  a.dataset.id = t.id;
  if (!folder && S().openInNewTab) { a.target = '_blank'; a.rel = 'noopener'; }
  a.addEventListener('click', e => {
    if (dashEdit) { e.preventDefault(); return; }
    if (folder) { e.preventDefault(); openFolder(t.id); return; }
    if (t.incognito) { e.preventDefault(); openIncognito([t.url]); }
  });
  a.oncontextmenu = e => {
    e.preventDefault(); e.stopPropagation();
    if (folder) folderMenu(t, e.clientX, e.clientY);
    else tileMenu(t, null, e.clientX, e.clientY);
  };
  const name = mk('div', 'dash-name', t.title);
  const ic = mk('div', 'dash-icon');
  // kolor i rozmiar ikony z edycji kafelka; zrzut strony, gdy podglądy są włączone
  a.style.setProperty('--tc', folder ? '#4a5368' : (t.color || autoColor(t.url)));
  if (t.iconSize > 0) a.style.setProperty('--isz', String(t.iconSize / 100 * 0.8));
  const shot = !folder && !t.image && !t.emoji && thumbs.get(t.id) && (t.preview === true || (t.preview !== false && S().thumbnails)) && thumbs.get(t.id);
  if (folder) {
    const fi = mk('div', 'folder-icons');
    t.tiles.slice(0, 4).forEach(x => { const sp = mk('span'); if (x.emoji) sp.textContent = x.emoji; else sp.append(favImg(x.url, x)); fi.append(sp); });
    ic.append(fi);
  } else if (t.image && t.imageFit === 'cover') {
    a.classList.add('dash-cover');
    a.style.backgroundImage = `url("${t.image}")`;
  } else if (t.image) {
    const im = mk('img');
    im.src = t.image; im.alt = ''; im.draggable = false;
    ic.append(im);
  } else if (t.emoji) {
    ic.append(mk('span', 'dash-emoji', t.emoji));
  } else if (shot) {
    a.classList.add('dash-shot');
    a.style.backgroundImage = `url("${shot}")`;
    const mf = mk('span', 'dash-minifav'); mf.append(favImg(t.url, t)); ic.append(mf);
  } else if (isLanUrl(t.url) && iconSlug(t.title)) {
    // ikony usług (Jellyfin, Plex, Proxmox…) z otwartej biblioteki dashboard-icons
    const im = mk('img');
    im.alt = ''; im.draggable = false;
    const slug = iconSlug(t.title);
    im.src = `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/${slug}.svg`;
    im.onerror = () => {
      if (!im.dataset.png) { im.dataset.png = '1'; im.src = `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${slug}.png`; return; }
      im.replaceWith(favImg(t.url, t));
    };
    ic.append(im);
  } else {
    ic.append(favImg(t.url, t));
  }
  a.append(name, ic);
  if (!folder && t.svc?.kind) decorateSvcTile(a, null, t);
  const h = !folder && !t.svc?.kind && health[t.id];
  if (h) {
    const dot = mk('i', 'dash-dot ' + (h.ok ? 'ok' : 'bad'));
    dot.title = h.ok ? tr('Działa – sprawdzono {0}', new Date(h.at).toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit' }))
      : tr(`Strona nie odpowiada{0} – sprawdzono {1}`, h.status ? tr(' (kod {0})', h.status) : '', new Date(h.at).toLocaleString(LOCALE()));
    a.append(dot);
  }
  const n = !folder && badgeFor(t.url);
  if (n) a.append(badgeEl(n));
  return a;
}

/* ---------- tryb edycji: przeciąganie i rozmiar ---------- */
// pole siatki pod punktem (lewy górny róg elementu) w danej sekcji
function dashCellAt(cells, px, py) {
  const r = cells.getBoundingClientRect();
  const cc = +cells.dataset.cols || dashCols();
  const colW = (r.width - DASH_GAP * (cc - 1)) / cc;
  const unit = colW + DASH_GAP;
  return { x: Math.floor((px - r.left + DASH_GAP / 2) / unit) + 1, y: Math.floor((py - r.top + DASH_GAP / 2) / unit) + 1 };
}

function dashDragStart(e, el, it) {
  if (e.button !== 0 || e.target.closest('.dash-grip, .dash-tools, input, textarea, select')) return;
  if ($('#grid').classList.contains('dash-flow')) return;
  e.preventDefault();
  const g = currentGroup();
  const cols = dashCols();
  const r = el.getBoundingClientRect();
  const ghost = el.cloneNode(true);
  ghost.classList.add('dash-ghost');
  Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  document.body.append(ghost);
  el.classList.add('dash-hole');
  const drop = mk('div', 'dash-drop');
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  let target = null, moved = false, scrollV = 0, raf = 0;
  const scrollLoop = () => { if (scrollV) { window.scrollBy(0, scrollV); raf = requestAnimationFrame(scrollLoop); } else raf = 0; };
  const move = ev => {
    if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
    moved = true;
    const gx = ev.clientX - dx, gy = ev.clientY - dy;
    ghost.style.left = gx + 'px';
    ghost.style.top = gy + 'px';
    scrollV = ev.clientY < 60 ? -12 : ev.clientY > innerHeight - 60 ? 12 : 0;
    if (scrollV && !raf) raf = requestAnimationFrame(scrollLoop);
    ghost.hidden = true;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    ghost.hidden = false;
    const cells = under?.closest('.dash-cells') || under?.closest('.dash-sec')?.querySelector('.dash-cells');
    if (!cells || cells.closest('.dash-sec')?.classList.contains('collapsed')) return;
    const c = dashCellAt(cells, gx, gy);
    const cc = +cells.dataset.cols || cols;
    const ww = Math.min(it.w, cc);
    const x = Math.max(1, Math.min(cc - ww + 1, c.x)), y = Math.max(1, c.y);
    target = { sec: cells.dataset.sec, x, y, w: ww };
    drop.style.gridColumn = `${x} / span ${ww}`;
    drop.style.gridRow = `${y} / span ${it.h}`;
    if (drop.parentNode !== cells) cells.append(drop);
    const need = y + it.h - 1 + 1;
    const cur = (cells.style.gridTemplateRows.match(/repeat\((\d+)/) || [])[1] | 0;
    if (need > cur) cells.style.gridTemplateRows = `repeat(${need}, var(--cell))`;
  };
  const up = ev => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', up);
    scrollV = 0;
    ghost.remove(); drop.remove();
    el.classList.remove('dash-hole');
    if (!moved && ev?.type === 'pointerup') { const x = ev.clientX, y = ev.clientY; setTimeout(() => dashItemMenu(g, it, x, y), 30); return; }
    if (!moved || !target) return;
    it.s = target.sec; it.x = target.x; it.y = target.y; it.w = target.w;
    dashPushDown(g.dash.items.filter(i => i.s === it.s), it);
    save(); renderGrid(false);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
  document.addEventListener('pointercancel', up);
}

function dashResizeStart(e, el, it) {
  e.preventDefault(); e.stopPropagation();
  const g = currentGroup();
  const cols = +el.closest('.dash-cells')?.dataset.cols || secCols(secOf(g, it));
  const unit = el.getBoundingClientRect().width / it.w + DASH_GAP * (it.w - 1) / it.w;
  const min = it.t === 'w' ? (WIDGETS[it.kind]?.min || INTEGRATIONS[it.kind.slice(2)]?.min || INTEG_MIN) : [1, 1];
  const sx = e.clientX, sy = e.clientY, sw = it.w, sh = it.h;
  let w = sw, h = sh;
  el.classList.add('dash-resizing');
  const move = ev => {
    w = Math.max(min[0], Math.min(cols - it.x + 1, Math.round(sw + (ev.clientX - sx) / unit)));
    h = Math.max(min[1], Math.min(12, Math.round(sh + (ev.clientY - sy) / unit)));
    dashSize(el, it, false, w, h);
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    el.classList.remove('dash-resizing');
    if (w !== it.w || h !== it.h) {
      it.w = w; it.h = h;
      dashPushDown(g.dash.items.filter(i => i.s === it.s), it);
      save(); renderGrid(false);
    }
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
}

// kliknięcie elementu w trybie edycji: rozmiar, ustawienia, usuń
function dashItemMenu(g, it, x, y) {
  const min = it.t === 'w' ? (WIDGETS[it.kind]?.min || INTEGRATIONS[it.kind.slice(2)]?.min || INTEG_MIN) : [1, 1];
  const cols = secCols(secOf(g, it));
  const items = [];
  if (it.t === 'tile') {
    const t = g.tiles.find(z => z.id === it.ref);
    if (!t) return;
    items.push({ text: t.title }, { label: tr('✎ Edytuj…'), action: () => isFolder(t) ? openFolder(t.id, true) : openTileModal(t, null) });
    if (!isFolder(t)) items.push(...tileSvcMenuItems(t));
  } else {
    const k = integKind(it);
    items.push({ text: k ? (INTEGRATIONS[k]?.name || k) : (WIDGETS[it.kind]?.name() || it.kind) });
    if (widgetHasOptions(it)) items.push({ label: tr('⚙ Ustawienia…'), action: () => widgetOptions(it, x, y) });
  }
  items.push('-', { text: tr('Rozmiar') });
  for (const [w, h] of [[1, 1], [2, 1], [2, 2], [3, 2], [4, 2], [4, 3], [6, 3]]) {
    if (w < min[0] || h < min[1] || w > cols) continue;
    items.push({ label: `${it.w === w && it.h === h ? '● ' : ''}${w} × ${h}`, action: () => {
      it.w = w; it.h = h;
      if (it.x + w - 1 > cols) it.x = Math.max(1, cols - w + 1);
      dashPushDown(g.dash.items.filter(i => i.s === it.s), it);
      save(); renderGrid(false);
    } });
  }
  items.push('-');
  if (it.t === 'tile' && !isMainPage(g)) items.push({ label: tr('Usuń z tego pulpitu'), danger: true, action: () => { g.dash.items = g.dash.items.filter(z => z !== it); save(); renderGrid(false); } });
  else if (it.t === 'tile') items.push({ label: tr('Usuń'), danger: true, action: () => deleteItem(it.ref) });
  else items.push({ label: tr('Usuń widżet'), danger: true, action: () => {
    g.dash.items = g.dash.items.filter(z => z !== it);
    if (it.kind.startsWith('i:')) { chrome.storage.local.remove('integ_' + it.id); delete integCache[it.id]; }
    save(); renderGrid(false);
  } });
  showMenu(x, y, items);
}

/* ---------- zapis i przywracanie układu ---------- */
var dashBefore = null;     // stan pulpitu z chwili wejścia w edycję (do „Anuluj”)
function dashSaveLayout() {
  const g = currentGroup();
  g.dashSaved = { at: Date.now(), cols: dashCols(), dash: structuredClone(g.dash) };
  save(); renderGrid(false);
  toast(tr('Zapisano układ pulpitu'));
}
function dashRestoreLayout() {
  const g = currentGroup();
  if (!g.dashSaved) return;
  const cur = structuredClone(g.dash);
  const curCols = S().dashCols;
  g.dash = structuredClone(g.dashSaved.dash);
  if (g.dashSaved.cols) S().dashCols = g.dashSaved.cols;
  ensureDash(g);
  save(); renderGrid(false);
  toast(tr('Przywrócono zapisany układ'), tr('Cofnij'), () => { g.dash = cur; S().dashCols = curCols; save(); renderGrid(false); });
}
function dashSetCols(delta) {
  const n = Math.max(4, Math.min(24, dashCols() + delta));
  if (n === dashCols()) return;
  S().dashCols = n;
  save(); renderGrid(false);
}

/* ---------- sekcje ---------- */
function dashNewSection(g) {
  const sec = { id: uid(), name: tr('Nowa sekcja') };
  g.dash.sections.push(sec);
  save(); renderGrid(false);
  setTimeout(() => { const i = document.querySelector(`.dash-sec[data-sec="${sec.id}"] .dash-sec-name`); i?.focus(); i?.select(); i?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 30);
}
function dashSetSecWidth(g, sec, w) {
  const C = dashCols();
  sec.w = w >= C ? undefined : Math.max(2, w);
  if (sec.w === undefined) delete sec.w;
  save(); renderGrid(false);
}
function dashSecWidthMenu(g, sec, x, y) {
  const C = dashCols();
  const cur = secCols(sec);
  const opts = [[tr('Pełna szerokość'), C], ['¾', Math.round(C * 3 / 4)], ['⅔', Math.round(C * 2 / 3)], ['½', Math.round(C / 2)], ['⅓', Math.round(C / 3)], ['¼', Math.round(C / 4)]];
  const seen = new Set();
  const items = [{ text: tr('Szerokość sekcji') }];
  for (const [label, w] of opts) {
    const ww = Math.max(2, w);
    if (seen.has(ww)) continue; seen.add(ww);
    items.push({ label: `${cur === ww ? '● ' : '   '}${label}  (${ww} ${tr('kolumn')})`, action: () => dashSetSecWidth(g, sec, ww) });
  }
  showMenu(x, y, items);
}
const SEC_FRAMES = () => [['none', tr('Bez ramki')], ['line', tr('Ramka')], ['card', tr('Karta (ramka i tło)')], ['fill', tr('Tło w kolorze sekcji')]];
const SEC_COLORS = () => [[null, tr('Bez koloru')], ['#4f8cff', tr('Niebieski')], ['#2fb164', tr('Zielony')], ['#e6b450', tr('Żółty')], ['#e07a48', tr('Pomarańczowy')],
  ['#e04848', tr('Czerwony')], ['#a463f2', tr('Fioletowy')], ['#2ec4c4', tr('Turkusowy')], ['#f25ca8', tr('Różowy')], ['#9aa3b5', tr('Szary')]];
function dashSecStyleMenu(g, sec, x, y) {
  const set = (k, v) => { if (v == null || v === 'none') delete sec[k]; else sec[k] = v; save(); renderGrid(false); };
  const items = [{ text: tr('Wygląd sekcji') }];
  for (const [v, label] of SEC_FRAMES()) items.push({ label: `${(sec.frame || 'none') === v ? '● ' : '   '}${label}`, action: () => set('frame', v) });
  items.push('-', { text: tr('Kolor') });
  for (const [c, label] of SEC_COLORS()) items.push({ label: `${(sec.color || null) === c ? '● ' : '   '}${c ? '⬤ ' : ''}${label}`, color: c, action: () => set('color', c) });
  items.push('-', { label: tr('Zastosuj ten wygląd do wszystkich sekcji'), action: () => {
    for (const x2 of g.dash.sections) { if (sec.frame) x2.frame = sec.frame; else delete x2.frame; }
    save(); renderGrid(false);
  } });
  showMenu(x, y, items);
  // kropki w kolorach sekcji
  [...$('#menu').querySelectorAll('button')].forEach(b => {
    const it = items.find(i => i.label === b.textContent);
    if (!it?.color) return;
    const [pre, post] = b.textContent.split('⬤');
    const dot = mk('span', 'menu-dot'); dot.style.background = it.color;
    b.textContent = pre; b.append(dot, post);
  });
}

function dashSecResizeStart(e, g, sec, box) {
  e.preventDefault(); e.stopPropagation();
  const C = dashCols();
  const grid = $('#grid');
  const gr = grid.getBoundingClientRect();
  const colW = (gr.width - DASH_GAP * (C - 1)) / C;
  const left = box.getBoundingClientRect().left;
  let w = secCols(sec);
  box.classList.add('dash-sec-resizing');
  const move = ev => {
    w = Math.max(2, Math.min(C, Math.round((ev.clientX - left + DASH_GAP) / (colW + DASH_GAP))));
    box.style.gridColumn = `span ${w}`;
    box.querySelector('.dash-cells').style.gridTemplateColumns = `repeat(${w}, minmax(0, 1fr))`;
    const lab = box.querySelector('.dash-sec-w'); if (lab) lab.textContent = w >= C ? tr('pełna szerokość') : `${w} / ${C}`;
  };
  const up = () => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    box.classList.remove('dash-sec-resizing');
    if (w !== secCols(sec)) dashSetSecWidth(g, sec, w); else renderGrid(false);
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
}

function dashMoveSection(g, i, dir) {
  const s2 = g.dash.sections;
  const j = i + dir;
  if (j < 0 || j >= s2.length) return;
  [s2[i], s2[j]] = [s2[j], s2[i]];
  save(); renderGrid(false);
}
function dashDeleteSection(g, sec) {
  const s2 = g.dash.sections;
  if (s2.length < 2) return;
  const idx = s2.indexOf(sec);
  const into = s2[idx === 0 ? 1 : idx - 1];
  g.dash.items.forEach(it => { if (it.s === sec.id) it.s = into.id; });
  g.dash.sections = s2.filter(x => x !== sec);
  save(); renderGrid(false);
  toast(tr('Usunięto sekcję – jej elementy przeniesiono do „{0}”', into.name || tr('Sekcja bez nazwy')));
}

function dashAddMenu(g, sec, x, y) {
  const later = fn => () => setTimeout(fn, 20);
  showMenu(x, y, [
    { label: tr('🔗 Strona (kafelek)…'), action: () => { dashPendingSection = sec.id; openTileModal(null, null); } },
    ...(dashMissingTiles(g).length ? [{ label: tr('📋 Strona z tej grupy ›'), action: later(() => {
      const items = [{ text: tr('Dodaj do sekcji') }];
      for (const t of dashMissingTiles(g)) items.push({ label: t.title, action: () => { g.dash.items.push({ id: uid(), t: 'tile', ref: t.id, w: 1, h: 1, s: sec.id }); save(); renderGrid(false); } });
      showMenu(x, y, items);
    }) }] : []),
    { label: tr('🧩 Widżet ›'), action: later(() => dashWidgetMenu(g, sec, x, y)) },
    { label: tr('🏠 Usługa domowa ›'), action: later(() => dashServiceMenu(g, sec, x, y)) }
  ]);
}
function dashWidgetMenu(g, sec, x, y) {
  const items = [{ text: tr('Widżety') }];
  for (const [kind, w] of Object.entries(WIDGETS)) {
    if (w.server) continue;
    items.push({ label: `${w.icon}  ${w.name()}`, action: () => dashAddWidget(g, sec, kind) });
  }
  items.push('-', { text: tr('Z serwera domowego (Docker)') });
  for (const [kind, w] of Object.entries(WIDGETS)) {
    if (!w.server) continue;
    items.push({ label: `${w.icon}  ${w.name()}${!nasReady() ? ' ' + tr('(wymaga serwera)') : ''}`, action: () => dashAddWidget(g, sec, kind) });
  }
  showMenu(x, y, items);
}
function dashServiceMenu(g, sec, x, y) {
  const groups = [
    [tr('Multimedia'), ['jellyfin', 'emby', 'plex', 'sonarr', 'radarr']],
    [tr('Pobieranie'), ['qbit', 'syno-ds']],
    [tr('Dom i monitoring'), ['hass', 'kuma', 'proxmox']],
    [tr('Synology'), ['syno', 'syno-storage']],
    [tr('Sieć i reklamy'), ['adguard', 'pihole']],
    [tr('Zdjęcia i pliki'), ['immich', 'nextcloud']],
    [tr('Inne'), ['custom']]
  ];
  const items = [];
  const seen = new Set();
  for (const [title, kinds] of groups) {
    const list = kinds.filter(k => INTEGRATIONS[k]);
    if (!list.length) continue;
    if (items.length) items.push('-');
    items.push({ text: title });
    for (const k of list) { seen.add(k); const d = INTEGRATIONS[k]; items.push({ label: `${d.icon}  ${d.name}`, action: () => openIntegModal(k, null, g, sec) }); }
  }
  for (const [k, d] of Object.entries(INTEGRATIONS)) if (!seen.has(k)) items.push({ label: `${d.icon}  ${d.name}`, action: () => openIntegModal(k, null, g, sec) });
  showMenu(x, y, items);
}
function dashAddWidget(g, sec, kind, o = {}) {
  const w = WIDGETS[kind] || { def: INTEG_DEF };
  const it = { id: uid(), t: 'w', kind, w: w.def[0], h: w.def[1], s: sec.id, o };
  g.dash.items.push(it);
  save(); renderGrid(false);
  if (w.server && !nasReady()) toast(tr('Ten widżet pokazuje dane z serwera domowego – ustaw go w Ustawienia → Widżety → Mój serwer.'));
  if (w.server && nasReady()) refreshNas(true);
  if (kind === 'weather') loadWeather();
  if (kind === 'rates') loadRates();
  if (it.kind.startsWith("i:")) refreshInteg(true);
}

function toggleDashEdit(on, cancel = false) {
  const was = dashEdit;
  dashEdit = on ?? !dashEdit;
  const g = currentGroup();
  if (dashEdit && !was) dashBefore = { gid: g.id, dash: structuredClone(g.dash || null), cols: S().dashCols };
  if (!dashEdit && cancel && dashBefore?.gid === g.id && dashBefore.dash) {
    g.dash = dashBefore.dash; S().dashCols = dashBefore.cols; save();
    toast(tr('Cofnięto zmiany w układzie'));
  }
  if (!dashEdit) dashBefore = null;
  document.body.classList.toggle('dash-editing', dashEdit);
  if (!dashEdit) dashPendingSection = null;
  renderGrid(false);
}

/* ---------- widżety ---------- */
var findDashItem = id => { for (const g of data.groups) { const it = g.dash?.items?.find(x => x.id === id); if (it) return it; } return null; };

function dashRefresh(kind) {
  if (!isDash()) return;
  document.querySelectorAll('#grid .dash-widget').forEach(el => {
    const k = el.dataset.kind;
    if (kind && !(Array.isArray(kind) ? kind.includes(k) : k === kind)) return;
    const it = findDashItem(el.dataset.id);
    if (it) renderWidget(el, it);
  });
}

function widgetHead(el, icon, title, extra) {
  const h = mk('div', 'wd-head');
  h.append(mk('span', 'wd-title', (icon ? icon + ' ' : '') + title));
  if (extra) h.append(typeof extra === 'string' ? mk('span', 'wd-extra', extra) : extra);
  el.append(h);
  return h;
}
function widgetMsg(el, text, btnLabel, fn) {
  const m = mk('div', 'wd-msg');
  m.append(mk('p', '', text));
  if (btnLabel) { const b = mk('button', 'btn small-btn', btnLabel); b.type = 'button'; b.onclick = fn; m.append(b); }
  el.append(m);
}

function renderWidget(el, it) {
  el.textContent = '';
  el.style.setProperty('--w', it.w);
  el.style.setProperty('--h', it.h);
  try {
    const fn = WIDGET_RENDER[it.kind] || (it.kind.startsWith('i:') ? renderIntegWidget : null);
    if (fn) fn(el, it);
    else widgetMsg(el, tr('Nieznany widżet'));
  } catch (e) {
    console.warn('widget', it.kind, e);
    widgetMsg(el, tr('Błąd widżetu: {0}', e.message));
  }
}

function serverWidget(build, icon, title) {
  return (el, it) => {
    if (!nasReady()) return widgetMsg(el, tr('Podłącz serwer domowy, aby zobaczyć te dane.'), tr('Ustaw serwer'), openNasSettings);
    if (!nasData) return widgetMsg(el, nasErr || tr('Łączę z serwerem…'), nasErr ? tr('Spróbuj ponownie') : null, () => refreshNas(true));
    const sec = build(nasData, { compact: true, w: it.w, h: it.h });
    if (!sec) return widgetMsg(el, tr('Serwer nie podaje tych danych – sprawdź docker-compose.yml.'));
    sec.classList.add('wd-nas');
    const h3 = sec.querySelector('h3');
    if (h3) { h3.classList.add('wd-head'); h3.firstChild.textContent = `${icon} ${title}`; }
    el.append(sec);
    if (nasErr) el.append(mk('p', 'nas-dim wd-stale', tr('Brak połączenia – dane sprzed chwili')));
  };
}

var WIDGET_RENDER = {
  clock(el, it) {
    const t = mk('div', 'wd-clock-time');
    const d = mk('div', 'wd-clock-date');
    el.append(t, d);
    el.classList.toggle('big', it.h >= 2 || it.w >= 3);
    tickClockWidget(el, it);
  },

  async weather(el, it) {
    const s = S();
    if (!s.weatherLoc) return widgetMsg(el, tr('Ustaw miejscowość, aby zobaczyć pogodę.'), tr('Ustaw'), () => openSettings('weather'));
    const cache = (await chrome.storage.local.get('weatherCache')).weatherCache;
    if (!cache?.j?.current) { widgetMsg(el, tr('Pobieram pogodę…')); loadWeather(); return; }
    el.textContent = '';
    const { current: c, daily: d } = cache.j;
    const [icon, desc] = wmo(c.weather_code, c.is_day);
    const now = mk('div', 'wd-w-now');
    now.append(mk('span', 'wd-w-icon', icon), mk('span', 'wd-w-temp', Math.round(c.temperature_2m) + '°'));
    const meta = mk('div', 'wd-w-meta');
    meta.append(mk('b', '', s.weatherLoc.name), mk('span', '', desc));
    if (it.w >= 2) now.append(meta);
    el.append(now);
    el.title = tr(`{0} · odczuwalna {1}° · wiatr {2} km/h`, desc, Math.round(c.apparent_temperature), Math.round(c.wind_speed_10m));
    if (it.h >= 2 && d?.time) {
      const days = mk('div', 'wd-w-days');
      const n = Math.min(d.time.length, Math.max(2, it.w + 1));
      for (let i = 0; i < n; i++) {
        const day = mk('div', 'wd-w-day');
        const nm = i === 0 ? tr('dziś') : new Date(d.time[i] + 'T12:00').toLocaleDateString(LOCALE(), { weekday: 'short' });
        day.append(mk('b', '', nm), mk('span', '', wmo(d.weather_code[i])[0]), mk('small', '', `${Math.round(d.temperature_2m_max[i])}° / ${Math.round(d.temperature_2m_min[i])}°`));
        days.append(day);
      }
      el.append(days);
    }
    const rain = rainSoon(cache.j);
    if (rain && it.h >= 2) el.append(mk('div', 'wd-w-rain', '☔ ' + rain.text));
  },

  calendar(el, it) {
    const today = new Date();
    if (!dashCal) dashCal = { y: today.getFullYear(), m: today.getMonth() };
    const { y, m } = dashCal;
    const head = mk('div', 'wd-cal-head');
    const prev = mk('button', 'icon-btn mini', '‹'); prev.type = 'button';
    const next = mk('button', 'icon-btn mini', '›'); next.type = 'button';
    const title = mk('button', 'wd-cal-title', new Date(y, m, 1).toLocaleDateString(LOCALE(), { month: 'long', year: 'numeric' }));
    title.type = 'button';
    title.title = tr('Dziś');
    const go = dm => { const dt = new Date(dashCal.y, dashCal.m + dm, 1); dashCal = { y: dt.getFullYear(), m: dt.getMonth() }; dashRefresh('calendar'); };
    prev.onclick = () => go(-1); next.onclick = () => go(1);
    title.onclick = () => { dashCal = null; dashRefresh('calendar'); };
    head.append(prev, title, next);
    el.append(head);
    const sunFirst = /^en-US/.test(LOCALE());
    const grid = mk('div', 'wd-cal-grid');
    const base = new Date(2024, 0, sunFirst ? 7 : 1);    // 7.01.2024 = niedziela, 1.01.2024 = poniedziałek
    for (let i = 0; i < 7; i++) grid.append(mk('span', 'wd-cal-dow', new Date(base.getTime() + i * DAY_MS).toLocaleDateString(LOCALE(), { weekday: 'narrow' })));
    const first = new Date(y, m, 1);
    const offset = (first.getDay() - (sunFirst ? 0 : 1) + 7) % 7;
    const marks = new Map();
    const t0 = new Date(y, m, 1);
    for (const c of S().countdowns || []) {
      const dd = cdTarget(c, t0);
      if (dd && dd.getFullYear() === y && dd.getMonth() === m) marks.set(dd.getDate(), c.name);
    }
    for (let i = 0; i < 42; i++) {
      const dt = new Date(y, m, 1 - offset + i);
      const cell = mk('span', 'wd-cal-day', dt.getDate());
      if (dt.getMonth() !== m) cell.classList.add('other');
      const dow = dt.getDay();
      if (dow === 0 || dow === 6) cell.classList.add('weekend');
      if (dt.toDateString() === today.toDateString()) cell.classList.add('today');
      if (dt.getMonth() === m && marks.has(dt.getDate())) { cell.classList.add('mark'); cell.title = marks.get(dt.getDate()); }
      grid.append(cell);
      if (i >= 34 && i % 7 === 6 && new Date(y, m, 2 - offset + i).getMonth() !== m) break;
    }
    el.append(grid);
  },

  todo(el, it) {
    const todos = P().todos;
    const left = todos.filter(t => !t.done);
    widgetHead(el, '✅', tr('Zadania'), left.length ? String(left.length) : '');
    const ul = mk('ul', 'wd-todo');
    for (const t of left.slice(0, 40)) {
      const li = mk('li');
      const cb = mk('input'); cb.type = 'checkbox';
      cb.onchange = () => { t.done = true; t.doneAt = Date.now(); save(); updatePadButton(); setTimeout(() => dashRefresh('todo'), 250); };
      li.append(cb, mk('span', '', t.text));
      ul.append(li);
    }
    if (!left.length) ul.append(mk('li', 'nas-dim', tr('Wszystko zrobione 🎉')));
    el.append(ul);
    if (it.h >= 2) {
      const f = mk('form', 'wd-todo-add');
      const inp = mk('input'); inp.type = 'text'; inp.placeholder = tr('Dodaj zadanie i naciśnij Enter'); inp.maxLength = 300;
      f.append(inp);
      f.onsubmit = e => {
        e.preventDefault();
        const text = inp.value.trim();
        if (!text) return;
        P().todos.push({ id: uid(), text, done: false, at: Date.now() });
        save(); updatePadButton(); dashRefresh('todo');
        setTimeout(() => document.querySelector(`.dash-widget[data-id="${it.id}"] .wd-todo-add input`)?.focus(), 30);
      };
      el.append(f);
    }
  },

  notes(el) {
    widgetHead(el, '📝', tr('Notatki'));
    const ta = mk('textarea', 'wd-notes');
    ta.value = P().notes || '';
    ta.placeholder = tr('Twoje notatki…');
    ta.maxLength = 20000;
    let tm;
    ta.oninput = () => { P().notes = ta.value; clearTimeout(tm); tm = setTimeout(save, 600); };
    el.append(ta);
  },

  async rates(el, it) {
    const cache = (await chrome.storage.local.get('ratesCache')).ratesCache;
    if (!cache?.tables) { widgetMsg(el, tr('Pobieram kursy…')); loadRates(); return; }
    el.textContent = '';
    const { items, cur } = rateItems(cache);
    widgetHead(el, '💶', tr('Kursy NBP'), cur.effectiveDate);
    const box = mk('div', 'wd-rates');
    if (!items.length) box.append(mk('span', 'nas-dim', tr('Wybierz waluty w Ustawienia → Widżety')));
    for (const r of items) {
      const row = mk('div', 'wd-rate');
      row.title = r.tip;
      const a = mk('i', r.arrow === '▲' ? 'up' : r.arrow === '▼' ? 'down' : '', r.arrow);
      row.append(mk('b', '', r.sym), mk('span', '', fmtPl(r.val, r.d)), a);
      box.append(row);
    }
    el.append(box);
  },

  countdown(el, it) {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const list = (S().countdowns || []).map(c => ({ c, d: cdTarget(c, today) }))
      .map(x => ({ ...x, days: Math.round((x.d - today) / DAY_MS) })).filter(x => x.days >= 0).sort((a, b) => a.days - b.days);
    widgetHead(el, '⏳', tr('Odliczanie'));
    if (!list.length) return widgetMsg(el, tr('Dodaj daty do odliczania.'), tr('Dodaj'), () => openSettings('widgets'));
    const ul = mk('ul', 'wd-cd');
    for (const { c, d, days } of list.slice(0, Math.max(1, it.h * 3 - 1))) {
      const li = mk('li', days === 0 ? 'today' : days <= 7 ? 'soon' : '');
      li.title = d.toLocaleDateString(LOCALE(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      li.append(mk('span', '', c.name), mk('b', '', days === 0 ? tr('dziś!') : days === 1 ? tr('jutro') : tr('za {0} dni', days)));
      ul.append(li);
    }
    el.append(ul);
  },

  server: serverWidget((d, o) => nasSecServer(d, o), '🖥', tr('Serwer')),
  docker: serverWidget((d, o) => nasSecDocker(d, o), '🐳', tr('Kontenery')),
  services: serverWidget((d, o) => nasSecServices(d, o), '🟢', tr('Usługi')),
  downloads: serverWidget((d, o) => nasSecDownloads(d, o), '⬇️', tr('Pobieranie'))
};

function tickClockWidget(el, it) {
  const now = new Date();
  const sec = !!it.o?.sec;
  const t = el.querySelector('.wd-clock-time'), d = el.querySelector('.wd-clock-date');
  if (!t) return;
  t.textContent = now.toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });
  d.textContent = now.toLocaleDateString(LOCALE(), { weekday: 'long', day: 'numeric', month: 'long' });
}

function widgetHasOptions(it) {
  return ['clock', 'weather', 'rates', 'countdown', 'server', 'docker', 'services', 'downloads'].includes(it.kind) || it.kind.startsWith('i:');
}
function widgetOptions(it, x, y) {
  if (it.kind.startsWith('i:')) {
    const k = it.kind.slice(2), def = INTEGRATIONS[k];
    const vs = def?.views?.() || [];
    if (!vs.length) return openIntegModal(k, it);
    const items = [{ text: tr('Widok') }];
    for (const v of vs) items.push({ label: ((it.o?.view || vs[0].v) === v.v ? '● ' : '   ') + v.label, action: () => { it.o = { ...(it.o || {}), view: v.v }; save(); dashRefreshItem(it.id); } });
    items.push('-', { label: tr('⚙ Połączenie…'), action: () => openIntegModal(k, it) });
    return showMenu(x, y, items);
  }
  const items = [];
  if (it.kind === 'clock') items.push({ label: it.o?.sec ? tr('Ukryj sekundy') : tr('Pokazuj sekundy'), action: () => { it.o = { ...(it.o || {}), sec: !it.o?.sec }; save(); dashRefresh('clock'); } });
  if (it.kind === 'weather') items.push({ label: tr('Zmień miejscowość…'), action: () => openSettings('weather') });
  if (it.kind === 'rates' || it.kind === 'countdown') items.push({ label: tr('Ustawienia…'), action: () => openSettings('widgets') });
  if (it.kind === 'server') items.push({ label: it.o?.chart ? tr('Ukryj wykres') : tr('📈 Pokaż wykres (ostatnia godzina)'), action: () => { it.o = { ...(it.o || {}), chart: !it.o?.chart }; save(); dashRefresh('server'); } });
  if (WIDGETS[it.kind]?.server) items.push({ label: tr('Ustawienia serwera…'), action: openNasSettings });
  showMenu(x, y, items);
}

function startDashTimer() {
  clearInterval(dashTimer);
  dashTimer = setInterval(() => {
    if (!isDash() || document.hidden) return;
    document.querySelectorAll('#grid .dash-widget[data-kind="clock"]').forEach(el => { const it = findDashItem(el.dataset.id); if (it) tickClockWidget(el, it); });
  }, 1000);
}

function bindDash() {
  $('#btn-dash-edit').onclick = () => toggleDashEdit();
  $('#dash-done').onclick = () => toggleDashEdit(false);
  $('#dash-add-widget').onclick = e => {
    e.stopPropagation();
    const g = currentGroup(); ensureDash(g);
    dashAddMenu(g, g.dash.sections[0], e.clientX, e.clientY - 10);
  };
  $('#dash-add-sec').onclick = () => { const g = currentGroup(); ensureDash(g); dashNewSection(g); };
  $('#dash-cancel').onclick = () => toggleDashEdit(false, true);
  $('#dash-wiz').onclick = () => openDashWiz();
  $('#dash-save').onclick = dashSaveLayout;
  $('#dash-restore').onclick = dashRestoreLayout;
  $('#dash-cols-minus').onclick = () => dashSetCols(-1);
  $('#dash-cols-plus').onclick = () => dashSetCols(1);
  let rt;
  window.addEventListener('resize', () => {
    if (!isDash()) return;
    clearTimeout(rt);
    rt = setTimeout(() => { const grid = $('#grid'); const m = dashMetrics(grid); if (String(Math.round(m.colW)) !== grid.dataset.colw) renderGrid(false); }, 120);
  });
  startDashTimer();
}

/* ---------- usługi domowe podłączane bezpośrednio (adres + klucz API) ---------- */
// Dane logowania leżą w chrome.storage.local pod „integ_<id widżetu>” – nie w danych synchronizowanych.
var INTEG_MIN = [2, 1];
var INTEG_DEF = [3, 2];
var integCache = {};          // id widżetu -> { at, data, error }
var integTimer = null;
var integBusy = new Set();

const fmtSpeed = n => fmtBytes(n) + '/s';
const integBase = u => String(u || '').trim().replace(/\/+$/, '');

// Usługa widzi zapytanie z adresu chrome-extension://…, a qBittorrent i część innych odrzuca obce „Origin”.
// Regułą declarativeNetRequest usuwamy nagłówki Origin i Referer – tylko dla zapytań Mojej Karty do tego adresu.
async function integAllowOrigin(base) {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) return;
  try {
    const u = new URL(base);
    const filter = `|${u.protocol}//${u.host}/`;
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    if (rules.some(r => r.condition.urlFilter === filter)) return;
    const id = rules.reduce((m, r) => Math.max(m, r.id), 1000) + 1;
    await chrome.declarativeNetRequest.updateDynamicRules({
      addRules: [{
        id, priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }, { header: 'referer', operation: 'remove' }] },
        condition: { urlFilter: filter, initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest', 'other'] }
      }]
    });
  } catch (e) { console.warn('dnr', e); }
}

async function integFetch(url, opts = {}) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), opts.timeout || 10000);
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'include', ...opts, signal: ctl.signal });
    return r;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(tr('Usługa nie odpowiada'));
    throw new Error(tr('Nie można połączyć się z {0} – sprawdź adres i czy usługa działa', (() => { try { return new URL(url).host; } catch { return url; } })()));
  } finally { clearTimeout(tm); }
}

/* --- qBittorrent --- */
const QB_STATE = s => /^(downloading|forcedDL|metaDL|forcedMetaDL)$/.test(s) ? 'downloading'
  : /^(pausedDL|stoppedDL)$/.test(s) ? 'paused'
  : /^(uploading|forcedUP|stalledUP|queuedUP)$/.test(s) ? 'seeding'
  : /^(pausedUP|stoppedUP)$/.test(s) ? 'done'
  : /^(queuedDL|stalledDL|allocating|moving)$/.test(s) ? 'waiting'
  : /^(checkingDL|checkingUP|checkingResumeData)$/.test(s) ? 'checking'
  : /error|missingFiles/.test(s) ? 'error' : s;

async function qbReq(conf, path, body) {
  const base = integBase(conf.url);
  const headers = {};
  if (conf.key) headers.Authorization = 'Bearer ' + conf.key.trim();
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  let r = await integFetch(base + path, { method: body ? 'POST' : 'GET', headers, body });
  if ((r.status === 401 || r.status === 403) && !conf.key && conf.user) {
    const l = await integFetch(base + '/api/v2/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: conf.user, password: conf.pass || '' })
    });
    const t = await l.text();
    if (l.status === 403) throw new Error(tr('qBittorrent zablokował logowanie (zbyt wiele prób) – odczekaj chwilę'));
    if (!/ok/i.test(t)) throw new Error(tr('Zły login lub hasło'));
    r = await integFetch(base + path, { method: body ? 'POST' : 'GET', headers, body });
  }
  if (r.status === 401 || r.status === 403) throw new Error(conf.key ? tr('Zły klucz API (albo qBittorrent starszy niż 5.2 – użyj loginu i hasła)') : tr('Brak dostępu – podaj klucz API albo login i hasło'));
  if (!r.ok) throw new Error('qBittorrent: HTTP ' + r.status);
  return r;
}

var INTEGRATIONS = {
  qbit: {
    name: 'qBittorrent', icon: '🧲', def: [3, 2], min: [2, 1],
    hint: () => tr('Adres panelu WWW qBittorrenta (Opcje → Interfejs WWW). Klucz API wygenerujesz w qBittorrencie 5.2 lub nowszym: Opcje → Interfejs WWW → Klucz API. Dla starszej wersji wpisz login i hasło.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:8080', req: true },
      { k: 'key', label: tr('Klucz API'), ph: 'qbt_…', type: 'password' },
      { k: 'user', label: tr('Login'), ph: 'admin', adv: true },
      { k: 'pass', label: tr('Hasło'), type: 'password', adv: true }
    ],
    advLabel: () => tr('Starszy qBittorrent (przed 5.2): login i hasło'),
    every: 5000,
    async load(conf) {
      const [tor, tr2] = await Promise.all([
        qbReq(conf, '/api/v2/torrents/info?sort=added_on&reverse=true').then(r => r.json()),
        qbReq(conf, '/api/v2/transfer/info').then(r => r.json()).catch(() => null)
      ]);
      return {
        dl: tr2?.dl_info_speed || 0, up: tr2?.up_info_speed || 0,
        tasks: (tor || []).map(t => ({ id: t.hash, name: t.name, size: t.size || t.total_size || 0, progress: t.progress || 0, dlspeed: t.dlspeed || 0, upspeed: t.upspeed || 0, eta: t.eta, state: QB_STATE(t.state) }))
      };
    },
    async add(conf, url) { await qbReq(conf, '/api/v2/torrents/add', new URLSearchParams({ urls: url })); },
    async toggle(conf, task) {
      const stop = !['paused', 'done'].includes(task.state);
      const form = new URLSearchParams({ hashes: task.id });
      try { await qbReq(conf, stop ? '/api/v2/torrents/stop' : '/api/v2/torrents/start', form); }
      catch (e) { if (!/HTTP 404/.test(e.message)) throw e; await qbReq(conf, stop ? '/api/v2/torrents/pause' : '/api/v2/torrents/resume', form); }
    },
    render(el, it, d, conf) {
      const head = widgetHead(el, '🧲', 'qBittorrent');
      const sp = mk('span', 'wd-extra', `↓ ${fmtSpeed(d.dl)}  ↑ ${fmtSpeed(d.up)}`);
      head.append(sp);
      head.classList.add('wd-link');
      head.title = tr('Otwórz qBittorrent');
      head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const order = { downloading: 0, checking: 1, waiting: 2, paused: 3, error: 4, seeding: 5, done: 6 };
      const list = [...d.tasks].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));
      const active = d.tasks.filter(t => t.state === 'downloading').length;
      if (it.w >= 3) {
        const stats = mk('div', 'wd-qb-stats');
        stats.append(mk('span', '', tr('{0} pobiera', active)), mk('span', '', tr('{0} udostępnia', d.tasks.filter(t => t.state === 'seeding').length)), mk('span', '', tr('{0} razem', d.tasks.length)));
        el.append(stats);
      }
      if (it.h >= 2) {
        const f = mk('form', 'nas-add wd-qb-add');
        const inp = mk('input'); inp.type = 'text'; inp.placeholder = tr('Wklej link albo magnet i naciśnij Enter');
        const go = mk('button', 'btn primary', '+'); go.type = 'submit'; go.title = tr('Dodaj');
        f.append(inp, go);
        f.onsubmit = async ev => {
          ev.preventDefault();
          const url = inp.value.trim(); if (!url) return;
          go.disabled = true;
          try { await INTEGRATIONS.qbit.add(conf, url); inp.value = ''; toast(tr('Dodano do qBittorrenta')); integRefresh(it.id); }
          catch (e) { toast(e.message); } finally { go.disabled = false; }
        };
        el.append(f);
      }
      const ul = mk('ul', 'nas-list nas-dl wd-qb-list');
      const L = DL_STATUS();
      for (const t of list.slice(0, 50)) {
        const li = mk('li');
        const top = mk('div', 'nas-dl-top');
        top.append(mk('span', 'nas-name', t.name));
        const btn = mk('button', 'icon-btn mini wd-qb-btn', ['paused', 'done'].includes(t.state) ? '▶' : '⏸');
        btn.type = 'button';
        btn.title = ['paused', 'done'].includes(t.state) ? tr('Wznów') : tr('Wstrzymaj');
        btn.onclick = async () => { btn.disabled = true; try { await INTEGRATIONS.qbit.toggle(conf, t); integRefresh(it.id); } catch (e) { toast(e.message); btn.disabled = false; } };
        top.append(btn);
        top.title = t.name;
        const pct = Math.floor(t.progress * 100);
        const bar = mk('div', 'nas-bar'); const fill = mk('i'); fill.style.width = pct + '%';
        if (t.state === 'error') fill.classList.add('bad'); else if (t.state === 'seeding' || t.state === 'done') fill.classList.add('ok');
        bar.append(fill);
        const info = [L[t.state] || t.state, pct + '%', t.state === 'downloading' && t.dlspeed ? '↓ ' + fmtSpeed(t.dlspeed) : '', t.state === 'seeding' && t.upspeed ? '↑ ' + fmtSpeed(t.upspeed) : '',
          t.state === 'downloading' && t.eta > 0 && t.eta < 8640000 ? fmtUptime(t.eta) : '', fmtBytes(t.size)].filter(Boolean).join(' · ');
        li.append(top, bar, mk('div', 'nas-dim', info));
        ul.append(li);
      }
      if (!list.length) ul.append(mk('li', 'nas-dim', tr('Brak torrentów')));
      el.append(ul);
    }
  }
};

const integKind = it => (it?.t === 'w' && it.kind?.startsWith('i:')) ? it.kind.slice(2) : null;
const integConf = async id => (await chrome.storage.local.get('integ_' + id))['integ_' + id] || null;

function integrationMenuItems(g, sec) {
  return Object.entries(INTEGRATIONS).map(([k, d]) => ({
    label: `${d.icon}  ${d.name}`,
    action: () => openIntegModal(k, null, g, sec)
  }));
}

// okno: adres + klucz; przy nowym widżecie po zapisaniu wstawia go do sekcji
async function openIntegModal(kind, it, g, sec, opts = {}) {
  const def = INTEGRATIONS[kind];
  const tile = opts.tile || null;
  const confId = tile ? svcId(tile) : it?.id;
  const conf = confId ? (await integConf(confId)) || {} : {};
  if (tile && !conf.url && /^https?:/i.test(tile.url)) { try { const u = new URL(tile.url); conf.url = u.origin + (kind === 'pihole' || kind === 'adguard' ? '' : u.pathname.replace(/\/(web|admin)\/?.*$/i, '').replace(/\/+$/, '')); } catch {} }
  $('#integ-title').textContent = `${def.icon} ${def.name}`;
  $('#integ-hint').textContent = def.hint();
  const box = $('#integ-fields');
  box.textContent = '';
  // nowy widżet tej samej rodziny (np. kolejny Synology) – podpowiedz zapisany adres i login
  if (!it && def.family && !conf.key && !conf.pass) {
    const host = u => { try { return new URL(u).host; } catch { return ''; } };
    const ids = [];
    for (const gg of data.groups) {
      for (const x of gg.dash?.items || []) { const k = integKind(x); if (k && INTEGRATIONS[k]?.family === def.family) ids.push(x.id); }
      for (const t of gg.tiles) if (t.svc?.kind && INTEGRATIONS[t.svc.kind]?.family === def.family && (!tile || t.id !== tile.id)) ids.push(svcId(t));
    }
    for (const id of ids) {
      const other = await integConf(id);
      if (!other?.url || (conf.url && host(other.url) !== host(conf.url))) continue;
      for (const key of ['url', 'user', 'pass', 'key']) if (other[key] && !conf[key]) conf[key] = other[key];
      break;
    }
  }
  for (const f of def.fields()) {
    if (f.type === 'icon') {
      const lab = mk('div', 'integ-label', f.label);
      box.append(lab);
      iconField(box, conf.icon, () => box.querySelector('[data-k="name"]')?.value.trim(), () => box.querySelector('[data-k="url"]')?.value.trim());
      continue;
    }
    const lab = mk('label', '', f.label);
    const inp = mk('input');
    inp.type = f.type || 'text'; inp.placeholder = f.ph || ''; inp.dataset.k = f.k; inp.value = conf[f.k] || '';
    inp.autocomplete = 'off'; inp.spellcheck = false;
    if (f.req) inp.required = true;
    lab.append(inp);
    if (f.adv) {
      let det = box.querySelector('details.integ-adv');
      if (!det) { det = mk('details', 'integ-adv'); det.append(mk('summary', '', def.advLabel ? def.advLabel() : tr('Więcej'))); box.append(det); }
      det.append(lab);
      if (inp.value) det.open = true;
    } else box.append(lab);
  }
  const views = [...(tile ? [TILE_VIEW_ICON()] : []), ...(def.views?.() || [])];
  if (views.length > 1 || tile) {
    const lab = mk('label', '', tile ? tr('Wygląd kafelka') : tr('Widok'));
    const sel = mk('select');
    sel.dataset.view = '1';
    for (const v of views) { const o = mk('option', '', v.label); o.value = v.v; sel.append(o); }
    sel.value = (tile ? tile.svc?.view : it?.o?.view) || (tile ? (def.views?.()[0]?.v || 'icon') : views[0].v);
    lab.append(sel);
    box.prepend(lab);
  }
  if (tile) $('#integ-title').textContent = `${def.icon} ${def.name} – ${tile.title}`;
  const st = $('#integ-status');
  st.textContent = ''; st.className = 'integ-status';
  const read = () => {
    const c = {};
    box.querySelectorAll('input[data-k]').forEach(i => { c[i.dataset.k] = i.value.trim(); });
    if (c.url && !/^https?:\/\//i.test(c.url)) c.url = 'http://' + c.url;
    if (c.url) c.url = integBase(c.url);
    return c;
  };
  const test = async () => {
    const c = read();
    if (!c.url) { st.textContent = tr('Wpisz adres usługi.'); st.className = 'integ-status bad'; return false; }
    st.textContent = tr('Sprawdzam połączenie…'); st.className = 'integ-status';
    await integAllowOrigin(c.url);
    try {
      const d = await def.load(c);
      if (d && d.up === false) throw new Error(d.auth ? tr('Zły login, hasło albo klucz API (kod {0})', d.code) : (d.error || tr('Nie odpowiada (kod {0})', d.code)));
      st.textContent = tr('Działa! {0}', def.summary ? def.summary(d) : (d.tasks ? tr('Torrenty: {0}', d.tasks.length) : ''));
      st.className = 'integ-status ok';
      return { c, d };
    } catch (e) { st.textContent = e.message; st.className = 'integ-status bad'; return false; }
  };
  $('#integ-test').onclick = test;
  $('#integ-form').onsubmit = async e => {
    e.preventDefault();
    const res = await test();
    const c = read();
    if (!res && !confirm(tr('Nie udało się połączyć. Zapisać mimo to?'))) return;
    const view = box.querySelector('select[data-view]')?.value;
    if (tile) {
      const real = findItem(data, tile.id).item;
      if (real) real.svc = { kind, view: view || 'icon' };
      await chrome.storage.local.set({ ['integ_' + svcId(tile)]: c });
      integConfMem[svcId(tile)] = c;
      if (res) integCache[svcId(tile)] = { at: Date.now(), data: res.d }; else delete integCache[svcId(tile)];
      closeModals(); save(); render();
      return;
    }
    let item = it;
    if (!item) {
      item = { id: uid(), t: 'w', kind: 'i:' + kind, w: def.def[0], h: def.def[1], s: sec.id, o: { view, host: (() => { try { return new URL(c.url).host; } catch { return ''; } })() } };
      g.dash.items.push(item);
    } else item.o = { ...(item.o || {}), view, host: (() => { try { return new URL(c.url).host; } catch { return ''; } })() };
    await chrome.storage.local.set({ ['integ_' + item.id]: c });
    integConfMem[item.id] = c;
    if (res) integCache[item.id] = { at: Date.now(), data: res.d };
    else delete integCache[item.id];
    closeModals();
    save(); renderGrid(false);
    scheduleInteg();
  };
  openModal('#integ-modal');
  setTimeout(() => box.querySelector('input')?.focus(), 50);
}

async function integRefresh(id) {
  if (integBusy.has(id)) return;
  const tgt = resolveInteg(id);
  const kind = tgt?.kind;
  if (!kind || !INTEGRATIONS[kind]) return;
  const conf = await integConf(id);
  if (!conf?.url) { integCache[id] = { error: 'noconf' }; dashRefreshItem(id); return; }
  integConfMem[id] = conf;
  integBusy.add(id);
  try {
    const data = await INTEGRATIONS[kind].load(conf);
    integCache[id] = { at: Date.now(), data };
    if (kind === 'syno') pushHist(id, { cpu: data.cpu, mem: data.mem?.pct ?? null, rx: data.rx, tx: data.tx });
    if (kind === 'proxmox' && data.nodes.length) pushHist(id, { cpu: data.nodes.reduce((a, n) => a + n.cpu, 0) / data.nodes.length, mem: data.nodes.reduce((a, n) => a + (n.maxmem ? n.mem * 100 / n.maxmem : 0), 0) / data.nodes.length });
  } catch (e) {
    integCache[id] = { ...(integCache[id] || {}), at: Date.now(), error: e.message || String(e) };
  } finally { integBusy.delete(id); }
  dashRefreshItem(id);
}
function dashRefreshItem(id) {
  if (id.startsWith('t_')) {
    const t = findItem(data, id.slice(2)).item;
    if (!t) return;
    const w = document.querySelector(`#grid .dash-widget[data-id="${id}"]`);
    if (w) { const di = findDashItem(w.closest('.dash-item')?.dataset.id); renderWidget(w, svcItem(t, di?.w || 2, di?.h || 2)); return; }
    const old = document.querySelector(`#grid .dash-tile[data-id="${t.id}"], #grid > a.tile[data-id="${t.id}"]`);
    if (!old) return;
    const nu = old.classList.contains('dash-tile') ? dashTile(t) : tileEl(t, null);
    if (!nu.classList.contains('dash-tile')) { nu.style.cssText = old.style.cssText; old.querySelector('.key-hint') && nu.append(old.querySelector('.key-hint')); }
    old.replaceWith(nu);
    return;
  }
  const el = document.querySelector(`#grid .dash-widget[data-id="${id}"]`);
  const it = findDashItem(id);
  if (el && it) renderWidget(el, it);
}

function refreshInteg(force) {
  if (document.hidden && !force) return;
  for (const { id, kind } of integTargets()) {
    const c = integCache[id];
    const every = INTEGRATIONS[kind].every || 15000;
    if (force || !c?.at || Date.now() - c.at >= every - 500) integRefresh(id);
  }
}
function scheduleInteg() {
  clearInterval(integTimer); integTimer = null;
  if (!integTargets().length) return;
  integTimer = setInterval(() => refreshInteg(false), 5000);
  refreshInteg(false);
}

function renderIntegWidget(el, it) {
  const kind = integKind(it);
  const def = INTEGRATIONS[kind];
  if (!def) return widgetMsg(el, tr('Nieznana usługa'));
  const c = integCache[it.id];
  if (c?.error === 'noconf') return widgetMsg(el, tr('Podaj adres i klucz usługi {0}.', def.name), tr('Ustaw'), () => openIntegModal(kind, it));
  if (!c?.data) {
    if (c?.error) return widgetMsg(el, `${def.icon} ${def.name}: ${c.error}`, tr('Ustawienia'), () => openIntegModal(kind, it));
    widgetMsg(el, tr('Łączę z {0}…', def.name));
    integRefresh(it.id);
    return;
  }
  integConf(it.id).then(conf => {
    if (!el.isConnected) return;
    el.textContent = '';
    def.render(el, it, c.data, conf || {});
    if (c.error) el.append(mk('p', 'nas-dim wd-stale', tr('Brak połączenia – dane sprzed chwili') + ` (${c.error})`));
  });
}

/* ---------- Synology DSM (bezpośrednio: adres + login i hasło) ---------- */
var dsmSessions = {};          // „adres|login” -> { apis, sid }
const DSM_ERR = { 400: () => tr('Zły login lub hasło'), 401: () => tr('Konto jest wyłączone'), 402: () => tr('Konto nie ma uprawnień'),
  403: () => tr('Konto ma weryfikację dwuetapową – użyj osobnego konta bez niej'), 406: () => tr('Konto ma weryfikację dwuetapową – użyj osobnego konta bez niej'),
  105: () => tr('Brak uprawnień – te dane wymagają konta administratora'), 407: () => tr('DSM zablokował adres po zbyt wielu próbach logowania') };

async function dsmApi(conf, api, method, params = {}, retry = true) {
  const base = integBase(conf.url);
  const s = dsmSessions[base + '|' + conf.user] ||= {};
  if (!s.apis) {
    const r = await integFetch(`${base}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=all`, { credentials: 'omit' });
    const j = await r.json().catch(() => null);
    if (!j?.success) throw new Error(tr('To nie wygląda na Synology DSM – sprawdź adres i port (zwykle 5000 albo 5001)'));
    s.apis = j.data;
  }
  const info = s.apis[api];
  if (!info) throw new Error(tr('Ten serwer nie ma usługi {0}', api.replace(/^SYNO\./, '')));
  if (!s.sid && api !== 'SYNO.API.Auth') {
    const auth = s.apis['SYNO.API.Auth'];
    const d = await dsmApi(conf, 'SYNO.API.Auth', 'login', { version: Math.min(auth?.maxVersion || 6, 6), account: conf.user || '', passwd: conf.pass || '', session: 'MojaKarta', format: 'sid' }, false);
    s.sid = d.sid;
  }
  const q = new URLSearchParams();
  q.set('api', api); q.set('version', String(params.version || info.maxVersion)); q.set('method', method);
  for (const [k, v] of Object.entries(params)) if (k !== 'version' && v != null) q.set(k, String(v));
  if (api !== 'SYNO.API.Auth') q.set('_sid', s.sid);
  const r = await integFetch(`${base}/webapi/${info.path}`, { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: q });
  const j = await r.json().catch(() => null);
  if (!j) throw new Error(tr('DSM: zła odpowiedź'));
  if (!j.success) {
    const code = j.error?.code;
    if (retry && [105, 106, 107, 119].includes(code) && api !== 'SYNO.API.Auth') { s.sid = null; return dsmApi(conf, api, method, params, false); }
    throw new Error((DSM_ERR[code] || (() => tr('DSM: błąd {0}', code)))());
  }
  return j.data;
}

const SYNO_FIELDS = () => [
  { k: 'url', label: tr('Adres DSM'), ph: 'http://192.168.1.10:5000', req: true },
  { k: 'user', label: tr('Login'), ph: 'mojakarta', req: true },
  { k: 'pass', label: tr('Hasło'), type: 'password' }
];
const SYNO_HINT = () => tr('Adres panelu DSM, np. http://192.168.1.10:5000. Przy https://…:5001 otwórz go raz w przeglądarce i zaakceptuj certyfikat. Użyj osobnego konta bez weryfikacji dwuetapowej; stan dysków i obciążenie wymagają konta z grupy administrators.');
const synoOpen = conf => () => chrome.tabs.create({ url: integBase(conf.url) });

Object.assign(INTEGRATIONS, {
  syno: {
    name: tr('Synology – system'), icon: '🖥', family: 'syno', def: [3, 2], min: [2, 1], every: 10000,
    hint: SYNO_HINT, fields: SYNO_FIELDS,
    summary: d => [d.model, d.dsm].filter(Boolean).join(' · '),
    async load(conf) {
      const [info, util] = await Promise.all([
        dsmApi(conf, 'SYNO.DSM.Info', 'getinfo', { version: 2 }).catch(e => ({ _err: e.message })),
        dsmApi(conf, 'SYNO.Core.System.Utilization', 'get', { version: 1 }).catch(e => ({ _err: e.message }))
      ]);
      if (info._err && util._err) throw new Error(info._err);
      const cpu = util.cpu ? (Number(util.cpu.user_load) || 0) + (Number(util.cpu.system_load) || 0) + (Number(util.cpu.other_load) || 0) : null;
      const mem = util.memory ? { pct: Number(util.memory.real_usage), total: Number(util.memory.total_real) * 1024, avail: Number(util.memory.avail_real) * 1024 } : null;
      const net = (util.network || []).find(n => n.device === 'total') || null;
      return { model: info.model, dsm: info.version_string, temp: info.temperature ?? null, tempWarn: !!info.temperature_warn, uptime: info.uptime ?? null,
        cpu, mem, rx: net ? Number(net.rx) : null, tx: net ? Number(net.tx) : null, utilErr: util._err || null };
    },
    render(el, it, d, conf) {
      const head = widgetHead(el, '🖥', d.model || 'Synology', d.dsm || '');
      head.classList.add('wd-link'); head.title = tr('Otwórz DSM'); head.onclick = synoOpen(conf);
      const line = mk('div', 'wd-syno-line');
      const add = (txt, title, bad) => { if (!txt) return; const sp = mk('span', bad ? 'bad' : '', txt); sp.title = title; line.append(sp); };
      add(Number.isFinite(d.temp) ? '🌡 ' + d.temp + ' °C' : '', tr('Temperatura'), d.tempWarn);
      add(Number.isFinite(d.uptime) ? '⏱ ' + fmtUptime(d.uptime) : '', tr('Czas pracy'));
      if (d.rx != null && (it.w >= 3 || it.h >= 3)) add(`↓ ${fmtSpeed(d.rx)} ↑ ${fmtSpeed(d.tx)}`, tr('Sieć'));
      if (line.children.length) el.append(line);
      if (d.cpu != null) el.append(nasBar(tr('Procesor'), d.cpu, 0));
      if (d.mem) el.append(nasBar(tr('Pamięć'), d.mem.total - d.mem.avail, d.mem.total, `${fmtBytes(d.mem.total - d.mem.avail)} / ${fmtBytes(d.mem.total)}`));
      if (d.utilErr) el.append(mk('p', 'nas-dim nas-note', d.utilErr));
    }
  },
  'syno-storage': {
    name: tr('Synology – dyski'), icon: '💽', family: 'syno', def: [3, 2], min: [2, 1], every: 60000,
    hint: SYNO_HINT, fields: SYNO_FIELDS,
    summary: d => tr('Wolumeny: {0}, dyski: {1}', d.volumes.length, d.disks.length),
    async load(conf) {
      const s = await dsmApi(conf, 'SYNO.Storage.CGI.Storage', 'load_info', { version: 1 });
      return {
        volumes: (s.volumes || []).map(v => ({ name: (v.display_name || v.vol_path || v.id || '').replace(/^\//, ''), total: Number(v.size?.total) || 0, used: Number(v.size?.used) || 0, ok: !v.status || v.status === 'normal', status: v.status })),
        disks: (s.disks || []).map(k => ({ name: k.name || k.id, model: (k.model || '').trim(), temp: k.temp ?? null,
          ok: (!k.status || k.status === 'normal') && (!k.smart_status || /normal|safe/i.test(k.smart_status)) && !k.exceed_bad_sector_thr && !k.below_remain_life_thr }))
      };
    },
    render(el, it, d, conf) {
      const bad = d.disks.filter(k => !k.ok).length + d.volumes.filter(v => !v.ok).length;
      const head = widgetHead(el, '💽', tr('Dyski'), bad ? tr('{0} wymaga uwagi', bad) : tr('wszystko dobrze'));
      head.classList.add('wd-link'); head.onclick = synoOpen(conf);
      for (const v of d.volumes) el.append(nasBar(v.name + (v.ok ? '' : ' ⚠'), v.used, v.total, tr('{0} wolne z {1}', fmtBytes(v.total - v.used), fmtBytes(v.total))));
      if (it.h >= 2 && d.disks.length) {
        const ul = mk('ul', 'nas-list wd-scroll');
        for (const k of d.disks) {
          const li = mk('li');
          li.append(mk('i', 'dot ' + (k.ok ? 'ok' : 'bad')), mk('span', 'nas-name', k.name + (k.model && it.w >= 3 ? ' · ' + k.model : '')),
            mk('span', 'nas-dim', [Number.isFinite(k.temp) ? k.temp + ' °C' : '', k.ok ? tr('dobry') : tr('wymaga uwagi')].filter(Boolean).join(' · ')));
          ul.append(li);
        }
        el.append(ul);
      }
    }
  },
  'syno-ds': {
    name: tr('Synology – Download Station'), icon: '⬇️', family: 'syno', def: [3, 2], min: [2, 1], every: 5000,
    hint: () => tr('Adres panelu DSM, np. http://192.168.1.10:5000. Wystarczy zwykłe konto z dostępem do Download Station (bez weryfikacji dwuetapowej).'), fields: SYNO_FIELDS,
    summary: d => tr('Zadania: {0}', d.tasks.length),
    async load(conf) {
      const d = await dsmApi(conf, 'SYNO.DownloadStation.Task', 'list', { version: 1, additional: 'transfer' });
      const MAP = { waiting: 'waiting', downloading: 'downloading', paused: 'paused', finishing: 'downloading', finished: 'done', hash_checking: 'checking', seeding: 'seeding', filehosting_waiting: 'waiting', extracting: 'downloading', error: 'error' };
      const tasks = (d.tasks || []).map(t => {
        const size = Number(t.size) || 0, done = Number(t.additional?.transfer?.size_downloaded) || 0;
        return { id: t.id, name: t.title, size, progress: size ? done / size : 0, dlspeed: Number(t.additional?.transfer?.speed_download) || 0, upspeed: Number(t.additional?.transfer?.speed_upload) || 0, state: MAP[t.status] || t.status };
      });
      return { tasks, dl: tasks.reduce((s, t) => s + t.dlspeed, 0), up: tasks.reduce((s, t) => s + t.upspeed, 0) };
    },
    async add(conf, url) { await dsmApi(conf, 'SYNO.DownloadStation.Task', 'create', { version: 1, uri: url }); },
    async toggle(conf, t) { await dsmApi(conf, 'SYNO.DownloadStation.Task', ['paused', 'done'].includes(t.state) ? 'resume' : 'pause', { version: 1, id: t.id }); },
    render(el, it, d, conf) { renderTorrentList(el, it, d, conf, 'syno-ds', '⬇️', 'Download Station'); }
  },

  /* --- usługa dodana ręcznie: nazwa, adres, logowanie, ikona; kropka stanu --- */
  custom: {
    name: tr('Usługa (ręcznie)'), icon: '🔗', def: [1, 1], min: [1, 1], every: 60000,
    hint: () => tr('Dowolna strona lub usługa w domu. Moja Karta co minutę sprawdza, czy odpowiada. Login i hasło albo klucz API są potrzebne tylko wtedy, gdy usługa bez nich nie odpowiada.'),
    fields: () => [
      { k: 'name', label: tr('Nazwa'), ph: 'Jellyfin', req: true },
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:8096', req: true },
      { k: 'icon', label: tr('Ikona'), type: 'icon' },
      { k: 'user', label: tr('Login'), adv: true },
      { k: 'pass', label: tr('Hasło'), type: 'password', adv: true },
      { k: 'apiHeader', label: tr('Nagłówek klucza API'), ph: 'X-Api-Key', adv: true },
      { k: 'apiKey', label: tr('Klucz API'), type: 'password', adv: true }
    ],
    advLabel: () => tr('Logowanie (opcjonalnie)'),
    summary: d => tr('odpowiada w {0} ms', d.ms),
    async load(conf) {
      const headers = {};
      if (conf.apiKey) {
        const h = (conf.apiHeader || 'X-Api-Key').trim();
        headers[h] = /^authorization$/i.test(h) && !/\s/.test(conf.apiKey) ? 'Bearer ' + conf.apiKey : conf.apiKey;
      }
      if (conf.user) headers.Authorization = 'Basic ' + btoa(unescape(encodeURIComponent(conf.user + ':' + (conf.pass || ''))));
      const t0 = performance.now();
      let r;
      try { r = await integFetch(integBase(conf.url) + '/', { headers, credentials: 'omit', redirect: 'follow', timeout: 8000 }); }
      catch (e) { return { up: false, error: e.message, ms: null, at: Date.now() }; }
      const ms = Math.round(performance.now() - t0);
      if ((r.status === 401 || r.status === 403) && (conf.user || conf.apiKey)) return { up: false, code: r.status, ms, auth: true, at: Date.now() };
      return { up: r.status < 500, code: r.status, ms, at: Date.now() };
    },
    render(el, it, d, conf) {
      el.classList.add('w-custom');
      const a = mk('a', 'dash-tile');
      a.href = integBase(conf.url) || '#';
      if (S().openInNewTab) { a.target = '_blank'; a.rel = 'noopener'; }
      a.title = `${conf.name || ''}\n${conf.url || ''}` + (d.ms != null ? `\n${d.ms} ms` : '');
      a.addEventListener('click', e => { if (dashEdit) e.preventDefault(); });
      const ic = mk('div', 'dash-icon');
      if (conf.icon) { const im = mk('img'); im.src = conf.icon; im.alt = ''; im.draggable = false; im.onerror = () => im.replaceWith(favImg(conf.url, { url: conf.url })); ic.append(im); }
      else ic.append(favImg(conf.url, { url: conf.url }));
      a.append(mk('div', 'dash-name', conf.name || conf.url), ic);
      const dot = mk('i', 'dash-dot ' + (d.up ? 'ok' : 'bad'));
      dot.title = d.up ? tr('Działa – odpowiada w {0} ms', d.ms) : d.auth ? tr('Zły login, hasło albo klucz API (kod {0})', d.code) : (d.error || tr('Nie odpowiada (kod {0})', d.code));
      a.append(dot);
      el.append(a);
    }
  }
});
INTEGRATIONS.qbit.family = 'qbit';

// wspólna lista pobierania (qBittorrent, Download Station)
function renderTorrentList(el, it, d, conf, kind, icon, title) {
  const def = INTEGRATIONS[kind];
  const head = widgetHead(el, icon, title);
  head.append(mk('span', 'wd-extra', `↓ ${fmtSpeed(d.dl)}  ↑ ${fmtSpeed(d.up)}`));
  head.classList.add('wd-link');
  head.title = tr('Otwórz {0}', title);
  head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
  const order = { downloading: 0, checking: 1, waiting: 2, paused: 3, error: 4, seeding: 5, done: 6 };
  const list = [...d.tasks].sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9));
  if (it.w >= 3) {
    const stats = mk('div', 'wd-qb-stats');
    stats.append(mk('span', '', tr('{0} pobiera', d.tasks.filter(t => t.state === 'downloading').length)), mk('span', '', tr('{0} udostępnia', d.tasks.filter(t => t.state === 'seeding').length)), mk('span', '', tr('{0} razem', d.tasks.length)));
    el.append(stats);
  }
  if (it.h >= 2 && def.add) {
    const f = mk('form', 'nas-add wd-qb-add');
    const inp = mk('input'); inp.type = 'text'; inp.placeholder = tr('Wklej link albo magnet i naciśnij Enter');
    const go = mk('button', 'btn primary', '+'); go.type = 'submit'; go.title = tr('Dodaj');
    f.append(inp, go);
    f.onsubmit = async ev => {
      ev.preventDefault();
      const url = inp.value.trim(); if (!url) return;
      go.disabled = true;
      try { await def.add(conf, url); inp.value = ''; toast(tr('Dodano do pobierania')); integRefresh(it.id); }
      catch (e) { toast(e.message); } finally { go.disabled = false; }
    };
    el.append(f);
  }
  const ul = mk('ul', 'nas-list nas-dl wd-qb-list');
  const L = DL_STATUS();
  for (const t of list.slice(0, 50)) {
    const li = mk('li');
    const top = mk('div', 'nas-dl-top');
    top.append(mk('span', 'nas-name', t.name));
    if (def.toggle) {
      const paused = ['paused', 'done'].includes(t.state);
      const btn = mk('button', 'icon-btn mini wd-qb-btn', paused ? '▶' : '⏸');
      btn.type = 'button';
      btn.title = paused ? tr('Wznów') : tr('Wstrzymaj');
      btn.onclick = async () => { btn.disabled = true; try { await def.toggle(conf, t); integRefresh(it.id); } catch (e) { toast(e.message); btn.disabled = false; } };
      top.append(btn);
    }
    top.title = t.name;
    const pct = Math.floor((t.progress || 0) * 100);
    const bar = mk('div', 'nas-bar'); const fill = mk('i'); fill.style.width = pct + '%';
    if (t.state === 'error') fill.classList.add('bad'); else if (t.state === 'seeding' || t.state === 'done') fill.classList.add('ok');
    bar.append(fill);
    const info = [L[t.state] || t.state, pct + '%', t.state === 'downloading' && t.dlspeed ? '↓ ' + fmtSpeed(t.dlspeed) : '', t.state === 'seeding' && t.upspeed ? '↑ ' + fmtSpeed(t.upspeed) : '',
      t.state === 'downloading' && t.eta > 0 && t.eta < 8640000 ? fmtUptime(t.eta) : '', t.size ? fmtBytes(t.size) : ''].filter(Boolean).join(' · ');
    li.append(top, bar, mk('div', 'nas-dim', info));
    ul.append(li);
  }
  if (!list.length) ul.append(mk('li', 'nas-dim', tr('Nic się teraz nie pobiera')));
  el.append(ul);
}
INTEGRATIONS.qbit.render = (el, it, d, conf) => renderTorrentList(el, it, d, conf, 'qbit', '🧲', 'qBittorrent');

/* ---------- wyszukiwarka ikon (biblioteka dashboard-icons) ---------- */
const ICON_CDN = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons';
var iconIndex = null;
async function loadIconIndex() {
  if (iconIndex) return iconIndex;
  const c = (await chrome.storage.local.get('iconIndex')).iconIndex;
  if (c?.list?.length && Date.now() - c.at < 7 * 864e5) return (iconIndex = c.list);
  const r = await fetch(ICON_CDN + '/tree.json');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const names = new Set();
  for (const f of [...(j.svg || []), ...(j.png || [])]) names.add(String(f).replace(/\.(svg|png|webp)$/i, ''));
  const list = [...names].sort();
  await chrome.storage.local.set({ iconIndex: { at: Date.now(), list, svg: (j.svg || []).length > 0 } });
  return (iconIndex = list);
}
function iconSearch(list, q) {
  q = iconSlug(q);
  if (!q) return [];
  const exact = [], starts = [], has = [];
  for (const n of list) {
    if (n === q) exact.push(n);
    else if (n.startsWith(q)) starts.push(n);
    else if (n.includes(q) || n.replace(/-/g, '').includes(q.replace(/-/g, ''))) has.push(n);
  }
  return [...exact, ...starts, ...has].slice(0, 48);
}

// pole „Ikona” w oknie usługi: podgląd + wyszukiwarka + favicon + plik + adres obrazu
function iconField(container, value, getName, getUrl) {
  const wrap = mk('div', 'icon-field');
  const prev = mk('div', 'icon-prev');
  const hidden = mk('input'); hidden.type = 'hidden'; hidden.dataset.k = 'icon'; hidden.value = value || '';
  const setIcon = src => {
    hidden.value = src || '';
    prev.textContent = '';
    if (src) { const im = mk('img'); im.src = src; im.alt = ''; prev.append(im); }
    else prev.append(mk('span', 'nas-dim', tr('brak')));
  };
  setIcon(value);
  const search = mk('input'); search.type = 'text'; search.placeholder = tr('Szukaj ikony, np. jellyfin, plex, proxmox…'); search.className = 'icon-q';
  const results = mk('div', 'icon-results');
  const btns = mk('div', 'icon-btns');
  const b = (label, fn) => { const x = mk('button', 'btn small-btn', label); x.type = 'button'; x.onclick = fn; btns.append(x); };
  const file = mk('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
  file.onchange = () => {
    const f = file.files?.[0]; if (!f) return;
    if (f.size > 1.5e6) { toast(tr('Plik jest za duży (maks. 1,5 MB)')); return; }
    const rd = new FileReader(); rd.onload = () => setIcon(rd.result); rd.readAsDataURL(f);
  };
  b(tr('🌐 Ikona strony'), () => { const u = getUrl(); if (!u) return toast(tr('Najpierw wpisz adres')); try { setIcon(`https://www.google.com/s2/favicons?sz=128&domain_url=${encodeURIComponent(new URL(/^https?:/i.test(u) ? u : 'http://' + u).origin)}`); } catch {} });
  b(tr('📁 Z pliku…'), () => file.click());
  b(tr('🔗 Adres obrazu…'), () => { const u = prompt(tr('Adres obrazu (https://…)'), hidden.value.startsWith('data:') ? '' : hidden.value); if (u != null) setIcon(u.trim()); });
  b(tr('✕ Usuń'), () => setIcon(''));
  let tm;
  const run = async () => {
    const q = search.value.trim() || getName();
    results.textContent = '';
    if (!q) return;
    results.append(mk('span', 'nas-dim', tr('Szukam…')));
    let list;
    try { list = await loadIconIndex(); }
    catch { results.textContent = ''; results.append(mk('span', 'nas-dim', tr('Nie udało się pobrać biblioteki ikon – sprawdź internet.'))); return; }
    const found = iconSearch(list, q);
    results.textContent = '';
    if (!found.length) {
      results.append(mk('span', 'nas-dim', tr('Brak ikon dla „{0}”.', q) + ' '));
      const a = mk('a', '', tr('Szukaj w internecie'));
      a.href = 'https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(q + ' logo png transparent'); a.target = '_blank'; a.rel = 'noopener';
      results.append(a);
      return;
    }
    for (const n of found) {
      const bt = mk('button', 'icon-opt'); bt.type = 'button'; bt.title = n;
      const im = mk('img'); im.loading = 'lazy'; im.alt = n; im.src = `${ICON_CDN}/png/${n}.png`;
      im.onerror = () => { if (!im.dataset.svg) { im.dataset.svg = 1; im.src = `${ICON_CDN}/svg/${n}.svg`; } else bt.remove(); };
      bt.append(im);
      bt.onclick = () => setIcon(im.src);
      results.append(bt);
    }
  };
  search.oninput = () => { clearTimeout(tm); tm = setTimeout(run, 250); };
  search.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); run(); } };
  const top = mk('div', 'icon-top');
  top.append(prev, search);
  wrap.append(top, btns, results, hidden, file);
  container.append(wrap);
  setTimeout(() => { if (!value && getName()) { search.value = getName(); run(); } }, 50);
  return { run, search };
}

/* ---------- multimedia: Jellyfin, Emby, Plex ---------- */
const MEDIA_VIEWS = () => [
  { v: 'posters', label: tr('Ostatnio dodane – plakaty') },
  { v: 'list', label: tr('Ostatnio dodane – lista') },
  { v: 'playing', label: tr('Teraz odtwarzane') },
  { v: 'stats', label: tr('Biblioteka – liczby') }
];
const fmtNum = n => Number(n || 0).toLocaleString(LOCALE());

async function jfReq(conf, path, emby) {
  const base = integBase(conf.url);
  const headers = { Accept: 'application/json' };
  if (emby) headers['X-Emby-Token'] = conf.key;
  else headers.Authorization = `MediaBrowser Client="Moja Karta", Device="Browser", DeviceId="moja-karta", Version="1.1", Token="${conf.key}"`;
  const r = await integFetch(base + path, { headers, credentials: 'omit' });
  if (r.status === 401 || r.status === 403) throw new Error(tr('Zły klucz API'));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function jellyfinLike(emby) {
  const NAME = emby ? 'Emby' : 'Jellyfin';
  return {
    name: NAME, icon: '🎬', family: NAME.toLowerCase(), def: [4, 2], min: [2, 1], every: 30000,
    hint: () => emby ? tr('Adres Emby, np. http://192.168.1.10:8096. Klucz API: Panel → Zaawansowane → Klucze API.')
      : tr('Adres Jellyfin, np. http://192.168.1.10:8096. Klucz API: Panel administracyjny → Klucze API → +.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:8096', req: true },
      { k: 'key', label: tr('Klucz API'), type: 'password', req: true },
      { k: 'user', label: tr('Użytkownik, którego bibliotekę pokazać (opcjonalnie)'), ph: tr('pierwszy administrator'), adv: true }
    ],
    advLabel: () => tr('Więcej'),
    views: MEDIA_VIEWS,
    summary: d => tr('Filmy: {0}, seriale: {1}', fmtNum(d.counts?.MovieCount), fmtNum(d.counts?.SeriesCount)),
    async load(conf) {
      const users = await jfReq(conf, '/Users', emby);
      const u = (conf.user && users.find(x => x.Name.toLowerCase() === conf.user.toLowerCase())) || users.find(x => x.Policy?.IsAdministrator) || users[0];
      if (!u) throw new Error(tr('Brak użytkowników na serwerze'));
      const q = `userId=${u.Id}&SortBy=DateCreated&SortOrder=Descending&IncludeItemTypes=Movie,Episode,Series,MusicAlbum&Recursive=true&Limit=16&Fields=DateCreated,ProductionYear&ImageTypeLimit=1&EnableTotalRecordCount=false`;
      const [items, sessions, counts] = await Promise.all([
        jfReq(conf, `/Items?${q}`, emby).catch(() => jfReq(conf, `/Users/${u.Id}/Items?${q.replace(/^userId=[^&]+&/, '')}`, emby)),
        jfReq(conf, '/Sessions?ActiveWithinSeconds=960', emby).catch(() => []),
        jfReq(conf, `/Items/Counts?userId=${u.Id}`, emby).catch(() => null)
      ]);
      const base = integBase(conf.url);
      const img = (id, tag) => id ? `${base}/Items/${id}/Images/Primary?fillHeight=360&quality=85${tag ? '&tag=' + tag : ''}` : null;
      const latest = (items.Items || []).map(i => ({
        id: i.Id,
        title: i.Type === 'Episode' ? (i.SeriesName || i.Name) : i.Name,
        sub: i.Type === 'Episode' ? `S${String(i.ParentIndexNumber || 0).padStart(2, '0')}E${String(i.IndexNumber || 0).padStart(2, '0')} · ${i.Name}` : (i.ProductionYear || ''),
        type: i.Type,
        poster: i.Type === 'Episode' ? img(i.SeriesId, i.SeriesPrimaryImageTag) : img(i.Id, i.ImageTags?.Primary),
        added: i.DateCreated ? Date.parse(i.DateCreated) : null,
        link: `${base}/web/index.html#!/details?id=${i.Type === 'Episode' && i.SeriesId ? i.SeriesId : i.Id}`
      }));
      const playing = (sessions || []).filter(s => s.NowPlayingItem).map(s => {
        const n = s.NowPlayingItem;
        return {
          user: s.UserName, device: s.DeviceName || s.Client, paused: !!s.PlayState?.IsPaused,
          title: n.Type === 'Episode' ? `${n.SeriesName} · S${String(n.ParentIndexNumber || 0).padStart(2, '0')}E${String(n.IndexNumber || 0).padStart(2, '0')}` : n.Name,
          progress: n.RunTimeTicks ? (s.PlayState?.PositionTicks || 0) / n.RunTimeTicks : 0,
          poster: n.Type === 'Episode' ? img(n.SeriesId) : img(n.Id)
        };
      });
      return { latest, playing, counts };
    },
    mini: (d, view) => mediaMini(d, view),
    render(el, it, d, conf) { renderMedia(el, it, d, conf, NAME, '🎬'); }
  };
}

async function plexReq(conf, path) {
  const base = integBase(conf.url);
  const r = await integFetch(base + path + (path.includes('?') ? '&' : '?') + 'X-Plex-Token=' + encodeURIComponent(conf.key), { headers: { Accept: 'application/json', 'X-Plex-Token': conf.key }, credentials: 'omit' });
  if (r.status === 401 || r.status === 403) throw new Error(tr('Zły token Plex'));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

Object.assign(INTEGRATIONS, {
  jellyfin: jellyfinLike(false),
  emby: jellyfinLike(true),
  plex: {
    name: 'Plex', icon: '🎞️', family: 'plex', def: [4, 2], min: [2, 1], every: 30000,
    hint: () => tr('Adres Plex Media Server, np. http://192.168.1.10:32400. Token Plex: w aplikacji Plex otwórz dowolny film → ⋯ → Pobierz informacje → Pokaż XML; token to wartość X-Plex-Token w adresie.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:32400', req: true },
      { k: 'key', label: tr('Token Plex (X-Plex-Token)'), type: 'password', req: true }
    ],
    views: MEDIA_VIEWS,
    summary: d => tr('Biblioteki: {0}', d.libs?.length || 0),
    async load(conf) {
      const base = integBase(conf.url);
      const tok = encodeURIComponent(conf.key);
      const img = thumb => thumb ? `${base}/photo/:/transcode?width=240&height=360&minSize=1&upscale=1&url=${encodeURIComponent(thumb)}&X-Plex-Token=${tok}` : null;
      const [ra, ss, secs] = await Promise.all([
        plexReq(conf, '/library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=16'),
        plexReq(conf, '/status/sessions').catch(() => null),
        plexReq(conf, '/library/sections').catch(() => null)
      ]);
      const latest = (ra.MediaContainer?.Metadata || []).map(m => ({
        id: m.ratingKey,
        title: m.type === 'episode' ? m.grandparentTitle : m.type === 'season' ? m.parentTitle : m.title,
        sub: m.type === 'episode' ? `S${String(m.parentIndex || 0).padStart(2, '0')}E${String(m.index || 0).padStart(2, '0')} · ${m.title}` : m.type === 'season' ? m.title : (m.year || ''),
        type: m.type, poster: img(m.grandparentThumb || m.parentThumb || m.thumb), added: m.addedAt ? m.addedAt * 1000 : null,
        link: `${base}/web/index.html#!/server/${ra.MediaContainer?.machineIdentifier || ''}/details?key=${encodeURIComponent('/library/metadata/' + m.ratingKey)}`
      }));
      const playing = (ss?.MediaContainer?.Metadata || []).map(m => ({
        user: m.User?.title, device: m.Player?.title, paused: m.Player?.state === 'paused',
        title: m.type === 'episode' ? `${m.grandparentTitle} · S${String(m.parentIndex || 0).padStart(2, '0')}E${String(m.index || 0).padStart(2, '0')}` : m.title,
        progress: m.duration ? (m.viewOffset || 0) / m.duration : 0, poster: img(m.grandparentThumb || m.thumb)
      }));
      const libs = (secs?.MediaContainer?.Directory || []).slice(0, 8);
      const sizes = await Promise.all(libs.map(l => plexReq(conf, `/library/sections/${l.key}/all?X-Plex-Container-Start=0&X-Plex-Container-Size=0`).then(j => j.MediaContainer?.totalSize ?? j.MediaContainer?.size ?? 0).catch(() => null)));
      return { latest, playing, libs: libs.map((l, i) => ({ title: l.title, type: l.type, count: sizes[i] })) };
    },
    mini: (d, view) => mediaMini(d, view),
    render(el, it, d, conf) { renderMedia(el, it, d, conf, 'Plex', '🎞️'); }
  }
});

function mediaMini(d, view) {
  if (view === 'playing') {
    const p = d.playing[0];
    return p ? { text: `${p.paused ? '⏸' : '▶'} ${p.title}`, posters: [p.poster].filter(Boolean) } : { text: tr('nic nie leci') };
  }
  if (view === 'stats') {
    if (d.counts) return { text: `🎬 ${fmtNum(d.counts.MovieCount)} · 📺 ${fmtNum(d.counts.SeriesCount)}` };
    return { text: (d.libs || []).slice(0, 2).map(l => `${l.title}: ${fmtNum(l.count)}`).join(' · ') };
  }
  const fresh = d.latest.filter(x => x.added && Date.now() - x.added < 7 * 864e5).length;
  return { text: fresh ? tr('🆕 {0} nowych w tym tygodniu', fresh) : (d.latest[0] ? tr('Nowe: {0}', d.latest[0].title) : ''), posters: d.latest.map(x => x.poster).filter(Boolean).slice(0, 3) };
}

function renderMedia(el, it, d, conf, name, icon) {
  const view = it.o?.view || 'posters';
  const VIEW_NAME = Object.fromEntries(MEDIA_VIEWS().map(x => [x.v, x.label]));
  const head = widgetHead(el, icon, name, view === 'playing' ? (d.playing.length ? tr('{0} odtwarza', d.playing.length) : '') : VIEW_NAME[view]?.replace(/^.*– /, ''));
  head.classList.add('wd-link');
  head.title = tr('Otwórz {0}', name);
  head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
  if (view === 'playing') {
    if (!d.playing.length) return widgetMsg(el, tr('Teraz nic nie jest odtwarzane'));
    const ul = mk('ul', 'wd-media-play wd-scroll');
    for (const p of d.playing) {
      const li = mk('li');
      if (p.poster && it.h >= 2) { const im = mk('img'); im.src = p.poster; im.alt = ''; im.loading = 'lazy'; im.onerror = () => im.remove(); li.append(im); }
      const tx = mk('div', 'wd-mp-text');
      tx.append(mk('b', '', `${p.paused ? '⏸' : '▶'} ${p.title}`), mk('span', 'nas-dim', [p.user, p.device].filter(Boolean).join(' · ')));
      const bar = mk('div', 'nas-bar'); const f = mk('i'); f.style.width = Math.round(p.progress * 100) + '%'; bar.append(f);
      tx.append(bar);
      li.append(tx);
      ul.append(li);
    }
    el.append(ul);
    return;
  }
  if (view === 'stats') {
    const box = mk('div', 'wd-media-stats');
    const add = (ic, label, n) => { if (n == null) return; const c = mk('div'); c.append(mk('span', 'wd-ms-ic', ic), mk('b', '', fmtNum(n)), mk('span', 'nas-dim', label)); box.append(c); };
    if (d.counts) {
      add('🎬', tr('filmy'), d.counts.MovieCount); add('📺', tr('seriale'), d.counts.SeriesCount);
      add('🎞', tr('odcinki'), d.counts.EpisodeCount); if (d.counts.SongCount) add('🎵', tr('utwory'), d.counts.SongCount);
    } else for (const l of d.libs || []) add(l.type === 'movie' ? '🎬' : l.type === 'show' ? '📺' : l.type === 'artist' ? '🎵' : '📁', l.title, l.count);
    el.append(box);
    return;
  }
  if (!d.latest.length) return widgetMsg(el, tr('Biblioteka jest pusta'));
  if (view === 'list') {
    const ul = mk('ul', 'nas-list wd-scroll wd-media-list');
    for (const x of d.latest) {
      const li = mk('li');
      const a = mk('a', 'nas-name', x.title); a.href = x.link; a.target = '_blank'; a.rel = 'noopener';
      li.append(a, mk('span', 'nas-dim', [x.sub, x.added ? relTime(x.added) : ''].filter(Boolean).join(' · ')));
      ul.append(li);
    }
    el.append(ul);
    return;
  }
  // plakaty – tyle, ile się zmieści
  const row = mk('div', 'wd-posters');
  for (const x of d.latest) {
    const a = mk('a', 'wd-poster'); a.href = x.link; a.target = '_blank'; a.rel = 'noopener';
    a.title = [x.title, x.sub].filter(Boolean).join('\n');
    if (x.added && Date.now() - x.added < 3 * 864e5) a.classList.add('new');
    const im = mk('img'); im.alt = ''; im.loading = 'lazy'; im.src = x.poster || ''; im.onerror = () => { im.remove(); a.classList.add('noimg'); };
    a.append(im, mk('span', 'wd-poster-t', x.title));
    row.append(a);
  }
  el.append(row);
}
function relTime(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 60) return tr('{0} min temu', Math.max(1, m));
  const h = Math.round(m / 60);
  if (h < 48) return tr('{0} godz. temu', h);
  return tr('{0} dni temu', Math.round(h / 24));
}

/* ---------- blokowanie reklam: AdGuard Home, Pi-hole ---------- */
const DNS_VIEWS = () => [
  { v: 'stats', label: tr('Statystyki') },
  { v: 'compact', label: tr('Tylko procent zablokowanych') },
  { v: 'top', label: tr('Najczęściej blokowane') }
];
async function agReq(conf, path, body) {
  const headers = { Accept: 'application/json' };
  if (conf.user) headers.Authorization = 'Basic ' + btoa(unescape(encodeURIComponent(conf.user + ':' + (conf.pass || ''))));
  if (body) headers['Content-Type'] = 'application/json';
  const r = await integFetch(integBase(conf.url) + path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
  if (r.status === 401 || r.status === 403) throw new Error(tr('Zły login lub hasło'));
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const t = await r.text();
  return t ? JSON.parse(t) : {};
}
var piSessions = {};
async function piReq(conf, path, opts = {}, retry = true) {
  const base = integBase(conf.url).replace(/\/admin$/, '');
  const key = base;
  if (!piSessions[key]) {
    const r = await integFetch(base + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: conf.pass || '' }), credentials: 'omit' });
    if (r.status === 404) throw Object.assign(new Error('v5'), { v5: true });
    const j = await r.json().catch(() => null);
    if (!j?.session?.valid) throw new Error(tr('Złe hasło Pi-hole (użyj hasła aplikacji z Ustawienia → Web interface / API)'));
    piSessions[key] = j.session.sid || '';
  }
  const headers = { 'X-FTL-SID': piSessions[key] };
  if (opts.body) headers['Content-Type'] = 'application/json';
  const r = await integFetch(base + '/api' + path, { method: opts.body ? 'POST' : 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'omit' });
  if (r.status === 401 && retry) { delete piSessions[key]; return piReq(conf, path, opts, false); }
  if (!r.ok) throw new Error('Pi-hole: HTTP ' + r.status);
  return r.json();
}

Object.assign(INTEGRATIONS, {
  adguard: {
    name: 'AdGuard Home', icon: '🛡️', family: 'adguard', def: [2, 2], min: [1, 1], every: 30000,
    hint: () => tr('Adres AdGuard Home, np. http://192.168.1.2:3000 (bez /control), oraz login i hasło do jego panelu.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.2:3000', req: true },
      { k: 'user', label: tr('Login'), ph: 'admin' },
      { k: 'pass', label: tr('Hasło'), type: 'password' }
    ],
    views: DNS_VIEWS,
    summary: d => tr('Zapytania: {0}, zablokowane: {1}%', fmtNum(d.total), d.pct.toFixed(1)),
    async load(conf) {
      const [st, stats] = await Promise.all([agReq(conf, '/control/status'), agReq(conf, '/control/stats')]);
      const total = stats.num_dns_queries || 0, blocked = (stats.num_blocked_filtering || 0) + (stats.num_replaced_safebrowsing || 0) + (stats.num_replaced_parental || 0);
      return { on: !!st.protection_enabled, total, blocked, pct: total ? blocked * 100 / total : 0, ms: stats.avg_processing_time != null ? stats.avg_processing_time * 1000 : null,
        top: (stats.top_blocked_domains || []).slice(0, 10).map(o => { const [k, v] = Object.entries(o)[0] || []; return { name: k, n: v }; }), version: st.version };
    },
    async toggle(conf, d) {
      try { await agReq(conf, '/control/protection', { enabled: !d.on }); }
      catch { await agReq(conf, '/control/dns_config', { protection_enabled: !d.on }); }
    },
    mini: d => ({ text: `${d.on ? '🛡' : '⚠️'} ${d.pct.toFixed(1)}% · ${fmtNum(d.blocked)}`, bad: !d.on }),
    render(el, it, d, conf) { renderDns(el, it, d, conf, 'adguard', '🛡️', 'AdGuard'); }
  },
  pihole: {
    name: 'Pi-hole', icon: '🕳️', family: 'pihole', def: [2, 2], min: [1, 1], every: 30000,
    hint: () => tr('Adres Pi-hole, np. http://192.168.1.2 (bez /admin). Pi-hole 6: hasło aplikacji (Ustawienia → Web interface / API → Configure app password). Pi-hole 5: token API (Ustawienia → API).'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.2', req: true },
      { k: 'pass', label: tr('Hasło aplikacji (v6) albo token API (v5)'), type: 'password' }
    ],
    views: DNS_VIEWS,
    summary: d => tr('Zapytania: {0}, zablokowane: {1}%', fmtNum(d.total), d.pct.toFixed(1)),
    async load(conf) {
      try {
        const [s, b, top] = await Promise.all([piReq(conf, '/stats/summary'), piReq(conf, '/dns/blocking').catch(() => null), piReq(conf, '/stats/top_domains?blocked=true&count=10').catch(() => null)]);
        return { v: 6, on: b ? b.blocking === 'enabled' : true, total: s.queries?.total || 0, blocked: s.queries?.blocked || 0, pct: Number(s.queries?.percent_blocked) || 0,
          lists: s.gravity?.domains_being_blocked, clients: s.clients?.active, top: (top?.domains || []).map(x => ({ name: x.domain, n: x.count })) };
      } catch (e) {
        if (!e.v5) throw e;
        const base = integBase(conf.url).replace(/\/admin$/, '');
        const r = await integFetch(`${base}/admin/api.php?summaryRaw&topItems=10&auth=${encodeURIComponent(conf.pass || '')}`, { credentials: 'omit' });
        const j = await r.json().catch(() => null);
        if (!j || Array.isArray(j)) throw new Error(tr('Zły token API Pi-hole'));
        return { v: 5, on: j.status === 'enabled', total: j.dns_queries_today || 0, blocked: j.ads_blocked_today || 0, pct: Number(j.ads_percentage_today) || 0,
          lists: j.domains_being_blocked, clients: j.unique_clients, top: Object.entries(j.top_ads || {}).map(([name, n]) => ({ name, n })) };
      }
    },
    async toggle(conf, d) {
      if (d.v === 6) await piReq(conf, '/dns/blocking', { body: d.on ? { blocking: false, timer: 300 } : { blocking: true } });
      else {
        const base = integBase(conf.url).replace(/\/admin$/, '');
        await integFetch(`${base}/admin/api.php?${d.on ? 'disable=300' : 'enable'}&auth=${encodeURIComponent(conf.pass || '')}`, { credentials: 'omit' });
      }
    },
    mini: d => ({ text: `${d.on ? '🛡' : '⚠️'} ${d.pct.toFixed(1)}% · ${fmtNum(d.blocked)}`, bad: !d.on }),
    render(el, it, d, conf) { renderDns(el, it, d, conf, 'pihole', '🕳️', 'Pi-hole'); }
  }
});

function renderDns(el, it, d, conf, kind, icon, name) {
  const view = it.o?.view || 'stats';
  const def = INTEGRATIONS[kind];
  const sw = mk('button', 'wd-dns-sw ' + (d.on ? 'on' : 'off'), d.on ? tr('włączona') : tr('wyłączona'));
  sw.type = 'button';
  sw.title = d.on ? (kind === 'pihole' ? tr('Wyłącz blokowanie na 5 minut') : tr('Wyłącz ochronę')) : tr('Włącz ochronę');
  sw.onclick = async e => { e.stopPropagation(); sw.disabled = true; try { await def.toggle(conf, d); setTimeout(() => integRefresh(it.id), 400); } catch (er) { toast(er.message); sw.disabled = false; } };
  const head = widgetHead(el, icon, name, sw);
  head.querySelector('.wd-title').classList.add('wd-link');
  head.querySelector('.wd-title').onclick = () => chrome.tabs.create({ url: integBase(conf.url) + (kind === 'pihole' ? '/admin/' : '') });
  if (view === 'compact' || it.h < 2 && it.w < 3) {
    const big = mk('div', 'wd-dns-big' + (d.on ? '' : ' off'));
    big.append(mk('b', '', d.pct.toFixed(1) + '%'), mk('span', 'nas-dim', tr('zablokowanych · {0} z {1}', fmtNum(d.blocked), fmtNum(d.total))));
    el.append(big);
    return;
  }
  if (view === 'top') {
    const ul = mk('ul', 'nas-list wd-scroll');
    for (const x of d.top || []) { const li = mk('li'); li.append(mk('span', 'nas-name', x.name), mk('span', 'nas-dim', fmtNum(x.n))); ul.append(li); }
    if (!d.top?.length) ul.append(mk('li', 'nas-dim', tr('Brak danych')));
    el.append(ul);
    return;
  }
  const box = mk('div', 'wd-dns-stats');
  const add = (label, val, cls = '') => { const c = mk('div', cls); c.append(mk('b', '', val), mk('span', 'nas-dim', label)); box.append(c); };
  add(tr('zapytania'), fmtNum(d.total));
  add(tr('zablokowane'), fmtNum(d.blocked), 'blk');
  add(tr('procent'), d.pct.toFixed(1) + '%', 'blk');
  if (d.lists != null) add(tr('domen na listach'), fmtNum(d.lists));
  else if (d.ms != null) add(tr('czas odpowiedzi'), d.ms.toFixed(1) + ' ms');
  el.append(box);
}

/* widoki qBittorrenta i Download Station */
INTEGRATIONS.qbit.views = () => [{ v: 'list', label: tr('Lista torrentów') }, { v: 'compact', label: tr('Tylko prędkość') }];
INTEGRATIONS['syno-ds'].views = INTEGRATIONS.qbit.views;
INTEGRATIONS.qbit.mini = INTEGRATIONS['syno-ds'].mini = d => ({ text: `↓ ${fmtSpeed(d.dl)} · ${tr('{0} pobiera', d.tasks.filter(t => t.state === 'downloading').length)}` });
INTEGRATIONS.syno.mini = d => ({ text: [d.cpu != null ? `CPU ${Math.round(d.cpu)}%` : '', Number.isFinite(d.temp) ? d.temp + '°C' : ''].filter(Boolean).join(' · '), bad: d.tempWarn });
INTEGRATIONS['syno-storage'].mini = d => { const bad = d.disks.filter(k => !k.ok).length + d.volumes.filter(v => !v.ok).length; const v = d.volumes[0]; return { text: bad ? tr('⚠ {0} wymaga uwagi', bad) : v ? tr('{0} wolne', fmtBytes(v.total - v.used)) : '', bad: !!bad }; };
for (const k of ['qbit', 'syno-ds']) {
  const r0 = INTEGRATIONS[k].render;
  INTEGRATIONS[k].render = (el, it, d, conf) => {
    if (it.o?.view === 'compact') {
      const head = widgetHead(el, k === 'qbit' ? '🧲' : '⬇️', k === 'qbit' ? 'qBittorrent' : 'Download Station');
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const big = mk('div', 'wd-speed');
      big.append(mk('b', '', '↓ ' + fmtSpeed(d.dl)), mk('span', '', '↑ ' + fmtSpeed(d.up)), mk('small', 'nas-dim', tr('{0} pobiera', d.tasks.filter(t => t.state === 'downloading').length) + ' · ' + tr('{0} razem', d.tasks.length)));
      el.append(big);
      return;
    }
    r0(el, it, d, conf);
  };
}

/* ---------- kafelek połączony z usługą (każdy układ) ---------- */
// kafelek: t.svc = { kind, view }; dane logowania: chrome.storage.local „integ_t_<id kafelka>”
var integConfMem = {};
const TILE_VIEW_ICON = () => ({ v: 'icon', label: tr('Tylko ikona z kropką stanu') });
const svcId = t => 't_' + t.id;
const svcItem = (t, w = 1, h = 1) => ({ id: svcId(t), t: 'w', kind: 'i:' + t.svc.kind, w, h, o: { view: t.svc.view } });

function resolveInteg(id) {
  if (id.startsWith('t_')) {
    const t = findItem(data, id.slice(2)).item;
    return t?.svc?.kind ? { kind: t.svc.kind, view: t.svc.view, tile: t } : null;
  }
  const it = findDashItem(id);
  const k = it && integKind(it);
  return k ? { kind: k, view: it.o?.view, item: it } : null;
}

function svcMini(t) {
  if (!t.svc?.kind || t.svc.view === 'icon') return null;
  const c = integCache[svcId(t)];
  const def = INTEGRATIONS[t.svc.kind];
  if (!c?.data || !def?.mini) return c?.error ? { text: '⚠ ' + c.error, bad: true } : null;
  try { return def.mini(c.data, t.svc.view, integConfMem[svcId(t)] || {}); } catch { return null; }
}
function svcState(t) {
  if (!t.svc?.kind) return null;
  const c = integCache[svcId(t)];
  if (!c) return null;
  if (c.error && c.error !== 'noconf') return { ok: false, title: c.error };
  if (c.data) return { ok: c.data.up !== false, title: tr('Połączono z {0}', INTEGRATIONS[t.svc.kind]?.name || '') };
  return null;
}
// dopisuje do kafelka (modern / klasyczny / pulpit) plakaty, pasek z informacją i kropkę stanu
function decorateSvcTile(el, thumb, t) {
  const st = svcState(t);
  if (st) {
    const dot = mk('i', 'svc-dot ' + (st.ok ? 'ok' : 'bad'));
    dot.title = st.title;
    (thumb || el).append(dot);
  }
  const m = svcMini(t);
  if (!m) return;
  if (m.posters?.length && thumb) {
    const p = m.posters.slice(0, 3);
    thumb.classList.add('svc-posters');
    thumb.style.backgroundImage = p.map(u => `url("${u}")`).join(',');
    thumb.style.backgroundSize = p.map(() => `${(100 / p.length).toFixed(2)}% 100%`).join(',');
    thumb.style.backgroundPosition = p.map((_, i) => p.length === 1 ? 'center' : `${(i * 100 / (p.length - 1)).toFixed(2)}% 0`).join(',');
    thumb.style.backgroundRepeat = 'no-repeat';
  }
  if (m.text) {
    const band = mk('div', 'svc-band' + (m.bad ? ' bad' : ''), m.text);
    (thumb || el).append(band);
    el.title += '\n' + m.text;
  }
}

function tileSvcMenuItems(t) {
  const items = [];
  if (!t.svc?.kind) {
    items.push({ label: tr('🔌 Połącz z usługą…'), action: () => setTimeout(() => svcPickMenu(t, innerWidth / 2 - 120, innerHeight / 3), 30) });
    return items;
  }
  const def = INTEGRATIONS[t.svc.kind];
  items.push({ text: tr('Usługa: {0}', def?.name || t.svc.kind) });
  const views = [TILE_VIEW_ICON(), ...(def?.views?.() || [])];
  for (const v of views) items.push({ label: (t.svc.view === v.v ? '● ' : '   ') + v.label, action: () => setTileSvcView(t, v.v) });
  items.push({ label: tr('⚙ Połączenie…'), action: () => openIntegModal(t.svc.kind, null, null, null, { tile: t }) });
  items.push({ label: tr('Odłącz usługę'), action: () => {
    const it = findItem(data, t.id).item; delete it.svc;
    chrome.storage.local.remove('integ_' + svcId(t)); delete integCache[svcId(t)];
    save(); render();
  } });
  return items;
}
function svcPickMenu(t, x, y) {
  const items = [{ text: tr('Połącz „{0}” z usługą', t.title) }];
  for (const [k, d] of Object.entries(INTEGRATIONS)) if (k !== 'custom') items.push({ label: `${d.icon}  ${d.name}`, action: () => openIntegModal(k, null, null, null, { tile: t }) });
  showMenu(x, y, items);
}
function setTileSvcView(t, view) {
  const it = findItem(data, t.id).item;
  if (!it?.svc) return;
  it.svc.view = view;
  save(); render();
}

// odświeżanie danych: widżety na pulpicie i kafelki z usługą w bieżącej grupie (w każdym układzie)
function integTargets() {
  const g = currentGroup();
  const out = [];
  if (!g || !groupVisible(g)) return out;
  if (isDash()) for (const it of g.dash?.items || []) { const k = integKind(it); if (k && INTEGRATIONS[k]) out.push({ id: it.id, kind: k }); }
  for (const t of g.tiles) if (t.svc?.kind && INTEGRATIONS[t.svc.kind]) out.push({ id: svcId(t), kind: t.svc.kind });
  return out;
}

/* ================= Kreator pulpitu: kategorie stron i widżety ================= */
var DASH_CATS = [
  { k: 'home', icon: '🏠', name: () => tr('Serwer domowy'), re: /synology|proxmox|portainer|pi-?hole|adguard|home ?assistant|hass|router|unraid|truenas|openmediavault|qbittorrent|transmission|sonarr|radarr|lidarr|prowlarr|jackett|overseerr|jellyseerr|grafana|uptime|nextcloud|immich|paperless|vaultwarden|bitwarden|nginx|traefik|unifi|opnsense|pfsense|frigate|esphome|node-?red|zigbee|homebridge|nas\b|dsm\b/i },
  { k: 'media', icon: '🎬', name: () => tr('Multimedia'), re: /youtube|youtu\.be|netflix|hbomax|max\.com|disneyplus|primevideo|amazon\.[a-z.]+\/(gp\/)?video|player\.pl|cda\.pl|vod\.|spotify|tidal|deezer|soundcloud|twitch|jellyfin|plex|emby|kodi|filmweb|tvn\.pl|tvp\.pl|vod\.tvp|polsatgo|canalplus|skyshowtime|apple\.com\/tv|radio|music|kino|film|serial/i },
  { k: 'mail', icon: '✉️', name: () => tr('Poczta i komunikatory'), re: /gmail|mail\.|poczta|outlook|proton\.me|protonmail|o2\.pl|messenger|whatsapp|telegram|discord|signal|teams\.|slack|zoom\.us|meet\.google/i },
  { k: 'social', icon: '👥', name: () => tr('Społeczności'), re: /facebook|instagram|twitter|x\.com|tiktok|reddit|linkedin|pinterest|wykop|threads\.net|mastodon|snapchat|tumblr|bsky/i },
  { k: 'news', icon: '📰', name: () => tr('Wiadomości'), re: /onet|wp\.pl|interia|gazeta|tvn24|rmf|polsatnews|money\.pl|bankier|bbc|cnn|news|wyborcza|rp\.pl|spidersweb|antyweb|purepc|benchmark|komputerswiat|niebezpiecznik|wiadomosci|pudelek|sport\.pl|sport\.|meczyki|weszlo|pogoda/i },
  { k: 'shop', icon: '🛒', name: () => tr('Zakupy'), re: /allegro|amazon|olx|aliexpress|temu|ceneo|empik|mediaexpert|media-?markt|x-kom|morele|rtveuroagd|euro\.com\.pl|ikea|zalando|vinted|ebay|sklep|shop|decathlon|lidl|biedronka|castorama|leroymerlin|obi\.pl|rossmann|hebe|pepco|inpost|dpd|poczta-polska|pocztex/i },
  { k: 'money', icon: '🏦', name: () => tr('Banki i urzędy'), re: /bank|pkobp|ipko|mbank|\bing\.pl|santander|pekao|millennium|alior|revolut|paypal|bnp|credit-agricole|velo|nest|zus|pue\.|podatki|e-urzad|gov\.pl|epuap|mojeid|profil-?zaufany|ikp|pacjent|nfz|blik|krd|bik\.pl/i },
  { k: 'work', icon: '💼', name: () => tr('Praca i narzędzia'), re: /github|gitlab|bitbucket|docs\.google|drive\.google|calendar\.google|dropbox|onedrive|sharepoint|notion|trello|asana|jira|atlassian|confluence|office|microsoft365|chatgpt|openai|claude\.ai|gemini|perplexity|translate|deepl|figma|canva|miro|stackoverflow|chess|keep\.google|photos\.google/i },
  { k: 'learn', icon: '📚', name: () => tr('Nauka'), re: /wikipedia|librus|vulcan|usos|\.edu|edu\.pl|duolingo|coursera|udemy|khan|brainly|sjp\.pl|dict|slownik|wolframalpha|scholar/i },
  { k: 'games', icon: '🎮', name: () => tr('Gry'), re: /steam|epicgames|gog\.com|xbox|playstation|nintendo|riotgames|battle\.net|ea\.com|ubisoft|itch\.io|chess\.com|lichess|minecraft|roblox/i },
  { k: 'travel', icon: '✈️', name: () => tr('Podróże i mapy'), re: /maps\.google|google\.[a-z.]+\/maps|booking|airbnb|ryanair|wizzair|lot\.com|pkp|intercity|jakdojade|mapy\.|e-podroznik|skyscanner|trivago|flixbus|blablacar|uber|bolt\.eu|tripadvisor/i },
  { k: 'other', icon: '📁', name: () => tr('Inne'), re: null }
];

function tileCategory(t) {
  if (isFolder(t)) {
    const counts = {};
    for (const x of t.tiles) { const c = tileCategory(x); counts[c] = (counts[c] || 0) + 1; }
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'other';
  }
  if (t.svc?.kind) {
    const k = t.svc.kind;
    if (/jellyfin|emby|plex|sonarr|radarr/.test(k)) return 'media';
    return 'home';
  }
  if (isLanUrl(t.url)) return 'home';
  const hay = `${t.url} ${t.title}`;
  for (const c of DASH_CATS) if (c.re && c.re.test(hay)) return c.k;
  return 'other';
}
const catDef = k => DASH_CATS.find(c => c.k === k) || DASH_CATS[DASH_CATS.length - 1];

const DASH_WIZ_WIDGETS = () => [
  ['clock', true], ['weather', !!S().weatherLoc], ['calendar', true], ['todo', false], ['notes', false],
  ['rates', !!S().ratesOn], ['countdown', !!(S().countdowns || []).length], ['server', nasReady()]
];

// zbuduj pulpit grupy od nowa: sekcja widżetów + sekcje kategorii (małe obok siebie)
function buildDash(g, { widgets = [], split = true, cats = null, tiles = null } = {}) {
  const src = tiles || g.tiles;
  const C = dashCols();
  const sections = [], items = [];
  if (widgets.length) {
    const ws = { id: uid(), name: '' };
    sections.push(ws);
    for (const kind of widgets) {
      const w = WIDGETS[kind]; if (!w) continue;
      const def = kind === 'clock' ? [2, 1] : kind === 'weather' ? [2, 1] : kind === 'countdown' && (S().countdowns || []).length > 1 ? [2, 2] : w.def;
      items.push({ id: uid(), t: 'w', kind, w: def[0], h: def[1], s: ws.id, o: {} });
    }
  }
  const byCat = new Map();
  const tally = {};
  if (split) for (const t of src) { const k = tileCategory(t); tally[k] = (tally[k] || 0) + 1; }
  for (const t of src) {
    let k = split ? tileCategory(t) : 'all';
    if (split && cats && !cats.has(k)) k = 'other';
    if (split && k !== 'home' && tally[k] < 2) k = 'other';     // pojedyncze strony nie tworzą osobnej sekcji
    if (!byCat.has(k)) byCat.set(k, []);
    byCat.get(k).push(t);
  }
  const order = split ? DASH_CATS.map(c => c.k).filter(k => byCat.has(k)) : (byCat.has('all') ? ['all'] : []);
  const half = Math.floor(C / 2);
  const small = order.filter(k => byCat.get(k).length <= half);
  const big = order.filter(k => byCat.get(k).length > half);
  // duże sekcje na pełną szerokość, małe parami obok siebie
  const seq = [...big, ...small];
  for (const k of seq) {
    const list = byCat.get(k);
    const c = catDef(k);
    const sec = { id: uid(), name: k === 'all' ? '' : `${c.icon} ${c.name()}`, cat: k === 'all' ? undefined : k };
    if (split && list.length <= half && small.length > 1) sec.w = half;
    sections.push(sec);
    for (const t of list) items.push({ id: uid(), t: 'tile', ref: t.id, w: 1, h: 1, s: sec.id });
  }
  // nieparzysta liczba małych sekcji – ostatnia na pełną szerokość
  if (split && small.length > 1 && small.length % 2 === 1) delete sections[sections.length - 1].w;
  if (!sections.length) sections.push({ id: uid(), name: '' });
  g.dash = { sections, items, seen: g.tiles.map(t => t.id) };
}

// treść kreatora pulpitu – w oknie i w 4. kroku kreatora powitalnego
function renderDashWiz(box, { inWizard = false } = {}) {
  box.textContent = '';
  const g = currentGroup();
  const tilesAll = inWizard ? data.groups.flatMap(x => x.tiles) : g.tiles;
  const counts = {};
  for (const t of tilesAll) { const k = tileCategory(t); counts[k] = (counts[k] || 0) + 1; }

  const h1 = mk('h3', 'dw-h', tr('Kategorie stron'));
  const splitLab = mk('label', 'dw-row');
  const split = mk('input'); split.type = 'checkbox'; split.checked = tilesAll.length >= 6;
  splitLab.append(split, mk('span', '', tr('Podziel strony na sekcje według kategorii')));
  const catBox = mk('div', 'dw-cats');
  for (const c of DASH_CATS) {
    if (!counts[c.k]) continue;
    const l = mk('label', 'dw-chip');
    const cb = mk('input'); cb.type = 'checkbox'; cb.checked = true; cb.dataset.cat = c.k;
    if (c.k === 'other') { cb.disabled = true; l.title = tr('Strony bez kategorii zawsze trafiają do „Inne”'); }
    l.append(cb, mk('span', '', `${c.icon} ${c.name()}`), mk('b', '', counts[c.k]));
    l.title ||= tilesAll.filter(t => tileCategory(t) === c.k).map(t => t.title).slice(0, 12).join('\n');
    catBox.append(l);
  }
  if (!tilesAll.length) catBox.append(mk('span', 'nas-dim', tr('Na razie nie ma żadnych stron – dodasz je później.')));
  const syncCats = () => catBox.classList.toggle('off', !split.checked);
  split.onchange = syncCats; syncCats();
  const catNote = mk('p', 'dw-note', tr('Odznaczona kategoria i kategoria z jedną stroną trafią do „Inne”. Małe sekcje staną obok siebie; wszystko przestawisz potem w trybie edycji ✏️.'));

  const h2 = mk('h3', 'dw-h', tr('Widżety na górze pulpitu'));
  const wBox = mk('div', 'dw-cats');
  for (const [kind, on] of DASH_WIZ_WIDGETS()) {
    const w = WIDGETS[kind]; if (!w) continue;
    const l = mk('label', 'dw-chip');
    const cb = mk('input'); cb.type = 'checkbox'; cb.checked = on; cb.dataset.w = kind;
    l.append(cb, mk('span', '', `${w.icon} ${w.name()}`));
    if (kind === 'weather' && !S().weatherLoc) l.title = tr('Miejscowość ustawisz później w Ustawienia → Pogoda');
    if (kind === 'server' && !nasReady()) l.title = tr('Wymaga serwera domowego (Ustawienia → Widżety → Mój serwer)');
    wBox.append(l);
  }
  const svcNote = mk('p', 'dw-note', tr('Usługi takie jak qBittorrent, Jellyfin, Plex, Synology czy Pi-hole dodasz potem: ✏️ → „+” → „Usługa domowa”.'));

  const h3 = mk('h3', 'dw-h', tr('Kropki stanu'));
  const monLab = mk('label', 'dw-row');
  const mon = mk('input'); mon.type = 'checkbox'; mon.checked = !!S().monitorOn;
  monLab.append(mon, mk('span', '', tr('Pokazuj przy kafelkach, czy strona działa (sprawdzanie co godzinę)')));

  box.append(h1, splitLab, catBox, catNote, h2, wBox, svcNote, h3, monLab);
  return {
    apply(allGroups = false) {
      const cats = new Set([...catBox.querySelectorAll('input[data-cat]:checked')].map(i => i.dataset.cat));
      const widgets = [...wBox.querySelectorAll('input[data-w]:checked')].map(i => i.dataset.w);
      const groups = allGroups ? data.groups : [g];
      groups.forEach((gg, i) => {
        const pageTiles = !allGroups && !isMainPage(gg) && gg.dash ? gg.tiles.filter(t => gg.dash.items.some(x => x.t === 'tile' && x.ref === t.id)) : null;
        buildDash(gg, { widgets: i === 0 || gg === g ? widgets : [], split: split.checked, cats, tiles: pageTiles });
      });
      if (mon.checked !== !!S().monitorOn) { S().monitorOn = mon.checked; $('#s-monitorOn').checked = mon.checked; if (mon.checked) runMonitorNow(); }
      save(); render();
      if (widgets.includes('weather')) loadWeather();
      if (widgets.includes('rates')) loadRates();
      if (widgets.includes('server') && nasReady()) refreshNas(true);
    }
  };
}

function openDashWiz() {
  const g = currentGroup();
  const before = g.dash ? structuredClone(g.dash) : null;
  const ui = renderDashWiz($('#dashwiz-body'));
  $('#dashwiz-replace').hidden = !before?.items?.length;
  $('#dashwiz-form').onsubmit = e => {
    e.preventDefault();
    if (dashEdit) toggleDashEdit(false);
    ui.apply(false);
    closeModals();
    toast(tr('Pulpit ułożony'), before ? tr('Cofnij') : null, before ? () => { g.dash = before; save(); render(); } : null);
  };
  openModal('#dashwiz-modal');
}

/* ---------- dom i monitoring: Home Assistant, Uptime Kuma, Proxmox ---------- */
async function jsonReq(url, opts = {}, errAuth = tr('Zły klucz lub token')) {
  const r = await integFetch(url, { credentials: 'omit', ...opts });
  if (r.status === 401 || r.status === 403) throw new Error(errAuth);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const t = await r.text();
  try { return t ? JSON.parse(t) : {}; } catch { throw new Error(tr('Usługa zwróciła coś innego niż dane JSON – sprawdź adres')); }
}
const HA_TOGGLE = { light: 'toggle', switch: 'toggle', fan: 'toggle', input_boolean: 'toggle', automation: 'toggle', cover: 'toggle', script: 'turn_on', scene: 'turn_on', button: 'press' };
const HA_ICON = { light: '💡', switch: '🔌', fan: '🌀', input_boolean: '🔘', automation: '🤖', cover: '🪟', script: '📜', scene: '🎬', sensor: '📈', binary_sensor: '🚨', climate: '🌡', media_player: '📺', lock: '🔒', person: '🧑', weather: '🌤', button: '⏺' };

Object.assign(INTEGRATIONS, {
  hass: {
    name: 'Home Assistant', icon: '🏡', family: 'hass', def: [3, 2], min: [2, 1], every: 10000,
    hint: () => tr('Adres Home Assistant, np. http://192.168.1.20:8123. Token: profil użytkownika (na dole menu) → Bezpieczeństwo → Tokeny długoterminowe → Utwórz token. Encje wpisz po przecinku, np. light.salon, switch.gniazdko, sensor.temperatura – albo zostaw puste, a pokażę światła i przełączniki.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.20:8123', req: true },
      { k: 'key', label: tr('Token długoterminowy'), type: 'password', req: true },
      { k: 'entities', label: tr('Encje (opcjonalnie, po przecinku)'), ph: 'light.salon, switch.gniazdko, sensor.temperatura' }
    ],
    views: () => [{ v: 'list', label: tr('Przełączniki i czujniki') }, { v: 'grid', label: tr('Kafelki przełączników') }, { v: 'compact', label: tr('Tylko liczba włączonych') }],
    summary: d => tr('Encje: {0}', d.items.length),
    async load(conf) {
      const all = await jsonReq(integBase(conf.url) + '/api/states', { headers: { Authorization: 'Bearer ' + conf.key } }, tr('Zły token Home Assistant'));
      const want = String(conf.entities || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
      let list = want.length ? want.map(id => all.find(e => e.entity_id === id)).filter(Boolean)
        : all.filter(e => /^(light|switch|fan|input_boolean)\./.test(e.entity_id)).slice(0, 16);
      return { items: list.map(e => {
        const domain = e.entity_id.split('.')[0];
        return { id: e.entity_id, domain, name: e.attributes?.friendly_name || e.entity_id, state: e.state, unit: e.attributes?.unit_of_measurement || '', can: !!HA_TOGGLE[domain] };
      }) };
    },
    async toggle(conf, x) {
      await jsonReq(`${integBase(conf.url)}/api/services/${x.domain}/${HA_TOGGLE[x.domain]}`, { method: 'POST', headers: { Authorization: 'Bearer ' + conf.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ entity_id: x.id }) });
    },
    mini: d => { const on = d.items.filter(x => x.can && x.state === 'on').length; return { text: tr('💡 {0} włączone', on) }; },
    render(el, it, d, conf) {
      const view = it.o?.view || 'list';
      const on = d.items.filter(x => x.can && x.state === 'on').length;
      const head = widgetHead(el, '🏡', 'Home Assistant', tr('{0} włączone', on));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const tog = async (x, btn) => { btn.disabled = true; try { await INTEGRATIONS.hass.toggle(conf, x); setTimeout(() => integRefresh(it.id), 500); } catch (e) { toast(e.message); btn.disabled = false; } };
      if (view === 'compact') { const big = mk('div', 'wd-dns-big'); big.append(mk('b', '', String(on)), mk('span', 'nas-dim', tr('włączonych z {0}', d.items.filter(x => x.can).length))); el.append(big); return; }
      if (view === 'grid') {
        const box = mk('div', 'wd-ha-grid');
        for (const x of d.items) {
          const b = mk('button', 'wd-ha-tile' + (x.state === 'on' ? ' on' : '') + (x.can ? '' : ' ro'));
          b.type = 'button'; b.title = x.id;
          b.append(mk('span', 'wd-ha-ic', HA_ICON[x.domain] || '•'), mk('span', 'wd-ha-n', x.name), mk('small', '', x.can ? (x.state === 'on' ? tr('włączone') : tr('wyłączone')) : `${x.state}${x.unit ? ' ' + x.unit : ''}`));
          if (x.can) b.onclick = () => tog(x, b);
          box.append(b);
        }
        el.append(box);
        return;
      }
      const ul = mk('ul', 'nas-list wd-scroll');
      for (const x of d.items) {
        const li = mk('li');
        li.append(mk('span', '', HA_ICON[x.domain] || '•'), mk('span', 'nas-name', x.name));
        if (x.can) {
          const sw = mk('button', 'wd-switch' + (x.state === 'on' ? ' on' : '')); sw.type = 'button'; sw.title = x.state === 'on' ? tr('Wyłącz') : tr('Włącz');
          sw.onclick = () => tog(x, sw);
          li.append(sw);
        } else li.append(mk('b', 'wd-ha-val', `${x.state}${x.unit ? ' ' + x.unit : ''}`));
        ul.append(li);
      }
      if (!d.items.length) ul.append(mk('li', 'nas-dim', tr('Brak encji – wpisz je w ustawieniach widżetu')));
      el.append(ul);
    }
  },

  kuma: {
    name: 'Uptime Kuma', icon: '📶', family: 'kuma', def: [2, 2], min: [1, 1], every: 30000,
    hint: () => tr('Adres Uptime Kuma, np. http://192.168.1.10:3001, oraz nazwa (slug) opublikowanej strony statusu – dla adresu …/status/dom wpisz „dom”.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:3001', req: true },
      { k: 'slug', label: tr('Strona statusu (slug)'), ph: 'dom', req: true }
    ],
    views: () => [{ v: 'list', label: tr('Lista monitorów') }, { v: 'compact', label: tr('Tylko podsumowanie') }],
    summary: d => tr('Monitory: {0}', d.monitors.length),
    async load(conf) {
      const base = integBase(conf.url), slug = encodeURIComponent((conf.slug || '').trim());
      const [page, hb] = await Promise.all([jsonReq(`${base}/api/status-page/${slug}`), jsonReq(`${base}/api/status-page/heartbeat/${slug}`)]);
      const monitors = [];
      for (const g of page.publicGroupList || []) for (const m of g.monitorList || []) {
        const beats = hb.heartbeatList?.[m.id] || [];
        const last = beats[beats.length - 1];
        monitors.push({ name: m.name, group: g.name, status: last ? last.status : null, ping: last?.ping ?? null, uptime: hb.uptimeList?.[`${m.id}_24`] ?? null, beats: beats.slice(-24).map(b => b.status) });
      }
      return { title: page.config?.title || slug, monitors };
    },
    mini: d => { const down = d.monitors.filter(m => m.status === 0).length; return { text: down ? tr('⚠ {0} nie działa', down) : `✅ ${d.monitors.length}/${d.monitors.length}`, bad: !!down }; },
    render(el, it, d, conf) {
      const up = d.monitors.filter(m => m.status === 1).length, down = d.monitors.filter(m => m.status === 0).length;
      const head = widgetHead(el, '📶', d.title || 'Uptime Kuma', down ? tr('{0} nie działa', down) : tr('wszystko działa'));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: `${integBase(conf.url)}/status/${conf.slug}` });
      if ((it.o?.view || 'list') === 'compact' || (it.w < 2 && it.h < 2)) {
        const big = mk('div', 'wd-dns-big' + (down ? ' off' : ''));
        big.append(mk('b', '', `${up}/${d.monitors.length}`), mk('span', 'nas-dim', down ? tr('{0} nie działa', down) : tr('wszystko działa')));
        el.append(big); return;
      }
      const ul = mk('ul', 'nas-list wd-scroll');
      for (const m of d.monitors) {
        const li = mk('li');
        li.append(mk('i', 'dot ' + (m.status === 1 ? 'ok' : m.status === 0 ? 'bad' : 'off')), mk('span', 'nas-name', m.name));
        if (it.w >= 3 && m.beats.length) {
          const bars = mk('span', 'wd-beats');
          for (const b of m.beats) bars.append(mk('i', b === 1 ? 'ok' : b === 0 ? 'bad' : 'off'));
          li.append(bars);
        }
        li.append(mk('span', 'nas-dim', [m.ping != null ? m.ping + ' ms' : '', m.uptime != null ? (m.uptime * 100).toFixed(1) + '%' : ''].filter(Boolean).join(' · ')));
        ul.append(li);
      }
      el.append(ul);
    }
  },

  proxmox: {
    name: 'Proxmox VE', icon: '🧱', family: 'proxmox', def: [3, 2], min: [2, 1], every: 15000,
    hint: () => tr('Adres Proxmox, np. https://192.168.1.5:8006 – otwórz go raz w przeglądarce i zaakceptuj certyfikat. Token API: Datacenter → Permissions → API Tokens → Add (odznacz „Privilege Separation” albo nadaj rolę PVEAuditor). Identyfikator wygląda tak: root@pam!mojakarta.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'https://192.168.1.5:8006', req: true },
      { k: 'user', label: tr('Identyfikator tokenu'), ph: 'root@pam!mojakarta', req: true },
      { k: 'key', label: tr('Sekret tokenu'), type: 'password', req: true }
    ],
    views: () => [{ v: 'guests', label: tr('Maszyny i kontenery') }, { v: 'nodes', label: tr('Węzły – obciążenie') }, { v: 'compact', label: tr('Tylko podsumowanie') }],
    summary: d => tr('Węzły: {0}, maszyny i kontenery: {1}', d.nodes.length, d.guests.length),
    async load(conf) {
      const j = await jsonReq(integBase(conf.url) + '/api2/json/cluster/resources', { headers: { Authorization: `PVEAPIToken=${conf.user}=${conf.key}` } }, tr('Zły token Proxmox'));
      const res = j.data || [];
      return {
        nodes: res.filter(r => r.type === 'node').map(r => ({ name: r.node, up: r.status === 'online', cpu: (r.cpu || 0) * 100, mem: r.mem || 0, maxmem: r.maxmem || 0, uptime: r.uptime })),
        guests: res.filter(r => r.type === 'qemu' || r.type === 'lxc').map(r => ({ id: r.vmid, name: r.name || String(r.vmid), type: r.type, node: r.node, up: r.status === 'running', cpu: (r.cpu || 0) * 100, mem: r.mem || 0, maxmem: r.maxmem || 0 }))
          .sort((a, b) => (b.up - a.up) || a.id - b.id)
      };
    },
    mini: d => { const run = d.guests.filter(g => g.up).length; const cpu = d.nodes.length ? d.nodes.reduce((s, n) => s + n.cpu, 0) / d.nodes.length : 0; return { text: `▶ ${run}/${d.guests.length} · CPU ${Math.round(cpu)}%` }; },
    render(el, it, d, conf) {
      const view = it.o?.view || 'guests';
      const run = d.guests.filter(g => g.up).length;
      const head = widgetHead(el, '🧱', 'Proxmox', tr('{0} z {1} działa', run, d.guests.length));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      if (view === 'compact') {
        const box = mk('div', 'wd-dns-stats');
        const add = (l, v) => { const c = mk('div'); c.append(mk('b', '', v), mk('span', 'nas-dim', l)); box.append(c); };
        add(tr('węzły'), `${d.nodes.filter(n => n.up).length}/${d.nodes.length}`); add(tr('maszyny VM'), String(d.guests.filter(g => g.type === 'qemu' && g.up).length)); add(tr('kontenery LXC'), String(d.guests.filter(g => g.type === 'lxc' && g.up).length));
        el.append(box); return;
      }
      if (view === 'nodes') {
        for (const n of d.nodes) {
          el.append(nasBar(`${n.up ? '🟢' : '🔴'} ${n.name} – ${tr('Procesor')}`, Math.round(n.cpu), 0));
          el.append(nasBar(tr('Pamięć'), n.mem, n.maxmem, `${fmtBytes(n.mem)} / ${fmtBytes(n.maxmem)}`));
        }
        return;
      }
      const ul = mk('ul', 'nas-list wd-scroll wd-pve');
      for (const g of d.guests) {
        const li = mk('li');
        li.append(mk('i', 'dot ' + (g.up ? 'ok' : 'off')), mk('span', 'nas-name', `${g.name}`), mk('span', 'wd-pve-t', g.type === 'lxc' ? 'LXC' : 'VM'));
        li.append(mk('span', 'nas-dim', g.up ? `CPU ${g.cpu.toFixed(1)}% · RAM ${g.maxmem ? Math.round(g.mem * 100 / g.maxmem) : 0}%` : tr('zatrzymana')));
        ul.append(li);
      }
      if (!d.guests.length) ul.append(mk('li', 'nas-dim', tr('Brak maszyn i kontenerów')));
      el.append(ul);
    }
  }
});

/* ---------- Sonarr, Radarr ---------- */
function arrLike(kind) {
  const radarr = kind === 'radarr';
  const NAME = radarr ? 'Radarr' : 'Sonarr';
  return {
    name: NAME, icon: radarr ? '🎥' : '📺', family: kind, def: [3, 2], min: [2, 1], every: 300000,
    hint: () => tr('Adres {0}, np. http://192.168.1.10:{1}. Klucz API: Settings → General → API Key.', NAME, radarr ? '7878' : '8989'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: `http://192.168.1.10:${radarr ? 7878 : 8989}`, req: true },
      { k: 'key', label: tr('Klucz API'), type: 'password', req: true }
    ],
    views: () => [{ v: 'list', label: tr('Nadchodzące – lista') }, { v: 'posters', label: tr('Nadchodzące – plakaty') }],
    summary: d => tr('Nadchodzące: {0}, w kolejce: {1}', d.items.length, d.queue ?? 0),
    async load(conf) {
      const base = integBase(conf.url), h = { headers: { 'X-Api-Key': conf.key } };
      const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
      const [cal, q] = await Promise.all([
        jsonReq(`${base}/api/v3/calendar?start=${day(-1)}&end=${day(radarr ? 60 : 14)}${radarr ? '' : '&includeSeries=true'}`, h, tr('Zły klucz API')),
        jsonReq(`${base}/api/v3/queue?pageSize=1`, h).catch(() => null)
      ]);
      const poster = imgs => { const p = (imgs || []).find(i => i.coverType === 'poster'); return p?.remoteUrl || (p?.url ? base + p.url.replace(/^\/?/, '/') + (p.url.includes('?') ? '&' : '?') + 'apikey=' + encodeURIComponent(conf.key) : null); };
      const items = (cal || []).map(x => radarr ? {
        title: x.title, sub: x.year, has: !!x.hasFile,
        date: Date.parse(x.digitalRelease || x.physicalRelease || x.inCinemas || '') || null,
        kind: x.digitalRelease ? tr('cyfrowo') : x.physicalRelease ? tr('na płycie') : tr('w kinach'), poster: poster(x.images)
      } : {
        title: x.series?.title || x.title, sub: `S${String(x.seasonNumber).padStart(2, '0')}E${String(x.episodeNumber).padStart(2, '0')} · ${x.title || ''}`, has: !!x.hasFile,
        date: Date.parse(x.airDateUtc || x.airDate || '') || null, poster: poster(x.series?.images)
      }).filter(x => x.date).sort((a, b) => a.date - b.date);
      return { items, queue: q?.totalRecords ?? null };
    },
    mini: d => { const week = d.items.filter(x => x.date > Date.now() && x.date - Date.now() < 7 * 864e5).length; return { text: tr('📅 {0} w tym tygodniu', week), posters: d.items.map(x => x.poster).filter(Boolean).slice(0, 3) }; },
    render(el, it, d, conf) {
      const head = widgetHead(el, radarr ? '🎥' : '📺', NAME, d.queue ? tr('{0} w kolejce', d.queue) : tr('nadchodzące'));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) + '/calendar' });
      if (!d.items.length) return widgetMsg(el, tr('Nic nie jest zaplanowane'));
      const when = ms => { const dd = new Date(ms); const today = new Date(); today.setHours(0, 0, 0, 0); const diff = Math.round((new Date(dd).setHours(0, 0, 0, 0) - today) / 864e5);
        return diff === 0 ? tr('dziś') : diff === 1 ? tr('jutro') : diff === -1 ? tr('wczoraj') : dd.toLocaleDateString(LOCALE(), { weekday: 'short', day: 'numeric', month: 'short' }); };
      if ((it.o?.view || 'list') === 'posters') {
        const row = mk('div', 'wd-posters');
        for (const x of d.items) {
          const a = mk('div', 'wd-poster'); a.title = `${x.title}\n${x.sub || ''}\n${when(x.date)}`;
          const im = mk('img'); im.alt = ''; im.loading = 'lazy'; im.src = x.poster || ''; im.onerror = () => { im.remove(); a.classList.add('noimg'); };
          a.append(im, mk('span', 'wd-poster-t', when(x.date)));
          row.append(a);
        }
        el.append(row); return;
      }
      const ul = mk('ul', 'nas-list wd-scroll wd-media-list');
      for (const x of d.items) {
        const li = mk('li');
        const top = mk('div', 'nas-dl-top'); top.append(mk('span', 'nas-name', x.title), mk('b', 'wd-arr-when' + (x.has ? ' ok' : ''), (x.has ? '✓ ' : '') + when(x.date)));
        li.append(top, mk('span', 'nas-dim', [x.sub, x.kind].filter(Boolean).join(' · ')));
        ul.append(li);
      }
      el.append(ul);
    }
  };
}

/* ---------- Immich, Nextcloud ---------- */
Object.assign(INTEGRATIONS, {
  sonarr: arrLike('sonarr'),
  radarr: arrLike('radarr'),
  immich: {
    name: 'Immich', icon: '🖼️', family: 'immich', def: [2, 2], min: [1, 1], every: 300000,
    hint: () => tr('Adres Immich, np. http://192.168.1.10:2283. Klucz API konta administratora: Ustawienia konta → Klucze API → Nowy klucz.'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:2283', req: true },
      { k: 'key', label: tr('Klucz API'), type: 'password', req: true }
    ],
    summary: d => tr('Zdjęcia: {0}, filmy: {1}', fmtNum(d.photos), fmtNum(d.videos)),
    async load(conf) {
      const base = integBase(conf.url), h = { headers: { 'x-api-key': conf.key, Accept: 'application/json' } };
      const s = await jsonReq(`${base}/api/server/statistics`, h, tr('Zły klucz API (potrzebny klucz administratora)')).catch(e => /HTTP 404/.test(e.message) ? jsonReq(`${base}/api/server-info/statistics`, h) : Promise.reject(e));
      return { photos: s.photos || 0, videos: s.videos || 0, usage: s.usage || 0, users: (s.usageByUser || []).length };
    },
    mini: d => ({ text: `🖼 ${fmtNum(d.photos)} · 🎞 ${fmtNum(d.videos)}` }),
    render(el, it, d, conf) {
      const head = widgetHead(el, '🖼️', 'Immich', fmtBytes(d.usage));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const box = mk('div', 'wd-media-stats');
      const add = (ic, l, n) => { const c = mk('div'); c.append(mk('span', 'wd-ms-ic', ic), mk('b', '', typeof n === 'number' ? fmtNum(n) : n), mk('span', 'nas-dim', l)); box.append(c); };
      add('🖼', tr('zdjęcia'), d.photos); add('🎞', tr('filmy'), d.videos);
      if (it.w >= 3 || it.h >= 3) { add('💾', tr('zajęte'), fmtBytes(d.usage)); if (d.users) add('👥', tr('użytkownicy'), d.users); }
      el.append(box);
    }
  },
  nextcloud: {
    name: 'Nextcloud', icon: '☁️', family: 'nextcloud', def: [2, 2], min: [1, 1], every: 120000,
    hint: () => tr('Adres Nextcloud, np. https://chmura.dom.lan, login administratora i hasło aplikacji (Ustawienia osobiste → Bezpieczeństwo → Utwórz nowe hasło aplikacji).'),
    fields: () => [
      { k: 'url', label: tr('Adres'), ph: 'http://192.168.1.10:8080', req: true },
      { k: 'user', label: tr('Login administratora'), ph: 'admin', req: true },
      { k: 'pass', label: tr('Hasło aplikacji'), type: 'password', req: true }
    ],
    summary: d => tr('Pliki: {0}, użytkownicy: {1}', fmtNum(d.files), fmtNum(d.users)),
    async load(conf) {
      const auth = 'Basic ' + btoa(unescape(encodeURIComponent(conf.user + ':' + (conf.pass || ''))));
      const j = await jsonReq(`${integBase(conf.url)}/ocs/v2.php/apps/serverinfo/api/v1/info?format=json`, { headers: { Authorization: auth, 'OCS-APIRequest': 'true', Accept: 'application/json' } }, tr('Zły login lub hasło (albo konto nie jest administratorem)'));
      const n = j.ocs?.data?.nextcloud || {}, a = j.ocs?.data?.activeUsers || {};
      return { version: n.system?.version, files: n.storage?.num_files || 0, users: n.storage?.num_users || 0, free: n.system?.freespace ?? null,
        active5: a.last5minutes ?? 0, active24: a.last24hours ?? 0, cpu: n.system?.cpuload?.[0] ?? null };
    },
    mini: d => ({ text: tr('👥 {0} aktywnych · 📄 {1}', d.active24, fmtNum(d.files)) }),
    render(el, it, d, conf) {
      const head = widgetHead(el, '☁️', 'Nextcloud', d.version ? 'v' + d.version : '');
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const box = mk('div', 'wd-media-stats');
      const add = (ic, l, n) => { const c = mk('div'); c.append(mk('span', 'wd-ms-ic', ic), mk('b', '', typeof n === 'number' ? fmtNum(n) : n), mk('span', 'nas-dim', l)); box.append(c); };
      add('📄', tr('pliki'), d.files); add('👥', tr('aktywni (24 h)'), d.active24);
      if (it.w >= 3 || it.h >= 3) { add('🧑', tr('użytkownicy'), d.users); if (d.free != null) add('💾', tr('wolne'), fmtBytes(d.free)); }
      el.append(box);
    }
  }
});

/* ================= Kilka pulpitów w jednej grupie ================= */
// g.dash – pulpit aktywny; g.dashPages = [{ id, name }]; g.dashPage = id aktywnego; g.dashStore = { id: pulpit } dla pozostałych.
// Pierwszy pulpit („główny”) sam przyjmuje nowe strony grupy; pozostałe pokazują tylko to, co do nich dodasz.
function ensurePages(g) {
  if (!Array.isArray(g.dashPages) || !g.dashPages.length) { g.dashPages = [{ id: uid(), name: tr('Pulpit') }]; g.dashPage = g.dashPages[0].id; }
  if (!g.dashPages.some(p => p.id === g.dashPage)) g.dashPage = g.dashPages[0].id;
  g.dashStore ||= {};
}
const isMainPage = g => !g.dashPages?.length || g.dashPages[0].id === g.dashPage;

function switchDashPage(g, id) {
  ensurePages(g);
  if (id === g.dashPage) return;
  if (dashEdit) toggleDashEdit(false);
  g.dashStore[g.dashPage] = g.dash || null;
  g.dash = g.dashStore[id] || null;
  delete g.dashStore[id];
  g.dashPage = id;
  if (!g.dash) g.dash = { sections: [{ id: uid(), name: '' }], items: [], seen: g.tiles.map(t => t.id) };
  save(); renderGrid(true);
}
function addDashPage(g) {
  ensurePages(g);
  const n = g.dashPages.length + 1;
  const name = prompt(tr('Nazwa nowego pulpitu, np. Praca, Dom, Serwer:'), tr('Pulpit {0}', n));
  if (name == null) return;
  const p = { id: uid(), name: name.trim() || tr('Pulpit {0}', n) };
  g.dashPages.push(p);
  g.dashStore[p.id] = { sections: [{ id: uid(), name: '' }], items: [], seen: g.tiles.map(t => t.id) };
  switchDashPage(g, p.id);
  if (!dashEdit) toggleDashEdit(true);
  toast(tr('Nowy pulpit – dodaj strony i widżety przyciskiem „+”'));
}
function dashPageMenu(g, p, x, y) {
  const i = g.dashPages.indexOf(p);
  const items = [{ text: p.name }];
  items.push({ label: tr('Zmień nazwę…'), action: () => { const n = prompt(tr('Nowa nazwa pulpitu:'), p.name); if (n?.trim()) { p.name = n.trim(); save(); renderGrid(false); } } });
  if (i > 0) items.push({ label: tr('← Przesuń w lewo'), action: () => { [g.dashPages[i - 1], g.dashPages[i]] = [g.dashPages[i], g.dashPages[i - 1]]; save(); renderGrid(false); } });
  if (i < g.dashPages.length - 1) items.push({ label: tr('Przesuń w prawo →'), action: () => { [g.dashPages[i + 1], g.dashPages[i]] = [g.dashPages[i], g.dashPages[i + 1]]; save(); renderGrid(false); } });
  items.push({ label: tr('📋 Powiel pulpit'), action: () => {
    const src = p.id === g.dashPage ? g.dash : g.dashStore[p.id];
    const np = { id: uid(), name: tr('{0} (kopia)', p.name) };
    const copy = structuredClone(src || { sections: [{ id: uid(), name: '' }], items: [] });
    for (const it of copy.items) { const old = it.id; it.id = uid(); if (it.kind?.startsWith('i:')) chrome.storage.local.get('integ_' + old).then(r => { if (r['integ_' + old]) chrome.storage.local.set({ ['integ_' + it.id]: r['integ_' + old] }); }); }
    g.dashPages.splice(i + 1, 0, np); g.dashStore[np.id] = copy; switchDashPage(g, np.id);
  } });
  if (g.dashPages.length > 1) items.push('-', { label: tr('Usuń pulpit'), danger: true, action: () => {
    if (!confirm(tr('Usunąć pulpit „{0}”? Strony zostaną w grupie, znikną tylko widżety i układ tego pulpitu.', p.name))) return;
    if (p.id === g.dashPage) { const other = g.dashPages.find(x => x.id !== p.id); switchDashPage(g, other.id); }
    g.dashPages = g.dashPages.filter(x => x.id !== p.id); delete g.dashStore[p.id];
    save(); renderGrid(false);
  } });
  showMenu(x, y, items);
}
function renderDashPages(grid, g) {
  const many = (g.dashPages?.length || 0) > 1;
  if (!many && !dashEdit) return;
  ensurePages(g);
  const bar = mk('div', 'dash-pages');
  for (const p of g.dashPages) {
    const b = mk('button', 'dash-page' + (p.id === g.dashPage ? ' on' : ''), p.name);
    b.type = 'button';
    b.onclick = () => switchDashPage(g, p.id);
    b.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); dashPageMenu(g, p, e.clientX, e.clientY); };
    if (dashEdit) b.ondblclick = e => dashPageMenu(g, p, e.clientX, e.clientY);
    bar.append(b);
  }
  if (dashEdit) {
    const add = mk('button', 'dash-page add', tr('+ Pulpit')); add.type = 'button'; add.title = tr('Dodaj kolejny pulpit w tej grupie');
    add.onclick = () => addDashPage(g);
    bar.append(add);
    bar.append(mk('span', 'nas-dim dash-pages-hint', tr('prawy przycisk na nazwie – zmień nazwę, przesuń, powiel, usuń')));
  }
  grid.append(bar);
}
// strony grupy, których nie ma na tym pulpicie – do dodania z menu „+”
function dashMissingTiles(g) {
  const on = new Set(g.dash.items.filter(i => i.t === 'tile').map(i => i.ref));
  return g.tiles.filter(t => !on.has(t.id));
}

/* ================= Wykresy: historia obciążenia ================= */
var hist = {};            // id widżetu -> [{ t, cpu, mem, rx, tx }]
var histSaveTm = null;
const HIST_MAX = 360;     // ok. godziny przy odświeżaniu co 10 s
async function loadHist() { try { hist = (await chrome.storage.local.get('hist')).hist || {}; } catch { hist = {}; } }
function pushHist(id, sample) {
  const a = hist[id] ||= [];
  const last = a[a.length - 1];
  if (last && Date.now() - last.t < 4000) return;
  a.push({ t: Date.now(), ...sample });
  const cutoff = Date.now() - 3600e3;
  while (a.length > HIST_MAX || (a.length && a[0].t < cutoff)) a.shift();
  clearTimeout(histSaveTm);
  histSaveTm = setTimeout(() => chrome.storage.local.set({ hist }).catch(() => {}), 30000);
}
// wykres liniowy SVG: series = [{ key, color, label }]; values 0..max (max null = automatycznie)
function sparkChart(points, series, { max = null, fmt = v => Math.round(v) + '%', title = '' } = {}) {
  const W = 300, H = 74, P = 2;
  const box = mk('div', 'wd-chart');
  const head = mk('div', 'wd-chart-head');
  head.append(mk('span', 'nas-dim', title));
  const legend = mk('span', 'wd-chart-leg');
  for (const s of series) {
    const last = points.length ? points[points.length - 1][s.key] : null;
    const l = mk('span'); const dot = mk('i'); dot.style.background = s.color;
    l.append(dot, document.createTextNode(`${s.label} ${last != null ? fmt(last) : '–'}`));
    legend.append(l);
  }
  head.append(legend);
  box.append(head);
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.classList.add('wd-chart-svg');
  const vals = points.flatMap(p => series.map(s => p[s.key]).filter(v => v != null));
  const top = max ?? Math.max(1, ...vals) * 1.15;
  for (const f of [0.25, 0.5, 0.75]) { const ln = document.createElementNS(svgNS, 'line'); ln.setAttribute('x1', 0); ln.setAttribute('x2', W); ln.setAttribute('y1', H * f); ln.setAttribute('y2', H * f); ln.setAttribute('class', 'grid'); svg.append(ln); }
  if (points.length >= 2) {
    const t0 = points[0].t, t1 = points[points.length - 1].t || t0 + 1;
    const X = t => P + (W - 2 * P) * ((t - t0) / Math.max(1, t1 - t0));
    const Y = v => H - P - (H - 2 * P) * Math.min(1, Math.max(0, v / top));
    for (const s of series) {
      const pts = points.filter(p => p[s.key] != null).map(p => `${X(p.t).toFixed(1)},${Y(p[s.key]).toFixed(1)}`);
      if (pts.length < 2) continue;
      const area = document.createElementNS(svgNS, 'polygon');
      area.setAttribute('points', `${pts[0].split(',')[0]},${H} ${pts.join(' ')} ${pts[pts.length - 1].split(',')[0]},${H}`);
      area.setAttribute('fill', s.color); area.setAttribute('opacity', '.14');
      const line = document.createElementNS(svgNS, 'polyline');
      line.setAttribute('points', pts.join(' ')); line.setAttribute('fill', 'none'); line.setAttribute('stroke', s.color); line.setAttribute('stroke-width', '1.6'); line.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(area, line);
    }
  } else {
    const tx = document.createElementNS(svgNS, 'text'); tx.setAttribute('x', W / 2); tx.setAttribute('y', H / 2 + 4); tx.setAttribute('text-anchor', 'middle'); tx.setAttribute('class', 'wait');
    tx.textContent = tr('zbieram dane…'); svg.append(tx);
  }
  box.append(svg);
  if (points.length >= 2) {
    const mins = Math.max(1, Math.round((points[points.length - 1].t - points[0].t) / 60000));
    box.append(mk('div', 'wd-chart-foot nas-dim', tr('ostatnie {0} min', mins)));
  }
  return box;
}

/* wykresy w widżetach */
const CH_CPU = () => [{ key: 'cpu', color: 'var(--accent)', label: tr('CPU') }, { key: 'mem', color: '#e6b450', label: tr('RAM') }];
const CH_NET = () => [{ key: 'rx', color: '#2fb164', label: '↓' }, { key: 'tx', color: '#a463f2', label: '↑' }];
INTEGRATIONS.syno.views = () => [{ v: 'bars', label: tr('Obciążenie teraz') }, { v: 'chart', label: tr('Wykresy – ostatnia godzina') }];
{
  const r0 = INTEGRATIONS.syno.render;
  INTEGRATIONS.syno.render = (el, it, d, conf) => {
    if (it.o?.view === 'chart') {
      const head = widgetHead(el, '🖥', d.model || 'Synology', [Number.isFinite(d.temp) ? '🌡 ' + d.temp + ' °C' : '', d.cpu != null ? 'CPU ' + Math.round(d.cpu) + '%' : ''].filter(Boolean).join(' · '));
      head.classList.add('wd-link'); head.onclick = () => chrome.tabs.create({ url: integBase(conf.url) });
      const pts = hist[it.id] || [];
      el.append(sparkChart(pts, CH_CPU(), { max: 100, title: tr('Procesor i pamięć') }));
      if (it.h >= 3 || it.w >= 4) el.append(sparkChart(pts, CH_NET(), { fmt: v => fmtSpeed(v), title: tr('Sieć') }));
      return;
    }
    r0(el, it, d, conf);
    if (it.h >= 3) el.append(sparkChart(hist[it.id] || [], CH_CPU(), { max: 100, title: tr('Ostatnia godzina') }));
  };
}
{
  const p0 = INTEGRATIONS.proxmox.render;
  INTEGRATIONS.proxmox.render = (el, it, d, conf) => {
    p0(el, it, d, conf);
    if ((it.o?.view === 'nodes' && it.h >= 2) || it.h >= 4) el.append(sparkChart(hist[it.id] || [], CH_CPU(), { max: 100, title: tr('Średnio na węzłach') }));
  };
}
{
  const s0 = WIDGET_RENDER.server;
  WIDGET_RENDER.server = (el, it) => {
    s0(el, it);
    if (nasData && (it.o?.chart || it.h >= 3)) el.append(sparkChart(hist.nas || [], CH_CPU(), { max: 100, title: tr('Ostatnia godzina') }));
  };
}
