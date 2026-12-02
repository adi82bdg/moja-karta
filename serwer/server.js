// Moja Karta – serwer domowy (Docker)
// Zbiera dane z serwera NAS, Dockera i domowych usług i podaje je dodatkowi Moja Karta.
// Jeden plik, bez dodatkowych bibliotek – wystarczy obraz node:22-alpine.
// Konfiguracja przez zmienne środowiskowe (patrz docker-compose.yml i README.md).
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const VERSION = '1.0.0';
const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
const yes = v => /^(1|tak|true|yes|on)$/i.test(String(v || '').trim());

const CFG = {
  port: parseInt(env('PORT', '8787'), 10) || 8787,
  name: env('NAZWA') || env('NAME'),
  dataDir: env('DATA_DIR', '/data'),
  proc: env('HOST_PROC', '/proc'),
  dockerSocket: env('DOCKER_SOCKET', '/var/run/docker.sock'),
  dockerControl: yes(env('DOCKER_CONTROL', 'nie')),
  volumes: parseList(env('VOLUMES')).map(([name, p]) => ({ name, path: p || name })),
  services: parseList(env('SERVICES')).filter(([, u]) => /^https?:\/\//i.test(u || '')).map(([name, url]) => ({ name, url })),
  dsm: { url: env('DSM_URL').replace(/\/+$/, ''), user: env('DSM_USER'), pass: env('DSM_PASS') },
  qbit: { url: env('QBIT_URL').replace(/\/+$/, ''), user: env('QBIT_USER'), pass: env('QBIT_PASS') },
  downloadsFrom: env('DOWNLOADS').toLowerCase()      // ds | qbit | (puste = co jest skonfigurowane)
};

// „Nazwa=wartość” rozdzielane średnikiem albo nową linią
function parseList(s) {
  return String(s || '').split(/[\n;]+/).map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf('=');
    return i < 0 ? [x, ''] : [x.slice(0, i).trim(), x.slice(i + 1).trim()];
  });
}

/* ---------- klucz dostępu ---------- */
function loadToken() {
  const fromEnv = env('TOKEN') || env('KLUCZ');
  if (fromEnv) return fromEnv;
  const file = path.join(CFG.dataDir, 'klucz.txt');
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t.length >= 20) return t;
  } catch {}
  const t = crypto.randomBytes(24).toString('base64url');
  try {
    fs.mkdirSync(CFG.dataDir, { recursive: true });
    fs.writeFileSync(file, t + '\n', { mode: 0o600 });
    console.log(`Utworzono klucz dostępu w ${file}`);
  } catch (e) {
    console.log(`Nie udało się zapisać klucza (${e.message}) – klucz działa do restartu kontenera.`);
  }
  console.log(`Klucz dostępu: ${t}`);
  return t;
}
const TOKEN = loadToken();
function authorized(req) {
  const h = String(req.headers.authorization || '');
  const got = Buffer.from(h.replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/* ---------- zapytania HTTP(S) na zewnątrz ---------- */
// Domowe urządzenia często mają certyfikat z własnym podpisem – nie odrzucamy go.
function request(url, { method = 'GET', headers = {}, body = null, timeout = 8000, socketPath = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = socketPath ? null : new URL(url);
    const lib = !u || u.protocol === 'http:' ? http : https;
    const opts = socketPath
      ? { socketPath, path: url, method, headers }
      : { method, headers, rejectUnauthorized: false, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search };
    const req = lib.request(opts, res => {
      const chunks = [];
      let size = 0;
      res.on('data', c => { size += c.length; if (size < 8e6) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const json = t => { try { return JSON.parse(t); } catch { return null; } };
const form = o => Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');

/* ---------- 1. stan serwera (bez hasła: /proc i statfs) ---------- */
let cpuPrev = null, cpuNow = null;
function readCpu() {
  try {
    const line = fs.readFileSync(path.join(CFG.proc, 'stat'), 'utf8').split('\n')[0];
    const v = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (v[3] || 0) + (v[4] || 0);
    const total = v.reduce((a, b) => a + b, 0);
    if (cpuPrev && total > cpuPrev.total) cpuNow = Math.round(100 * (1 - (idle - cpuPrev.idle) / (total - cpuPrev.total)));
    cpuPrev = { idle, total };
  } catch {}
}
readCpu();
setTimeout(readCpu, 1000).unref();
setInterval(readCpu, 5000).unref();

function readMem() {
  try {
    const m = {};
    for (const l of fs.readFileSync(path.join(CFG.proc, 'meminfo'), 'utf8').split('\n')) {
      const x = l.match(/^(\w+):\s+(\d+)/);
      if (x) m[x[1]] = Number(x[2]) * 1024;
    }
    const total = m.MemTotal || 0;
    const avail = m.MemAvailable ?? ((m.MemFree || 0) + (m.Buffers || 0) + (m.Cached || 0));
    return total ? { total, used: Math.max(0, total - avail) } : null;
  } catch { return null; }
}
function readUptime() {
  try { return Math.round(parseFloat(fs.readFileSync(path.join(CFG.proc, 'uptime'), 'utf8'))); } catch { return null; }
}
async function readVolumes() {
  const out = [];
  for (const v of CFG.volumes) {
    try {
      const s = await fs.promises.statfs(v.path);
      const total = s.blocks * s.bsize, free = s.bavail * s.bsize;
      out.push({ name: v.name, total, used: Math.max(0, total - free) });
    } catch (e) { out.push({ name: v.name, error: e.code || e.message }); }
  }
  return out;
}
async function systemInfo() {
  let load = null;
  try { load = os.loadavg().map(x => Math.round(x * 100) / 100); } catch {}
  return { cpu: cpuNow, mem: readMem(), uptime: readUptime(), load, cpus: os.cpus()?.length || null, volumes: await readVolumes() };
}

/* ---------- 1b. DSM (opcjonalnie): model, temperatura, dyski ---------- */
const dsm = { apis: null, sid: null, cache: null, cacheAt: 0 };
async function dsmApis() {
  if (dsm.apis) return dsm.apis;
  const r = await request(`${CFG.dsm.url}/webapi/query.cgi?api=SYNO.API.Info&version=1&method=query&query=all`);
  const j = json(r.text);
  if (!j?.success) throw new Error('DSM: brak odpowiedzi API (sprawdź DSM_URL)');
  return (dsm.apis = j.data);
}
async function dsmCall(api, method, params = {}, { post = false, retry = true } = {}) {
  const apis = await dsmApis();
  const info = apis[api];
  if (!info) throw new Error(`DSM: brak ${api}`);
  if (!dsm.sid && api !== 'SYNO.API.Auth') await dsmLogin();
  const q = { api, version: params.version || info.maxVersion, method, ...params, _sid: api === 'SYNO.API.Auth' ? undefined : dsm.sid };
  delete q.version_;
  const url = `${CFG.dsm.url}/webapi/${info.path}`;
  const r = post
    ? await request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(q) })
    : await request(url + '?' + form(q));
  const j = json(r.text);
  if (!j) throw new Error('DSM: zła odpowiedź');
  if (!j.success) {
    const code = j.error?.code;
    if (retry && [105, 106, 107, 119].includes(code)) { dsm.sid = null; return dsmCall(api, method, params, { post, retry: false }); }
    const why = { 400: 'złe hasło lub login', 401: 'konto wyłączone', 402: 'brak uprawnień', 403: 'konto ma weryfikację dwuetapową', 406: 'konto wymaga weryfikacji dwuetapowej', 105: 'brak uprawnień' }[code];
    throw new Error(`DSM: ${why || 'błąd ' + code}`);
  }
  return j.data;
}
async function dsmLogin() {
  const info = (await dsmApis())['SYNO.API.Auth'];
  const d = await dsmCall('SYNO.API.Auth', 'login', {
    version: Math.min(info?.maxVersion || 6, 6), account: CFG.dsm.user, passwd: CFG.dsm.pass, session: 'MojaKarta', format: 'sid'
  }, { post: true, retry: false });
  dsm.sid = d.sid;
}
async function dsmInfo() {
  if (!CFG.dsm.url || !CFG.dsm.user) return null;
  if (dsm.cache && Date.now() - dsm.cacheAt < 60000) return dsm.cache;
  const out = {};
  try {
    const i = await dsmCall('SYNO.DSM.Info', 'getinfo', { version: 2 });
    Object.assign(out, { model: i.model, temp: i.temperature ?? null, tempWarn: !!i.temperature_warn, uptime: i.uptime ?? null, dsm: i.version_string || null });
  } catch (e) { out.error = e.message; }
  try {
    const s = await dsmCall('SYNO.Storage.CGI.Storage', 'load_info', { version: 1 });
    out.disks = (s.disks || []).map(d => ({
      name: d.name || d.id, model: (d.model || '').trim(), temp: d.temp ?? null,
      status: d.status || '', smart: d.smart_status || '',
      ok: (!d.status || d.status === 'normal') && (!d.smart_status || /normal|safe/i.test(d.smart_status)) && !d.exceed_bad_sector_thr && !d.below_remain_life_thr
    }));
    out.volumes = (s.volumes || []).map(v => ({
      name: (v.display_name || v.vol_path || v.id || '').replace(/^\//, ''), status: v.status || '',
      total: Number(v.size?.total) || 0, used: Number(v.size?.used) || 0, ok: !v.status || v.status === 'normal'
    }));
  } catch (e) { out.storageError = e.message; }
  dsm.cache = out; dsm.cacheAt = Date.now();
  return out;
}

/* ---------- 2. Docker ---------- */
const SELF = os.hostname();
async function docker(pathAndQuery, method = 'GET') {
  const r = await request(pathAndQuery, { method, socketPath: CFG.dockerSocket, headers: { Host: 'docker' }, timeout: 15000 });
  return r;
}
async function dockerList() {
  if (!fs.existsSync(CFG.dockerSocket)) return { error: 'brak dostępu do Dockera (podłącz /var/run/docker.sock)' };
  try {
    const r = await docker('/containers/json?all=1');
    if (r.status !== 200) return { error: 'Docker: HTTP ' + r.status };
    const list = (json(r.text) || []).map(c => ({
      id: c.Id.slice(0, 12),
      name: (c.Names?.[0] || '').replace(/^\//, ''),
      image: c.Image,
      state: c.State,                       // running, exited, paused, restarting, created, dead
      status: c.Status,                     // np. „Up 3 days (healthy)”
      health: /\(unhealthy\)/.test(c.Status) ? 'unhealthy' : /\(healthy\)/.test(c.Status) ? 'healthy' : '',
      self: c.Id.startsWith(SELF),
      ports: [...new Set((c.Ports || []).filter(p => p.PublicPort).map(p => p.PublicPort))].sort((a, b) => a - b)
    })).sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name));
    return { control: CFG.dockerControl, containers: list };
  } catch (e) { return { error: 'Docker: ' + e.message }; }
}
async function dockerAction(id, action) {
  if (!CFG.dockerControl) return [403, { error: 'Sterowanie kontenerami jest wyłączone (DOCKER_CONTROL)' }];
  if (!/^[a-f0-9]{12,64}$/.test(id) || !['start', 'stop', 'restart'].includes(action)) return [400, { error: 'zła prośba' }];
  if (SELF && (id.startsWith(SELF) || SELF.startsWith(id)) && action !== 'restart') return [400, { error: 'Nie można zatrzymać serwera Mojej Karty z niego samego' }];
  const r = await docker(`/containers/${id}/${action}?t=10`, 'POST');
  if (r.status === 204 || r.status === 304) return [200, { ok: true }];
  return [502, { error: (json(r.text)?.message) || 'Docker: HTTP ' + r.status }];
}

/* ---------- 3. czy usługi działają ---------- */
let services = CFG.services.map(s => ({ ...s, up: null }));
async function checkOne(s) {
  const t0 = Date.now();
  try {
    let r = await request(s.url, { method: 'HEAD', timeout: 6000 });
    if (r.status === 405 || r.status === 501) r = await request(s.url, { timeout: 6000 });
    return { ...s, up: r.status < 500, code: r.status, ms: Date.now() - t0, checked: Date.now() };
  } catch (e) {
    return { ...s, up: false, code: 0, error: e.code || e.message, ms: Date.now() - t0, checked: Date.now() };
  }
}
async function checkServices() { services = await Promise.all(CFG.services.map(checkOne)); }
if (CFG.services.length) { checkServices(); setInterval(checkServices, 60000).unref(); }

/* ---------- 4. pobieranie: Download Station albo qBittorrent ---------- */
const dlSource = () => {
  if (CFG.downloadsFrom === 'qbit' && CFG.qbit.url) return 'qbit';
  if (CFG.downloadsFrom === 'ds' && CFG.dsm.url) return 'ds';
  if (CFG.downloadsFrom === 'brak' || CFG.downloadsFrom === 'none') return null;
  return CFG.qbit.url ? 'qbit' : CFG.dsm.url && CFG.dsm.user ? 'ds' : null;
};
const DS_STATUS = { waiting: 'waiting', downloading: 'downloading', paused: 'paused', finishing: 'downloading', finished: 'done', hash_checking: 'checking', seeding: 'seeding', filehosting_waiting: 'waiting', extracting: 'downloading', error: 'error' };
async function dsTasks() {
  const d = await dsmCall('SYNO.DownloadStation.Task', 'list', { version: 1, additional: 'transfer' });
  return (d.tasks || []).map(t => {
    const size = Number(t.size) || 0, done = Number(t.additional?.transfer?.size_downloaded) || 0;
    return { id: t.id, name: t.title, size, done, speed: Number(t.additional?.transfer?.speed_download) || 0, status: DS_STATUS[t.status] || t.status };
  });
}
async function dsAdd(url) { await dsmCall('SYNO.DownloadStation.Task', 'create', { version: 1, uri: url }, { post: true }); }

const qb = { cookie: '' };
async function qbReq(p, body, retry = true) {
  const headers = { Referer: CFG.qbit.url, Origin: CFG.qbit.url };
  if (qb.cookie) headers.Cookie = qb.cookie;
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  const r = await request(CFG.qbit.url + p, { method: body ? 'POST' : 'GET', headers, body });
  if (r.status === 403 && retry && CFG.qbit.user) { await qbLogin(); return qbReq(p, body, false); }
  if (r.status >= 400) throw new Error('qBittorrent: HTTP ' + r.status);
  return r;
}
async function qbLogin() {
  const r = await request(CFG.qbit.url + '/api/v2/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: CFG.qbit.url, Origin: CFG.qbit.url },
    body: form({ username: CFG.qbit.user, password: CFG.qbit.pass })
  });
  const c = [].concat(r.headers['set-cookie'] || []).map(x => x.split(';')[0]).find(x => x.startsWith('SID='));
  if (!c || /fails/i.test(r.text)) throw new Error('qBittorrent: złe hasło lub login');
  qb.cookie = c;
}
const QB_STATUS = s => /^(downloading|forcedDL|metaDL|forcedMetaDL)$/.test(s) ? 'downloading'
  : /^(pausedDL|stoppedDL)$/.test(s) ? 'paused'
  : /^(uploading|forcedUP|stalledUP|queuedUP)$/.test(s) ? 'seeding'
  : /^(pausedUP|stoppedUP)$/.test(s) ? 'done'
  : /^(queuedDL|stalledDL|allocating|moving)$/.test(s) ? 'waiting'
  : /^(checkingDL|checkingUP|checkingResumeData)$/.test(s) ? 'checking'
  : /error|missingFiles/.test(s) ? 'error' : s;
async function qbTasks() {
  const list = json((await qbReq('/api/v2/torrents/info?sort=added_on&reverse=true')).text) || [];
  return list.map(t => ({ id: t.hash, name: t.name, size: t.size || t.total_size || 0, done: t.downloaded ?? Math.round((t.progress || 0) * (t.size || 0)), speed: t.dlspeed || 0, status: QB_STATUS(t.state) }));
}
async function qbAdd(url) { await qbReq('/api/v2/torrents/add', form({ urls: url })); }

async function downloads() {
  const src = dlSource();
  if (!src) return null;
  try {
    const tasks = src === 'ds' ? await dsTasks() : await qbTasks();
    return { source: src, tasks: tasks.slice(0, 30), active: tasks.filter(t => t.status === 'downloading').length };
  } catch (e) { return { source: src, error: e.message }; }
}
async function addDownload(url) {
  const src = dlSource();
  if (!src) return [400, { error: 'Pobieranie nie jest skonfigurowane (DSM_URL albo QBIT_URL)' }];
  if (!/^(https?|ftps?|magnet|ed2k|thunder):/i.test(url || '')) return [400, { error: 'To nie jest link do pobrania' }];
  try { src === 'ds' ? await dsAdd(url) : await qbAdd(url); return [200, { ok: true, source: src }]; }
  catch (e) { return [502, { error: e.message }]; }
}

/* ---------- serwer HTTP ---------- */
function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(code === 204 ? '' : JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(resolve => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 1e5) req.destroy(); });
    req.on('end', () => resolve(json(s) || {}));
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method === 'OPTIONS') return send(res, 204);
    if (u.pathname === '/') return send(res, 200, { app: 'moja-karta-serwer', version: VERSION });
    if (!authorized(req)) return send(res, 401, { error: 'Zły klucz dostępu' });

    if (req.method === 'GET' && u.pathname === '/api/status') {
      const [system, dsmData, dock, dl] = await Promise.all([systemInfo(), dsmInfo().catch(e => ({ error: e.message })), dockerList(), downloads()]);
      return send(res, 200, {
        app: 'moja-karta-serwer', version: VERSION, time: Date.now(),
        name: CFG.name || dsmData?.model || os.hostname(),
        system, dsm: dsmData, docker: dock, services, downloads: dl
      });
    }
    let m;
    if (req.method === 'POST' && (m = u.pathname.match(/^\/api\/docker\/([a-f0-9]+)\/(start|stop|restart)$/))) {
      const [code, body] = await dockerAction(m[1], m[2]);
      return send(res, code, body);
    }
    if (req.method === 'POST' && u.pathname === '/api/downloads') {
      const b = await readBody(req);
      const [code, body] = await addDownload(String(b.url || '').trim());
      return send(res, code, body);
    }
    if (req.method === 'POST' && u.pathname === '/api/services/check') {
      await checkServices();
      return send(res, 200, { services });
    }
    send(res, 404, { error: 'Nie ma takiej strony' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

server.listen(CFG.port, () => {
  console.log(`Moja Karta – serwer ${VERSION} działa na porcie ${CFG.port}`);
  console.log(`Dyski: ${CFG.volumes.map(v => v.name).join(', ') || 'brak'} · usługi: ${CFG.services.length} · Docker: ${fs.existsSync(CFG.dockerSocket) ? (CFG.dockerControl ? 'podgląd i sterowanie' : 'podgląd') : 'brak'} · DSM: ${CFG.dsm.url ? 'tak' : 'nie'} · pobieranie: ${dlSource() || 'brak'}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); process.exit(0); });
