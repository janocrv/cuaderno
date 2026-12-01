/* Trabajos en grupo en la edición iPad (01-12-2026).
   Versión para el navegador de escritorio/trabajos.js, solo con el BUZÓN de Cuaderno (Cloudflare Worker): mismo formato
   cifrado (CDZ1 + AES-256-GCM), misma llave del buzón y mismos códigos cortos (scrypt), así un trabajo creado en el Mac o
   el PC se abre en el iPad con su código y al revés. Los trabajos antiguos de «carpeta compartida» no están disponibles
   aquí (necesitan Drive en el ordenador).
   Responde a las mismas rutas /api/trabajos… que el programa de escritorio, interceptando fetch: la interfaz no cambia.
   En este iPad (IndexedDB «cuaderno-trabajos») quedan tu lista de trabajos con su clave, el borrador y las últimas copias. */
(() => {
  'use strict';
  const BUZON = String(window.CUADERNO_BUZON || '').replace(/\/+$/, '');
  const MAGIC = [67, 68, 90, 49];   // 'CDZ1'
  const DEVICE = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'iPad'
    : /iPhone/.test(navigator.userAgent) ? 'iPhone' : 'Navegador';
  const te = new TextEncoder(), td = new TextDecoder();
  const safe = id => typeof id === 'string' && /^[\w-]{6,64}$/.test(id);
  const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const b64url = u8 => b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : b64url(crypto.getRandomValues(new Uint8Array(16)));

  /* ---------- almacén local (IndexedDB) ---------- */
  let dbp = null;
  const db = () => dbp || (dbp = new Promise((ok, ko) => { const r = indexedDB.open('cuaderno-trabajos', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }));
  const kvGet = async k => { const d = await db(); return new Promise((ok, ko) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); };
  const kvSet = async (k, v) => { const d = await db(); return new Promise((ok, ko) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => ko(t.error); }); };
  const list = async () => (await kvGet('lista')) || [];
  const saveList = l => kvSet('lista', l);
  const find = async id => (await list()).find(t => t.id === id);
  const readLocal = async id => (await kvGet('local:' + id)) || {};
  const writeLocal = async (id, patch) => { const l = { ...(await readLocal(id)), ...patch }; await kvSet('local:' + id, l); return l; };
  const myId = () => { let id = localStorage.getItem('cuaderno-web-instancia'); if (!id) { id = uuid(); localStorage.setItem('cuaderno-web-instancia', id); } return id; };

  /* ---------- cifrado (idéntico al del escritorio) ---------- */
  const keyCache = new Map();
  const aesKey = raw => { const id = b64(raw); if (!keyCache.has(id)) keyCache.set(id, crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])); return keyCache.get(id); };
  async function enc0(raw, plain) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(raw), plain));   // datos + etiqueta
    return cat(new Uint8Array(MAGIC), iv, out.subarray(out.length - 16), out.subarray(0, out.length - 16));
  }
  async function dec0(raw, buf) {
    if (!buf || buf.length < 32 || MAGIC.some((m, i) => buf[i] !== m)) throw new Error('formato');
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.subarray(4, 16) }, await aesKey(raw), cat(buf.subarray(32), buf.subarray(16, 32))));
  }
  const enc = (raw, obj) => enc0(raw, te.encode(JSON.stringify(obj)));
  const dec = async (raw, buf) => JSON.parse(td.decode(await dec0(raw, buf)));
  async function encFile(raw, meta, bytes) { const m = te.encode(JSON.stringify(meta)), len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, m.length); return enc0(raw, cat(len, m, bytes)); }
  async function decFile(raw, buf) { const p = await dec0(raw, buf), n = new DataView(p.buffer, p.byteOffset).getUint32(0); return { meta: JSON.parse(td.decode(p.subarray(4, 4 + n))), bytes: p.subarray(4 + n) }; }
  const keyOf = t => unb64(t.k);
  const tokenOf = async t => hex(await crypto.subtle.digest('SHA-256', cat(keyOf(t), te.encode(':cuaderno-buzon'))));

  /* scrypt (RFC 7914) para los códigos cortos; WebCrypto no lo trae. N=2^15, r=8, p=1 → 32 MB, 1–3 s en un iPad. */
  async function scrypt(pass, salt, N, r, p, dkLen) {
    const pbkdf2 = async (pw, s, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: s, iterations: 1, hash: 'SHA-256' }, await crypto.subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']), len * 8));
    const P = te.encode(pass), B = await pbkdf2(P, te.encode(salt), p * 128 * r);
    const R = 32 * r, X = new Uint32Array(R), Y = new Uint32Array(R), V = new Uint32Array(R * N), T = new Uint32Array(16), S = new Uint32Array(16);
    const rot = (a, b) => (a << b) | (a >>> (32 - b));
    function salsa(x) {
      S.set(x); const s = S;
      for (let i = 0; i < 8; i += 2) {
        s[4] ^= rot(s[0] + s[12], 7); s[8] ^= rot(s[4] + s[0], 9); s[12] ^= rot(s[8] + s[4], 13); s[0] ^= rot(s[12] + s[8], 18);
        s[9] ^= rot(s[5] + s[1], 7); s[13] ^= rot(s[9] + s[5], 9); s[1] ^= rot(s[13] + s[9], 13); s[5] ^= rot(s[1] + s[13], 18);
        s[14] ^= rot(s[10] + s[6], 7); s[2] ^= rot(s[14] + s[10], 9); s[6] ^= rot(s[2] + s[14], 13); s[10] ^= rot(s[6] + s[2], 18);
        s[3] ^= rot(s[15] + s[11], 7); s[7] ^= rot(s[3] + s[15], 9); s[11] ^= rot(s[7] + s[3], 13); s[15] ^= rot(s[11] + s[7], 18);
        s[1] ^= rot(s[0] + s[3], 7); s[2] ^= rot(s[1] + s[0], 9); s[3] ^= rot(s[2] + s[1], 13); s[0] ^= rot(s[3] + s[2], 18);
        s[6] ^= rot(s[5] + s[4], 7); s[7] ^= rot(s[6] + s[5], 9); s[4] ^= rot(s[7] + s[6], 13); s[5] ^= rot(s[4] + s[7], 18);
        s[11] ^= rot(s[10] + s[9], 7); s[8] ^= rot(s[11] + s[10], 9); s[9] ^= rot(s[8] + s[11], 13); s[10] ^= rot(s[9] + s[8], 18);
        s[12] ^= rot(s[15] + s[14], 7); s[13] ^= rot(s[12] + s[15], 9); s[14] ^= rot(s[13] + s[12], 13); s[15] ^= rot(s[14] + s[13], 18);
      }
      for (let i = 0; i < 16; i++) x[i] = x[i] + s[i];
    }
    function blockMix() {   // X → X, usando Y
      T.set(X.subarray(R - 16));
      for (let i = 0; i < 2 * r; i++) { for (let k = 0; k < 16; k++) T[k] ^= X[i * 16 + k]; salsa(T); Y.set(T, i * 16); }
      for (let i = 0; i < r; i++) { X.set(Y.subarray(2 * i * 16, 2 * i * 16 + 16), i * 16); X.set(Y.subarray((2 * i + 1) * 16, (2 * i + 1) * 16 + 16), (i + r) * 16); }
    }
    for (let q = 0; q < p; q++) {
      const off = q * 128 * r, dv = new DataView(B.buffer, B.byteOffset + off, 128 * r);
      for (let i = 0; i < R; i++) X[i] = dv.getUint32(i * 4, true);
      for (let i = 0; i < N; i++) { V.set(X, i * R); blockMix(); }
      for (let i = 0; i < N; i++) { const j = X[R - 16] & (N - 1); for (let k = 0; k < R; k++) X[k] ^= V[j * R + k]; blockMix(); }
      for (let i = 0; i < R; i++) dv.setUint32(i * 4, X[i], true);
    }
    return pbkdf2(P, B, dkLen);
  }

  /* ---------- el buzón ---------- */
  async function call(url, opt = {}) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 30000);
    try { return await fetch0(url, { ...opt, signal: ctl.signal, cache: 'no-store' }); }
    catch (e) { throw new Error('No hay conexión con el buzón de Cuaderno. Comprueba internet y vuelve a intentarlo.'); }
    finally { clearTimeout(timer); }
  }
  function store(t) {
    if (!t.buzon) throw new Error('Este trabajo usa una carpeta compartida: ábrelo en el Mac o el PC.');
    const base = t.buzon + '/t/' + t.id + '/';
    const go = async (rel, opt = {}) => call(base + rel, { ...opt, headers: { Authorization: 'Bearer ' + await tokenOf(t), ...(opt.headers || {}) } });
    return {
      async get(rel) { const r = await go(rel); if (r.status === 404) return null; if (!r.ok) throw new Error('El buzón no responde (' + r.status + ').'); return new Uint8Array(await r.arrayBuffer()); },
      async put(rel, buf) { const r = await go(rel, { method: 'PUT', body: buf }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'El buzón no ha guardado el archivo (' + r.status + ').'); },
      async list(folder) { const r = await go('lista?carpeta=' + encodeURIComponent(folder + '/')); if (!r.ok) return []; return ((await r.json()).files || []).map(f => ({ name: f.name.slice(folder.length + 1), mtime: f.mtime })); },
    };
  }
  const getEnc = async (t, rel) => { try { return await dec(keyOf(t), await store(t).get(rel)); } catch (e) { return null; } };
  const putEnc = async (t, rel, obj) => store(t).put(rel, await enc(keyOf(t), obj));
  const cleanPerson = (p = {}) => ({
    name: String(p.name || '').trim().slice(0, 60) || 'Sin nombre',
    photo: typeof p.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(p.photo) && p.photo.length < 120000 ? p.photo : '',
  });
  async function writePerson(t, person, extra = {}) {
    const rel = 'personas/' + myId() + '.cdz', old = (await getEnc(t, rel)) || { joined: Date.now() };
    await putEnc(t, rel, { ...old, ...cleanPerson(person), id: myId(), device: DEVICE, seen: Date.now(), ...extra });
  }
  async function writeMeta(t, meta) { await putEnc(t, 'trabajo.cdz', meta); await writeLocal(t.id, { meta }); }

  async function summary(t) {
    const me = myId(), local = await readLocal(t.id);
    let meta = null, reachable = true;
    if (!t.buzon) reachable = false;
    else try { const raw = await store(t).get('trabajo.cdz'); meta = raw ? await dec(keyOf(t), raw) : null; } catch (e) { reachable = false; }
    const info = meta || local.meta || { name: t.name, owner: t.owner, accepted: [t.owner], refused: [] };
    const refused = new Set(info.refused || []);
    let people = [], docs = {};
    if (reachable) try {
      const st = store(t), [pl, dl] = await Promise.all([st.list('personas'), st.list('documento')]);
      for (const d of dl) docs[d.name.replace(/\.cdz$/, '')] = d.mtime;
      people = (await Promise.all(pl.map(f => getEnc(t, 'personas/' + f.name)))).filter(p => p && safe(p.id));
    } catch (e) { reachable = false; }
    const received = local.received || {};
    const members = people.filter(p => !refused.has(p.id)).map(p => ({
      id: p.id, name: p.name, photo: p.photo || '', device: p.device || '', seen: p.seen || 0, sent: p.sent || 0,
      me: p.id === me, owner: p.id === info.owner, accepted: true,
      news: p.id !== me && (docs[p.id] || 0) > (received[p.id] || 0),
    })).sort((a, b) => (b.owner - a.owner) || (a.name || '').localeCompare(b.name || ''));
    return {
      id: t.id, name: info.name || t.name, subject: t.subject || '', subjectHint: info.subjectHint || '', where: t.buzon ? 'buzon' : 'carpeta', folder: '', isOwner: info.owner === me, ownerName: info.ownerName || '', folderOk: !!meta, offline: !reachable, docTimes: docs,
      accepted: !refused.has(me), members, news: members.some(m => m.news), sentAt: local.sentAt || 0,
      hasDraft: typeof local.html === 'string',
    };
  }

  // Códigos cortos (K7PQ-4MZR-9TXA): iguales que en el escritorio
  const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ', PREFIX = 'CUADERNO-TRABAJO-';
  const normShort = c => String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const isShort = c => { const n = normShort(c); return n.length === 12 && [...n].every(ch => ABC.includes(ch)); };
  const newShort = () => [...crypto.getRandomValues(new Uint8Array(12))].map(x => ABC[x % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
  const shortLookup = async c => hex(await crypto.subtle.digest('SHA-256', te.encode('cuaderno-inv:' + normShort(c))));
  const shortKey = c => scrypt(normShort(c), 'cuaderno-invitacion-v1', 1 << 15, 8, 1, 32);
  async function shortFor(t) {
    if (t.inv) return t.inv;
    const code = newShort(), inv = { v: 1, id: t.id, name: (await summary(t)).name, k: t.k, b: t.buzon };
    const r = await call(t.buzon + '/i/' + await shortLookup(code), { method: 'PUT', body: await enc(await shortKey(code), inv) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'El buzón no ha guardado la invitación.');
    await saveList((await list()).map(x => x.id === t.id ? { ...x, inv: code } : x));
    return code;
  }
  async function openShort(code) {
    if (!BUZON) throw new Error('Esta copia de Cuaderno no tiene buzón configurado.');
    const r = await call(BUZON + '/i/' + await shortLookup(code));
    if (r.status === 404) throw new Error('No encuentro ese código. Revísalo; si te lo acaban de pasar, espera un minuto y vuelve a probar.');
    if (!r.ok) throw new Error('El buzón no responde (' + r.status + ').');
    const buf = new Uint8Array(await r.arrayBuffer());
    try { return await dec(await shortKey(code), buf); } catch (e) { throw new Error('Ese código no es válido.'); }
  }
  const parseCode = code => {
    const raw = String(code || '').trim().replace(/\s+/g, ''); if (!raw.startsWith(PREFIX)) throw new Error('Ese código no es una invitación de Cuaderno.');
    const d = JSON.parse(td.decode(unb64(raw.slice(PREFIX.length))));
    if (d.v !== 1 || !safe(d.id) || !d.k) throw new Error('La invitación está incompleta.');
    return d;
  };
  async function groupDocs(t) {
    const files = await store(t).list('docs').catch(() => []);
    const lists = (await Promise.all(files.map(f => getEnc(t, 'docs/' + f.name).then(x => x && { by: f.name.replace(/\.cdz$/, ''), ...x })))).filter(Boolean);
    const added = new Map(), removed = {};
    for (const l of lists) {
      for (const x of l.added || []) if (x && safe(x.fid) && (!added.has(x.fid) || added.get(x.fid).at < x.at)) added.set(x.fid, { ...x, by: l.by });
      for (const [fid, at] of Object.entries(l.removed || {})) removed[fid] = Math.max(removed[fid] || 0, at || 0);
    }
    return [...added.values()].filter(x => !(removed[x.fid] >= x.at)).sort((a, b) => b.at - a.at);
  }
  function saveBlob(name, bytes, type) {   // en el iPad: Safari lo enseña y deja guardarlo en Archivos
    const url = URL.createObjectURL(new Blob([bytes], { type: type || 'application/octet-stream' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name || 'archivo', target: '_blank', rel: 'noopener' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  async function handle(p, M, init, u) {
    try {
      if (M === 'GET' && p === '/api/trabajos') return json({ me: myId(), device: DEVICE, buzon: !!BUZON, trabajos: await Promise.all((await list()).map(t => summary(t).catch(e => ({ id: t.id, name: t.name, folderOk: false, members: [], error: e.message })))) });
      const id = u.searchParams.get('id'), t = id && await find(id);
      if (M === 'GET' && p === '/api/trabajos/estado') {
        if (!t) return json({ error: 'No encuentro ese trabajo.' }, 404);
        const s = await summary(t), states = [], received = {};
        if (s.offline) throw new Error('No hay conexión con el buzón de Cuaderno. Tu borrador está guardado; vuelve a intentarlo con internet.');
        await Promise.all(s.members.map(async m => {
          const d = await getEnc(t, 'documento/' + m.id + '.cdz');
          if (d && typeof d.state === 'string') { states.push(d.state); received[m.id] = s.docTimes[m.id] || 0; }
        }));
        const local = await readLocal(t.id);
        return json({ summary: s, states, received, local: { state: local.state || null, html: typeof local.html === 'string' ? local.html : null, sentHtml: local.sentHtml ?? null, received: local.received || {} } });
      }
      if (M === 'GET' && p === '/api/trabajos/invitacion') {
        if (!t) return json({ error: 'No encuentro ese trabajo.' }, 404);
        const inv = { v: 1, id: t.id, name: (await summary(t)).name, k: t.k, b: t.buzon };
        const long = PREFIX + b64url(te.encode(JSON.stringify(inv)));
        return json({ code: await shortFor(t), long, where: 'buzon' });
      }
      if (M === 'GET' && p === '/api/trabajos/archivo') {
        const fid = u.searchParams.get('fid'); if (!t || !safe(fid)) return json({}, 404);
        try { const { meta, bytes } = await decFile(keyOf(t), await store(t).get('archivos/' + fid + '.cdz')); return new Response(bytes, { headers: { 'Content-Type': meta.type || 'application/octet-stream' } }); }
        catch (e) { return json({}, 404); }
      }
      const bodyBytes = async () => { const b = init.body; if (b instanceof Blob) return new Uint8Array(await b.arrayBuffer()); if (b instanceof ArrayBuffer) return new Uint8Array(b); if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); return te.encode(String(b ?? '')); };
      if (M === 'POST' && p === '/api/trabajos/archivo') {
        const fid = u.searchParams.get('fid'); if (!t || !safe(fid)) return json({ error: 'Adjunto no válido.' }, 400);
        const bytes = await bodyBytes(); if (bytes.length > 25 * 1024 * 1024) throw new Error('El archivo supera los 25 MB.');
        const meta = { name: String(u.searchParams.get('nombre') || 'archivo').slice(0, 160), type: String(u.searchParams.get('tipo') || '').slice(0, 100), size: bytes.length, by: myId(), at: Date.now() };
        await store(t).put('archivos/' + fid + '.cdz', await encFile(keyOf(t), meta, bytes));
        return json({ ok: true });
      }
      if (M === 'GET' && p === '/api/trabajos/documentos') {
        if (!t) return json({ error: 'No encuentro ese trabajo.' }, 404);
        return json({ docs: await groupDocs(t) });
      }
      if (M === 'POST' && p === '/api/trabajos/documentos/aportar') {
        const fid = u.searchParams.get('fid'); if (!t || !safe(fid)) return json({ error: 'Documento no válido.' }, 400);
        const bytes = await bodyBytes(); if (!bytes.length) throw new Error('El archivo está vacío.');
        if (bytes.length > 25 * 1024 * 1024) throw new Error('El archivo supera los 25 MB.');
        const doc = { fid, name: String(u.searchParams.get('nombre') || 'documento').slice(0, 160), type: String(u.searchParams.get('tipo') || '').slice(0, 100), size: bytes.length, at: Date.now(), note: String(u.searchParams.get('nota') || '').slice(0, 200) };
        await store(t).put('archivos/' + fid + '.cdz', await encFile(keyOf(t), { name: doc.name, type: doc.type, size: doc.size, by: myId(), at: doc.at }, bytes));
        const mine = (await getEnc(t, 'docs/' + myId() + '.cdz')) || { added: [], removed: {} };
        mine.added = [...(mine.added || []).filter(x => x.fid !== fid), doc]; delete (mine.removed || {})[fid];
        await putEnc(t, 'docs/' + myId() + '.cdz', mine);
        return json({ ok: true, docs: await groupDocs(t) });
      }
      if (M !== 'POST') return json({}, 404);
      let d = {}; try { d = JSON.parse(typeof init.body === 'string' ? init.body : '{}'); } catch (e) {}
      if (p === '/api/trabajos/crear') {
        const name = String(d.name || '').trim().slice(0, 80); if (!name) throw new Error('Ponle un nombre al trabajo.');
        if (!BUZON) throw new Error('Esta copia de Cuaderno no tiene buzón configurado.');
        const key = crypto.getRandomValues(new Uint8Array(32)), tid = uuid(), me = myId();
        const t2 = { id: tid, name, buzon: BUZON, owner: me, k: b64(key), subject: String(d.subject || '').slice(0, 64) };
        await writeMeta(t2, { id: tid, name, owner: me, ownerName: cleanPerson(d.person).name, subjectHint: String(d.subjectShort || '').slice(0, 20), created: Date.now(), accepted: [me], refused: [] });
        await writePerson(t2, d.person);
        await saveList([...(await list()), t2]);
        return json({ ok: true, id: tid });
      }
      if (p === '/api/trabajos/unirse') {
        const inv = isShort(d.code) ? await openShort(d.code) : parseCode(d.code);
        if (inv.v !== 1 || !safe(inv.id) || !inv.k) throw new Error('La invitación está incompleta.');
        if (await find(inv.id)) return json({ ok: true, id: inv.id, already: true });
        if (!inv.b) throw new Error('Este trabajo usa una carpeta compartida de Drive: en el iPad solo se pueden abrir los trabajos del buzón. Ábrelo en el Mac o el PC.');
        if (!/^https:\/\/[\w.-]+(:\d+)?$/.test(inv.b) && !(/^(127\.0\.0\.1|localhost)$/.test(location.hostname) && /^http:\/\/127\.0\.0\.1:\d+$/.test(inv.b))) throw new Error('La invitación apunta a un buzón no válido.');
        const t2 = { id: inv.id, name: inv.name, buzon: inv.b, k: inv.k, subject: String(d.subject || '').slice(0, 64) };
        const meta = await getEnc(t2, 'trabajo.cdz');
        if (!meta || meta.id !== inv.id) throw new Error('No encuentro el trabajo «' + (inv.name || '') + '» en el buzón. Comprueba el código y tu conexión.');
        t2.name = meta.name; t2.owner = meta.owner;
        await writeLocal(inv.id, { meta }); await writePerson(t2, d.person);
        await saveList([...(await list()), t2]);
        return json({ ok: true, id: inv.id });
      }
      const t3 = await find(d.id);
      if (!t3) return json({ error: 'No encuentro ese trabajo.' }, 404);
      if (p === '/api/trabajos/visto') {
        const mine = await getEnc(t3, 'personas/' + myId() + '.cdz');
        if (!mine || Date.now() - (mine.seen || 0) > 60000 || d.force) await writePerson(t3, d.person);
        return json({ ok: true });
      }
      if (p === '/api/trabajos/borrador') {
        const patch = { html: String(d.html ?? '') }; if (typeof d.state === 'string') patch.state = d.state;
        await writeLocal(t3.id, patch); return json({ ok: true });
      }
      if (p === '/api/trabajos/recibido') { const l = await readLocal(t3.id); await writeLocal(t3.id, { received: { ...(l.received || {}), ...(d.received || {}) } }); return json({ ok: true, summary: await summary(t3) }); }
      if (p === '/api/trabajos/enviar') {
        if (typeof d.state !== 'string' || typeof d.html !== 'string') throw new Error('Faltan los datos del documento.');
        const now = Date.now();
        await putEnc(t3, 'documento/' + myId() + '.cdz', { state: d.state, at: now });
        const mineP = d.auto ? await getEnc(t3, 'personas/' + myId() + '.cdz') : null;
        if (!d.auto || !mineP || now - (mineP.seen || 0) > 5 * 60000) await writePerson(t3, d.person, { sent: now });
        const l = await readLocal(t3.id), copies = [...(l.copias || []), { state: d.state, html: d.html, at: now }].slice(-10);   // copias en este iPad: las 10 últimas
        await writeLocal(t3.id, { state: d.state, html: d.html, sentHtml: d.sentKey ?? d.html, sentAt: now, received: { ...(l.received || {}), ...(d.received || {}) }, copias: copies });
        return json({ ok: true, summary: await summary(t3) });
      }
      if (p === '/api/trabajos/aceptar') {
        const s = await summary(t3); if (!s.isOwner) throw new Error('Solo quien creó el trabajo puede aceptar a otras personas.');
        const meta = (await getEnc(t3, 'trabajo.cdz')) || (await readLocal(t3.id)).meta; if (!meta) throw new Error('No puedo leer la ficha del trabajo.');
        if (!safe(d.member) || d.member === meta.owner) throw new Error('Persona no válida.');
        meta.accepted = (meta.accepted || []).filter(x => x !== d.member); meta.refused = (meta.refused || []).filter(x => x !== d.member);
        (d.accept ? meta.accepted : meta.refused).push(d.member);
        await writeMeta(t3, meta); return json({ ok: true, summary: await summary(t3) });
      }
      if (p === '/api/trabajos/restaurar') {
        const local = await readLocal(t3.id); if (t3.owner !== myId() || !local.meta) throw new Error('Solo quien creó el trabajo puede restaurarlo.');
        await writeMeta(t3, local.meta); await writePerson(t3, d.person);
        if (local.state) await putEnc(t3, 'documento/' + myId() + '.cdz', { state: local.state, at: Date.now() });
        return json({ ok: true, summary: await summary(t3) });
      }
      if (p === '/api/trabajos/abrir') {
        if (!safe(d.fid)) throw new Error('Adjunto no válido.');
        const { meta, bytes } = await decFile(keyOf(t3), await store(t3).get('archivos/' + d.fid + '.cdz'));
        saveBlob(meta.name, bytes, meta.type); return json({ ok: true, name: meta.name });
      }
      if (p === '/api/trabajos/mostrar') return json({ ok: true });
      if (p === '/api/trabajos/documentos/quitar') {
        if (!safe(d.fid)) throw new Error('Documento no válido.');
        const mine = (await getEnc(t3, 'docs/' + myId() + '.cdz')) || { added: [], removed: {} };
        mine.removed = { ...(mine.removed || {}), [d.fid]: Date.now() };
        await putEnc(t3, 'docs/' + myId() + '.cdz', mine);
        return json({ ok: true, docs: await groupDocs(t3) });
      }
      if (p === '/api/trabajos/asignatura') { await saveList((await list()).map(x => x.id === t3.id ? { ...x, subject: String(d.subject || '').slice(0, 64) } : x)); return json({ ok: true }); }
      if (p === '/api/trabajos/salir') { await saveList((await list()).filter(x => x.id !== t3.id)); return json({ ok: true }); }
      return json({}, 404);
    } catch (e) { return json({ error: e.message }, 400); }
  }

  const fetch0 = window.fetch.bind(window);
  window.fetch = function (input, init = {}) {
    try {
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.origin === location.origin && /\/api\/trabajos(\/|$)/.test(url.pathname) && typeof input === 'string') {
        const p = url.pathname.slice(url.pathname.indexOf('/api/trabajos'));
        return handle(p, String(init.method || 'GET').toUpperCase(), init, url);
      }
    } catch (e) {}
    return fetch0(input, init);
  };
  window.cuadernoTrabajosWeb = { scrypt, enc, dec, tokenOf, shortLookup };   // para las pruebas
})();
