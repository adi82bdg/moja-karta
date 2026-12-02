// Kopia zapasowa na Google Drive (REST API v3, uprawnienie drive.file – dodatek widzi tylko pliki, które sam utworzył).
// Logowanie: chrome.identity.launchWebAuthFlow – działa w Chrome, Edge, Operze i Firefoksie.
import { DRIVE_CLIENT_ID } from './drive-config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'Moja Karta – kopie';
const KEEP = 10; // tyle najnowszych kopii zostaje na Dysku

export const driveConfigured = () => !!DRIVE_CLIENT_ID;
export const driveRedirectUrl = () => chrome.identity?.getRedirectURL?.() || '';

export async function driveState() {
  return (await chrome.storage.local.get('drive')).drive || {};
}
async function setState(patch) {
  const d = await driveState();
  Object.assign(d, patch);
  await chrome.storage.local.set({ drive: d });
  return d;
}

// token trzymany tylko w pamięci sesji przeglądarki
async function cachedToken() {
  const c = (await chrome.storage.session?.get('driveToken'))?.driveToken;
  return c && c.exp > Date.now() + 60000 ? c.token : null;
}

async function getToken(interactive) {
  const cached = await cachedToken();
  if (cached) return cached;
  if (!driveConfigured()) throw new Error('not-configured');
  if (!chrome.identity?.launchWebAuthFlow) throw new Error('no-identity');
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: DRIVE_CLIENT_ID,
    response_type: 'token',
    redirect_uri: driveRedirectUrl(),
    scope: SCOPE,
    include_granted_scopes: 'true',
    prompt: interactive ? 'select_account' : 'none'
  });
  let res;
  try {
    res = await chrome.identity.launchWebAuthFlow({ url, interactive });
  } catch (e) {
    throw new Error(interactive ? (e?.message || 'auth-failed') : 'reconnect');
  }
  const p = new URLSearchParams((res || '').split('#')[1] || '');
  const token = p.get('access_token');
  if (!token) throw new Error(p.get('error') || (interactive ? 'auth-failed' : 'reconnect'));
  const exp = Date.now() + (Number(p.get('expires_in')) || 3600) * 1000;
  await chrome.storage.session?.set({ driveToken: { token, exp } });
  return token;
}

async function api(token, url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  if (r.status === 401) { await chrome.storage.session?.remove('driveToken'); throw new Error('reconnect'); }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.status === 204 ? null : (opts.raw ? r : r.json());
}

const q = s => encodeURIComponent(s);

// wykonaj z tokenem; gdy Google odrzuci token (wygasł), odnów go raz i spróbuj ponownie
async function withToken(interactive, fn) {
  try {
    return await fn(await getToken(interactive));
  } catch (e) {
    if (e.message !== 'reconnect') throw e;
    await chrome.storage.session?.remove('driveToken');
    return fn(await getToken(interactive));
  }
}

async function ensureFolder(token) {
  const st = await driveState();
  if (st.folderId) {
    try {
      const f = await api(token, `${API}/files/${st.folderId}?fields=id,trashed`);
      if (!f.trashed) return f.id;
    } catch (e) { if (e.message === 'reconnect') throw e; }
  }
  const name = FOLDER.replace(/'/g, "\\'");
  const found = await api(token, `${API}/files?q=${q(`name='${name}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)}&fields=files(id)&spaces=drive`);
  let id = found.files?.[0]?.id;
  if (!id) {
    const f = await api(token, `${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' })
    });
    id = f.id;
  }
  await setState({ folderId: id });
  return id;
}

// połączenie: okno logowania Google, potem utworzenie folderu na Dysku
export async function driveConnect() {
  await chrome.storage.session?.remove('driveToken');
  const token = await getToken(true);
  await ensureFolder(token);
  return setState({ connected: true, error: null, connectedAt: Date.now() });
}

export async function driveDisconnect() {
  const token = await cachedToken();
  if (token) { try { await fetch(`https://oauth2.googleapis.com/revoke?token=${q(token)}`, { method: 'POST' }); } catch {} }
  await chrome.storage.session?.remove('driveToken');
  await chrome.storage.local.set({ drive: { connected: false, auto: (await driveState()).auto } });
}

export async function driveList(interactive = true) {
  return withToken(interactive, async token => {
  const folder = await ensureFolder(token);
  const r = await api(token, `${API}/files?q=${q(`'${folder}' in parents and trashed=false`)}&orderBy=createdTime desc&fields=files(id,name,size,createdTime,modifiedTime)&pageSize=100`);
  return r.files || [];
  });
}

// json = tekst kopii (ten sam format co plik w Pobranych); jedna kopia dziennie – nadpisywana
export async function driveUpload(json, interactive = false) {
  try {
    await withToken(interactive, async token => {
    const folder = await ensureFolder(token);
    const name = `moja-karta-${new Date().toLocaleDateString('sv-SE')}.json`;
    const found = await api(token, `${API}/files?q=${q(`name='${name}' and '${folder}' in parents and trashed=false`)}&fields=files(id)`);
    const existing = found.files?.[0]?.id;
    if (existing) {
      await api(token, `${UPLOAD}/files/${existing}?uploadType=media&fields=id`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json
      });
    } else {
      const boundary = 'mk' + Math.random().toString(36).slice(2);
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name, parents: [folder], mimeType: 'application/json' }) +
        `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${boundary}--`;
      await api(token, `${UPLOAD}/files?uploadType=multipart&fields=id`, {
        method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body
      });
    }
    // zostaw KEEP najnowszych
    const all = await api(token, `${API}/files?q=${q(`'${folder}' in parents and trashed=false`)}&orderBy=createdTime desc&fields=files(id)&pageSize=100`);
    for (const f of (all.files || []).slice(KEEP)) {
      try { await api(token, `${API}/files/${f.id}`, { method: 'DELETE' }); } catch {}
    }
    });
    await setState({ connected: true, last: Date.now(), size: json.length, error: null });
    return { ok: true, size: json.length };
  } catch (e) {
    await setState({ error: e.message === 'reconnect' ? 'reconnect' : (e.message || 'error') });
    throw e;
  }
}

export async function driveDownload(id) {
  return withToken(true, async token => (await api(token, `${API}/files/${id}?alt=media`, { raw: true })).json());
}
