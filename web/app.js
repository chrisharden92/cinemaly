/* cinémaly: weekly movie club. Plain JS, no build step. Data and rules live in Supabase (see supabase/schema.sql). */
(() => {
'use strict';
const CFG = window.CINEMALY || {};
const $ = (s) => document.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safe = (u) => /^https:\/\/[^\s]+$/i.test(String(u || '')) ? String(u) : '';
const isLb = (u) => /^https:\/\/(www\.)?letterboxd\.com\/[^\s]+$/i.test(String(u || ''));
const okPoster = (p) => /^\/[A-Za-z0-9_.-]+$/.test(String(p || ''));
const okAvatar = (u) => /^https:\/\/cdn\.discordapp\.com\/[^\s]+$/.test(String(u || ''));

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TAGS = ['Caught things I missed', 'Understand it better', 'Appreciate it more', 'Like it less', 'Changed my mind', 'Still feel the same'];
const S = { phase: 'boot', uid: null, me: null, settings: {}, secrets: null, profiles: {}, weeks: {}, firsts: {}, seconds: {}, progress: {},
  forms: {}, look: {}, editFilm: null, editing: null, spinning: false, pending: false, loading: false, again: false, err: null,
  hasMembers: true, installEvt: null };

/* ---------------- data layer ---------------- */
function supabaseApi() {
  if (!CFG.supabaseUrl || !CFG.supabaseAnonKey || !window.supabase) return null;
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, { auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: true } });
  const ok = ({ data, error }) => { if (error) throw new Error(error.message || 'Something went wrong.'); return data; };
  const one = (r) => { const d = ok(r); if (Array.isArray(d) && !d.length) throw new Error('You can’t change that.'); return d; };
  return {
    async session() { return (await sb.auth.getSession()).data.session; },
    onAuth(cb) { sb.auth.onAuthStateChange((_e, s) => cb(s)); },
    signIn() { return sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: location.origin + '/' } }); },
    signOut() { return sb.auth.signOut(); },
    async me(uid) { return ok(await sb.from('profiles').select('*').eq('id', uid).maybeSingle()); },
    async hasMembers() { return ok(await sb.rpc('club_has_members')); },
    async join(code, tz) { ok(await sb.rpc('join_club', { p_code: code, p_timezone: tz })); },
    async load(admin) {
      const r = await Promise.all([
        sb.from('settings').select('*').eq('id', 1).maybeSingle(), sb.from('profiles').select('*'),
        sb.from('weeks').select('*').order('id'), sb.from('first_takes').select('*'), sb.from('second_takes').select('*'),
        admin ? sb.from('club_secrets').select('*').eq('id', 1).maybeSingle() : Promise.resolve({ data: null })]);
      const [settings, profiles, weeks, firsts, seconds, secrets] = r.map(ok);
      return { settings, profiles, weeks, firsts, seconds, secrets };
    },
    async progress(week) { return ok(await sb.rpc('week_progress', { p_week: week })); },
    async draw(week, redraw) { return ok(await sb.rpc('draw_host', { p_week: week, p_redraw: !!redraw })); },
    async updateWeek(id, patch) { one(await sb.from('weeks').update(patch).eq('id', id).select('id')); },
    async watched(week) { ok(await sb.from('first_takes').insert({ week_id: week })); },
    async saveFirst(week, uid, patch) { one(await sb.from('first_takes').update(patch).eq('week_id', week).eq('user_id', uid).select('week_id')); },
    async saveSecond(week, uid, row, exists) {
      if (exists) one(await sb.from('second_takes').update(row).eq('week_id', week).eq('user_id', uid).select('week_id'));
      else ok(await sb.from('second_takes').insert({ week_id: week, ...row }));
    },
    async updateSettings(patch) { one(await sb.from('settings').update(patch).eq('id', 1).select('id')); },
    async updateSecrets(patch) { one(await sb.from('club_secrets').update(patch).eq('id', 1).select('id')); },
    async newInvite() { return ok(await sb.rpc('admin_new_invite')); },
    async updateProfile(uid, patch) { one(await sb.from('profiles').update(patch).eq('id', uid).select('id')); },
    async setMember(uid, member, role) { ok(await sb.rpc('admin_set_member', { p_user: uid, p_member: member, p_role: role ?? null })); },
    async searchFilms(q) {
      const { data, error } = await sb.functions.invoke('film-search', { body: { q } });
      if (error) throw new Error('Film search isn’t available right now. Fill the form in yourself.');
      if (data && data.error) throw new Error(data.error);
      return (data && data.results) || [];
    },
    subscribe(cb) { sb.channel('cinemaly').on('postgres_changes', { event: '*', schema: 'public' }, cb).subscribe(); },
  };
}
const api = window.CINEMALY_API || supabaseApi();

/* ---------------- time and club rules (the server enforces the same ones) ---------------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const monday = (d = new Date()) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const curWeek = () => ymd(monday());
const ms = (s) => (s ? Date.parse(s) : 0);
const fmtDay = (d) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fmtWhen = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const toLocalInput = (t) => { if (!t) return ''; const d = new Date(t); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const cfg = (k, d) => { const n = Number(S.settings[k]); return Number.isFinite(n) && S.settings[k] !== null && S.settings[k] !== undefined ? n : d; };
const meetMins = () => cfg('meet_mins', 120), firstH = () => cfg('first_hrs', 24), reflH = () => cfg('reflect_hrs', 24);
const revealAt = (w) => Math.min(w.wrapped_at ? ms(w.wrapped_at) : Infinity, ms(w.meeting_at) + meetMins() * 6e4);
const revealed = (w) => !!w && Date.now() >= revealAt(w);
const reflectAt = (w) => revealAt(w) + reflH() * 36e5;
const deadline = (w, at) => (at ? Math.min(ms(at) + firstH() * 36e5, ms(w.meeting_at), w.wrapped_at ? ms(w.wrapped_at) : Infinity) : 0);
const until = (t) => { const d = t - Date.now(); if (d <= 0) return 'now'; const m = Math.ceil(d / 6e4), D = Math.floor(m / 1440), H = Math.floor((m % 1440) / 60), M = m % 60;
  return 'in ' + (D ? `${D} day${D > 1 ? 's' : ''}${H ? ` ${H} h` : ''}` : H ? (M ? `${H} h ${M} min` : `${H} h`) : `${M} min`); };
const left = (t) => until(t).replace(/^in /, '') + ' left';
const hasBody = (r) => !!r && (Number(r.rating) > 0 || String(r.body || '').trim().length > 0);
const hash = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h); };
const members = () => Object.values(S.profiles).filter((p) => p.member);
const isAdmin = () => !!S.me && S.me.member && S.me.role === 'admin';
const nm = (id) => (S.profiles[id] && S.profiles[id].name) || 'Former member';
const genres = () => (Array.isArray(S.settings.genres) && S.settings.genres.length ? S.settings.genres : ['Horror']);
const weekNum = (id) => Object.keys(S.weeks).filter((k) => k <= id).length + (S.weeks[id] ? 0 : 1);
const fmtR = (r) => { r = Number(r) || 0; if (!r) return ''; const w = Math.floor(r / 2); return (w || '') + (r % 2 ? '½' : ''); };
const txtStars = (r) => '★'.repeat(Math.floor((Number(r) || 0) / 2)) + ((Number(r) || 0) % 2 ? '½' : '');
const key = (w, u) => w + '__' + u;

/* ---------------- drawing ---------------- */
let clip = 0;
const P = '12,1.8 15,8.7 22.6,9.3 16.8,14.2 18.6,21.6 12,17.6 5.4,21.6 7.2,14.2 1.4,9.3 9,8.7';
const HEART = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.2 3 4.5 6.6 4.5c2.2 0 3.8 1.3 5.4 3.2 1.6-1.9 3.2-3.2 5.4-3.2 3.6 0 5.7 3.7 4.2 7.2C19.5 16.4 12 21 12 21z" fill="currentColor"/></svg>';
const LOOP = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 12a7 7 0 0 1 12-5l2-2v6h-6l2.3-2.3A5 5 0 0 0 6 12zm16 0a7 7 0 0 1-12 5l-2 2v-6h6l-2.3 2.3A5 5 0 0 0 18 12z" fill="currentColor"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6L20.1 8.4 18.7 7z" fill="currentColor"/></svg>';
const DISCORD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.6 5.3A16.6 16.6 0 0 0 15.5 4l-.5 1a15.4 15.4 0 0 0-6 0l-.5-1a16.6 16.6 0 0 0-4.1 1.3C1.8 9.2 1.1 13 1.4 16.8a16.7 16.7 0 0 0 5 2.6l1.1-1.7c-.6-.2-1.2-.5-1.8-.9l.4-.3a11.9 11.9 0 0 0 11.8 0l.4.3c-.6.4-1.2.7-1.8.9l1.1 1.7a16.6 16.6 0 0 0 5-2.6c.4-4.4-.7-8.2-3-11.5zM8.7 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z"/></svg>';
function avatar(id, size = 40) {
  const p = S.profiles[id];
  if (p && okAvatar(p.avatar_url)) return `<img class="av" src="${esc(p.avatar_url)}?size=${size > 48 ? 128 : 64}" width="${size}" height="${size}" alt="" loading="lazy">`;
  const n = nm(id), ini = (n.split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2) || '?').toUpperCase();
  return `<span class="av" style="width:${size}px;height:${size}px;background:hsl(${hash(id) % 360} 62% 70%)" aria-hidden="true">${esc(ini)}</span>`;
}
function stars(r, h = 16) {
  r = Math.max(0, Math.min(10, Number(r) || 0)); if (!r) return ''; const id = 'c' + (++clip);
  return `<svg viewBox="0 0 120 24" width="${h * 5}" height="${h}" role="img" aria-label="${r / 2} out of 5 stars"><defs><clipPath id="${id}"><rect width="${(r / 10) * 120}" height="24"/></clipPath></defs><g clip-path="url(#${id})">${[0, 1, 2, 3, 4].map((i) => `<polygon points="${P}" transform="translate(${i * 24} 0)" fill="#ff6a4d"/>`).join('')}</g></svg>`;
}
function starInput(r, wid, kind = 'rev') {
  return '<div class="sin" role="group" aria-label="Your rating">' + [1, 2, 3, 4, 5].map((i) => { const f = r >= i * 2 ? 1 : r === i * 2 - 1 ? 0.5 : 0, id = 's' + (++clip);
    return `<button type="button" class="sb" data-act="star" data-kind="${kind}" data-id="${esc(wid)}" data-star="${i}" aria-label="${i} star${i > 1 ? 's' : ''}"><svg viewBox="0 0 24 24" width="34" height="34" aria-hidden="true"><polygon points="${P}" fill="#3a434e"/><defs><clipPath id="${id}"><rect width="${f * 24}" height="24"/></clipPath></defs><polygon points="${P}" fill="#ff6a4d" clip-path="url(#${id})"/></svg></button>`; }).join('') +
    `<span class="rv">${r ? fmtR(r) + ' of 5 · tap again for a half' : 'Tap a star; tap again for a half'}</span></div>`;
}
function artPoster(title, genre, year) {
  const h = hash(genre || 'x') % 360, k = hash((title || '') + (genre || '')), m = k % 4;
  const c1 = `hsl(${h} 50% 32%)`, c2 = `hsl(${(h + 30) % 360} 55% 11%)`, ac = `hsl(${(h + 160) % 360} 78% 64%)`, lt = `hsl(${h} 70% 82%)`, g = 'g' + (++clip), sh = 'h' + clip;
  let art = '';
  if (m === 0) art = `<circle cx="104" cy="128" r="56" fill="${ac}"/><path d="M0 170 Q55 132 105 162 T200 150 V300 H0Z" fill="${c2}"/><path d="M0 196 Q70 168 132 192 T200 186 V300 H0Z" fill="#000" opacity=".45"/>`;
  else if (m === 1) art = [92, 72, 52, 32].map((r, i) => `<circle cx="100" cy="124" r="${r}" fill="none" stroke="${i % 2 ? lt : ac}" stroke-width="11" opacity="${0.95 - i * 0.16}"/>`).join('') + `<circle cx="100" cy="124" r="14" fill="${lt}"/>`;
  else if (m === 2) art = [0, 1, 2, 3, 4, 5].map((i) => `<path d="M${-70 + i * 52} 300 L${36 + i * 52} 24 L${58 + i * 52} 24 L${-48 + i * 52} 300Z" fill="${i % 2 ? ac : lt}" opacity=".75"/>`).join('');
  else art = `<circle cx="152" cy="58" r="20" fill="${lt}"/><rect x="18" y="104" width="52" height="196" fill="#000" opacity=".4"/><rect x="78" y="64" width="62" height="236" fill="#000" opacity=".6"/><rect x="148" y="124" width="40" height="176" fill="#000" opacity=".35"/>` + [...Array(12)].map((_, i) => `<rect x="${88 + (i % 3) * 16}" y="${80 + Math.floor(i / 3) * 28}" width="8" height="12" fill="${ac}"/>`).join('');
  const words = String(title || genre || '').toUpperCase().split(/\s+/).filter(Boolean), L = []; let cur = '';
  for (const w of words) { if (cur && (cur + ' ' + w).length > 11) { L.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) L.push(cur);
  const lines = L.slice(0, 4), fs = lines.length > 2 ? 20 : 25, top = 272 - (lines.length - 1) * (fs + 2);
  const txt = lines.map((l, i) => `<text x="100" y="${top + i * (fs + 2)}" text-anchor="middle" font-family="Fraunces,Georgia,serif" font-weight="800" font-size="${fs}" fill="#fff"${l.length > 11 ? ' textLength="182" lengthAdjust="spacingAndGlyphs"' : ''}>${esc(l)}</text>`).join('');
  return `<svg viewBox="0 0 200 300" preserveAspectRatio="xMidYMid slice" role="img" aria-label="Poster art for ${esc(title || genre || '')}"><defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient><linearGradient id="${sh}" x1="0" y1="0" x2="0" y2="1"><stop offset=".5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient></defs><rect width="200" height="300" fill="url(#${g})"/>${art}<rect width="200" height="300" fill="url(#${sh})"/>${year ? `<text x="14" y="24" font-family="Inter,sans-serif" font-size="12" font-weight="600" fill="#fff" opacity=".8">${esc(year)}</text>` : ''}${txt}</svg>`;
}
const poster = (title, genre, year, path, size = 'w500') => okPoster(path)
  ? `<img src="https://image.tmdb.org/t/p/${size}${esc(path)}" alt="Poster for ${esc(title)}" loading="lazy">` : artPoster(title, genre, year);
const bd = (h) => `background:radial-gradient(120% 90% at 85% 0%,hsl(${h} 50% 26%),transparent 62%),radial-gradient(90% 90% at 0% 100%,hsl(${(h + 40) % 360} 45% 16%),transparent 70%),var(--bg)`;

/* ---------------- views ---------------- */
function route() {
  const h = location.hash.slice(1);
  if (/^week-\d{4}-\d{2}-\d{2}$/.test(h)) return { v: 'week', id: h.slice(5), cur: h.slice(5) === curWeek() };
  if (['diary', 'members', 'club'].includes(h)) return { v: h };
  return { v: 'week', id: curWeek(), cur: true };
}
const STEPS = () => [['Draw', 'A random member becomes host and gets a random genre.'], ['Pick', 'The host chooses a film in that genre and sets the Discord meeting.'],
  ['Watch, then first take', `Once you’ve watched, you have ${firstH()} hours to turn in a sealed first take, before hearing anyone else.`],
  ['Meet on Discord', 'Talk it through together in voice.'], ['First takes go live', 'When the meeting wraps, everyone’s first take publishes.'],
  ['Second take', `${reflH() ? reflH() + ' hours after the meeting' : 'After the meeting'}, add what changed once you heard everyone out.`]];
const steps = (stage) => `<section class="band"><div class="wrap"><h2>How a club week works</h2><div class="steps">${STEPS().map(([t, d], i) => `<div class="${i < stage ? 'done' : i === stage ? 'now' : ''}"><b>${t}</b><p>${d}</p></div>`).join('')}</div></div></section>`;

function landing() {
  return `<section class="hero" style="${bd(8)}"><div class="wrap in2"><div>
    <h1>A movie club that keeps you guessing</h1>
    <p class="lede">Every week a random member hosts and gets a random genre. Everyone writes a sealed first take, talks it through on Discord, then comes back with a second take on what changed.</p>
    <div class="row"><button type="button" class="btn dc big" data-act="signIn" style="max-width:360px">${DISCORD} Sign in with Discord</button></div>
    ${localStorage.getItem('cinemaly-invite') ? '<p class="mute small" style="margin-top:12px">You have an invite. Sign in to join the club.</p>' : ''}
  </div><div class="wall" aria-hidden="true"><div class="poster p1">${artPoster('Night Shift', 'Neo-noir', '1987')}</div><div class="poster p2">${artPoster('The Long Orbit', 'Space opera', '1979')}</div><div class="poster p3">${artPoster('Ghost Weather', 'Horror', '2018')}</div></div></div></section>` + steps(-1);
}
function joinView() {
  const code = S.forms.joinCode ?? localStorage.getItem('cinemaly-invite') ?? '';
  return `<section class="hero" style="${bd(14)}"><div class="wrap in2"><div>
    <h1>${S.hasMembers ? 'Join the club' : 'Start your club'}</h1>
    <p class="lede">${S.hasMembers ? `Welcome, ${esc(S.me ? S.me.name : '')}. Paste the invite link or code someone in the club shared with you.` : 'Nobody has joined yet. Start the club and you’ll be its first admin, then invite everyone from Club setup.'}</p>
    <form data-key="join" style="max-width:480px">${S.hasMembers ? `<label for="jCode">Invite code</label><input type="text" id="jCode" data-f="code" autocomplete="off" value="${esc(code)}" placeholder="Paste the invite link or code">` : ''}
    <div class="row"><button type="button" class="btn pri big" data-act="join">${S.hasMembers ? 'Join cinémaly' : 'Start the club'}</button></div></form>
    <div class="row"><button type="button" class="btn ghost" data-act="signOut">Sign out</button></div>
  </div><div class="poster" style="max-width:240px" aria-hidden="true">${artPoster('Members only', 'Film noir')}</div></div></section>`;
}
function installCard() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !navigator.standalone;
  if (localStorage.getItem('cinemaly-hide-install') || !(ios || S.installEvt) || matchMedia('(display-mode: standalone)').matches) return '';
  return `<div class="wrap"><div class="card" style="margin-top:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><img src="/icons/icon-192.png" width="44" height="44" alt="" style="border-radius:10px"><p style="margin:0;flex:1 1 220px">${ios ? 'Add cinémaly to your home screen: tap <b>Share</b>, then <b>Add to Home Screen</b>. It opens like an app.' : 'Install cinémaly as an app on this device.'}</p>${S.installEvt ? '<button type="button" class="btn pri sm" data-act="install">Install</button>' : ''}<button type="button" class="btn ghost sm" data-act="hideInstall">Not now</button></div></div>`;
}
function drawHero(id, n, span) {
  const mem = members(), can = !!S.me && S.me.member && mem.length > 0;
  return `<section class="hero" style="${bd(8)}"><div class="wrap in2"><div>
  <p class="kick">Week ${n} · ${esc(span)}</p><h1>Who’s hosting this week?</h1>
  <p class="lede">One member is drawn at random and handed a random genre. They pick the film; everyone watches, writes a sealed first take, and meets on Discord.</p>
  <p class="mute">${mem.length} member${mem.length === 1 ? '' : 's'} in the draw. Whoever has hosted least goes first, and last week’s host sits out.</p>
  </div><div class="machine"><div class="slots"><div class="slot"><span>Host</span><b id="slotHost">?</b></div><div class="slot"><span>Genre</span><b id="slotGenre">?</b></div></div>
  <button type="button" class="btn pri big" data-act="spin" data-id="${id}"${can ? '' : ' disabled'}>Draw host and genre</button></div></div></section>`;
}
function lookHtml(id) {
  const L = S.look[id];
  if (!L) return '<div class="look" id="look"><p class="mute small" style="margin:0">Start typing a title and matching films appear here, with posters. Pick one to fill in the rest.</p></div>';
  if (L.status === 'picked') return `<div class="look" id="look"><p class="small" style="margin:0">Filled in from <b>${esc(L.picked)}</b>. Check the details below.</p></div>`;
  const head = L.status === 'busy' ? `<p class="mute small" style="margin:0">Searching for “${esc(L.q)}”…</p>` : L.status === 'err' ? `<p class="small" style="margin:0">${esc(L.msg)}</p>`
    : L.items.length ? '<p class="mute small" style="margin:0 0 8px">Pick the right film:</p>' : `<p class="small" style="margin:0">No film matched “${esc(L.q)}”. Check the spelling, add the year, or fill the form in yourself.</p>`;
  return `<div class="look" id="look">${head}${L.status === 'ok' && L.items.length ? `<div class="matches">${L.items.map((m, i) => `<button type="button" class="match" data-act="usePick" data-id="${id}" data-i="${i}"><div class="poster">${poster(m.title, '', m.year, m.poster_path, 'w92')}</div><div><b>${esc(m.title)}</b><span>${[m.year, m.director, m.runtime ? m.runtime + ' min' : ''].filter(Boolean).map(esc).join(' · ')}</span>${(m.genres || []).length ? `<span>${(m.genres || []).map(esc).join(', ')}</span>` : ''}</div></button>`).join('')}</div>` : ''}</div>`;
}
const paintLook = (id) => { const el = document.getElementById('look'); if (el) el.outerHTML = lookHtml(id); };
let lookTimer = null, lookSeq = 0;
async function lookup(id, q) {
  q = String(q || '').trim(); if (q.length < 2) return;
  const prev = S.look[id]; if (prev && prev.q === q && prev.status !== 'err') return;
  const seq = ++lookSeq; S.look[id] = { q, status: 'busy', items: [] }; paintLook(id);
  try { const items = await api.searchFilms(q); if (seq !== lookSeq) return; S.look[id] = { q, status: 'ok', items: (items || []).slice(0, 5) }; }
  catch (e) { if (seq !== lookSeq) return; S.look[id] = { q, status: 'err', items: [], msg: e.message }; }
  paintLook(id);
}
function filmForm(id, w) {
  const k = 'film-' + id, v = { title: w.title || '', year: w.year || '', director: w.director || '', runtime: w.runtime || '', synopsis: w.synopsis || '', link: w.letterboxd_url || '', note: w.note || '', meet: toLocalInput(ms(w.meeting_at)), event: w.discord_event || '', ...S.forms[k] };
  return `<form data-key="${k}" style="max-width:640px">
  <label for="fTitle">Film title</label><input type="search" id="fTitle" data-f="title" maxlength="200" value="${esc(v.title)}" autocomplete="off" enterkeyhint="search" placeholder="Start typing a title">
  ${lookHtml(id)}
  <div class="grid2"><div><label for="fYear">Year</label><input type="number" id="fYear" data-f="year" min="1870" max="2100" inputmode="numeric" value="${esc(v.year)}"></div>
  <div><label for="fDir">Director</label><input type="text" id="fDir" data-f="director" maxlength="120" value="${esc(v.director)}"></div>
  <div><label for="fRun">Runtime (min)</label><input type="number" id="fRun" data-f="runtime" min="1" max="1000" inputmode="numeric" value="${esc(v.runtime)}"></div></div>
  <label for="fSyn">Synopsis (spoiler-free)</label><textarea id="fSyn" data-f="synopsis" rows="3" maxlength="600">${esc(v.synopsis)}</textarea>
  <label for="fNote">Why this one?</label><textarea id="fNote" data-f="note" rows="3" maxlength="600">${esc(v.note)}</textarea>
  <div class="grid2"><div><label for="fMeet">Discord meeting</label><input type="datetime-local" id="fMeet" data-f="meet" value="${esc(v.meet)}"></div>
  <div><label for="fEvent">Discord event link (optional)</label><input type="url" id="fEvent" data-f="event" maxlength="300" placeholder="https://discord.com/events/…" value="${esc(v.event)}"></div></div>
  <label for="fLink">Letterboxd page</label><input type="url" id="fLink" data-f="link" maxlength="300" placeholder="https://letterboxd.com/film/…" value="${esc(v.link)}">
  <div class="row"><button type="button" class="btn pri" data-act="film" data-id="${id}">${w.title ? 'Save changes' : 'Lock in the pick'}</button>${w.title ? `<button type="button" class="btn ghost" data-act="cancelFilm" data-id="${id}">Cancel</button>` : ''}</div></form>`;
}
function pickHero(id, w, n, span) {
  const mine = w.host_id === S.uid, can = mine || isAdmin(), g = String(w.genre || ''), fm = S.forms['film-' + id] || {};
  return `<section class="hero" style="${bd(hash(g) % 360)}"><div class="wrap in">
  <div class="poster">${poster(fm.title || w.title || g, g, fm.year || w.year, fm.poster_path ?? w.poster_path)}</div><div>
  <p class="kick">Week ${n} · ${esc(span)}</p><p class="genre">This week’s genre: <b>${esc(g)}</b></p>
  <h1>${w.title ? 'Edit the pick' : mine ? 'You’re hosting. Choose the film.' : esc(nm(w.host_id)) + ' is choosing the film'}</h1>
  <div class="hostline">${avatar(w.host_id, 32)}<span>Host: <b>${esc(nm(w.host_id))}</b></span></div>
  ${can ? filmForm(id, w) : '<p class="mute" style="margin-top:16px">The pick appears here as soon as it’s locked in.</p>'}
  ${can && !w.title ? `<div class="row"><button type="button" class="btn ghost" data-act="redraw" data-id="${id}">Redraw host and genre</button></div>` : ''}
  </div></div></section>`;
}
function discordLinks(w) {
  const inv = safe(S.settings.discord_invite), vc = safe(S.settings.voice_link), ev = safe(w && w.discord_event);
  const a = (u, t, c) => `<a class="btn ${c}" href="${esc(u)}" target="_blank" rel="noopener">${c === 'dc' ? DISCORD : ''}${t}</a>`;
  const out = (vc ? a(vc, 'Join the voice chat', 'dc') : '') + (ev ? a(ev, 'Discord event', vc ? 'ghost' : 'dc') : '') + (inv ? a(inv, vc || ev ? 'Club Discord' : 'Open the club Discord', vc || ev ? 'ghost' : 'dc') : '');
  return out || (isAdmin() ? '<a class="btn ghost" href="#club">Connect your Discord</a>' : '');
}
function filmHero(id, w, n, span) {
  const rv = revealed(w), ctl = w.host_id === S.uid || isAdmin(), g = String(w.genre || '');
  const st = rv ? `<span class="pill ok">${Date.now() >= reflectAt(w) ? 'Second takes are open' : 'First takes are live'}</span>` : Date.now() >= ms(w.meeting_at) ? '<span class="pill live">Meeting on now</span>' : `<span class="pill">Meeting ${esc(until(ms(w.meeting_at)))}</span>`;
  return `<section class="hero" style="${bd(hash(g) % 360)}"><div class="wrap in">
  <div class="poster">${poster(w.title, g, w.year, w.poster_path)}</div><div>
  <p class="kick">Week ${n} · ${esc(span)} · ${esc(g)}</p>
  <h1 class="title">${esc(w.title)}${w.year ? ` <span class="yr">${esc(w.year)}</span>` : ''}</h1>
  ${w.director || w.runtime ? `<p class="meta">${w.director ? 'Directed by <b>' + esc(w.director) + '</b>' : ''}${w.director && w.runtime ? ' · ' : ''}${w.runtime ? esc(w.runtime) + ' min' : ''}</p>` : ''}
  ${w.synopsis ? `<p class="syn">${esc(w.synopsis)}</p>` : ''}
  <div class="hostline">${avatar(w.host_id, 32)}<span>Picked by <b>${esc(nm(w.host_id))}</b></span></div>
  ${w.note ? `<blockquote>${esc(w.note)}</blockquote>` : ''}
  <div class="meet">${st}<span>${esc(fmtWhen(ms(w.meeting_at)))} on Discord</span></div>
  <div class="row">${discordLinks(w)}${isLb(w.letterboxd_url) ? `<a class="btn ghost" href="${esc(w.letterboxd_url)}" target="_blank" rel="noopener">On Letterboxd</a>` : ''}<button type="button" class="btn ghost" data-act="${rv ? 'copyRecap' : 'copyPost'}" data-id="${id}">${rv ? 'Copy recap' : 'Copy announcement'}</button></div>
  ${ctl ? `<div class="row">${!rv ? `<button type="button" class="btn ghost" data-act="wrap" data-id="${id}">Wrap meeting and publish first takes</button>` : ''}<button type="button" class="btn ghost" data-act="editFilm" data-id="${id}">Edit pick</button></div>` : ''}
  </div></div></section>`;
}
const mineFirst = (id) => S.firsts[key(id, S.uid)];
const fvK = (kind, id) => {
  const base = kind === 'refl' ? (S.seconds[key(id, S.uid)] || { rating: Number((mineFirst(id) || {}).rating) || 0, tags: [], thanks: [] }) : (mineFirst(id) || {});
  return { ...base, ...S.forms[kind + '-' + id] };
};
function revForm(id) {
  const v = fvK('rev', id), m = mineFirst(id);
  return `<form class="card" data-key="rev-${id}">${starInput(Number(v.rating) || 0, id)}
  <div class="row" style="margin-top:8px"><button type="button" class="tog" data-act="tog" data-kind="rev" data-f="liked" data-id="${id}" aria-pressed="${!!v.liked}">${HEART} Liked it</button><button type="button" class="tog" data-act="tog" data-kind="rev" data-f="rewatch" data-id="${id}" aria-pressed="${!!v.rewatch}">${LOOP} Rewatch</button></div>
  <label for="rText">Your first take</label><textarea id="rText" data-f="body" rows="7" maxlength="6000" placeholder="Straight after watching, on your own: what landed, what confused you, how it made you feel.">${esc(v.body || '')}</textarea>
  <label class="chk"><input type="checkbox" id="rSpoil" data-f="spoiler"${v.spoiler ? ' checked' : ''}> Contains spoilers</label>
  <div class="row"><button type="button" class="btn pri" data-act="seal" data-id="${id}">Turn in sealed</button><button type="button" class="btn ghost" data-act="draft" data-id="${id}">Save draft</button></div>
  <p class="mute small" style="margin:12px 0 0">${m && hasBody(m) && !m.sealed ? 'Draft saved. Only you can see it. ' : ''}If time runs out, your last saved draft counts as your first take.</p></form>`;
}
function myFirst(id, w) {
  const m = mineFirst(id), now = Date.now();
  if (m && m.sealed) { const dl = deadline(w, m.watched_at);
    return `<div class="card sealed"><span class="seal">Sealed</span><div class="rh">${stars(m.rating, 18)}${m.liked ? '<span style="color:var(--acc)">' + HEART + '</span>' : ''}</div>${m.body ? `<p class="rt">${esc(String(m.body).slice(0, 220))}${String(m.body).length > 220 ? '…' : ''}</p>` : ''}<p class="mute small" style="margin:12px 0 0">Turned in. It goes live when the meeting wraps.</p>${now < dl ? `<div class="row"><button type="button" class="btn ghost" data-act="unseal" data-id="${id}">Unseal to edit (${esc(left(dl))})</button></div>` : ''}</div>`; }
  if (!m) {
    if (now >= ms(w.meeting_at)) return '<p class="card">First takes closed when the meeting started. You can still add a second take after the discussion.</p>';
    return `<div class="card"><h3 class="sub">Watched it yet?</h3><p class="mute">Press this right after your first viewing. You get ${firstH()} hours to turn in your first take, written on your own before you hear anyone else. The window also closes when the meeting starts (${esc(fmtWhen(ms(w.meeting_at)))}).</p><button type="button" class="btn pri big" data-act="watched" data-id="${id}">I just watched it</button></div>`;
  }
  const dl = deadline(w, m.watched_at);
  if (now >= dl) return hasBody(m) ? '<p class="card">Time’s up. Your saved draft counts as your first take and goes live after the meeting.</p>' : '<p class="card">Your first-take window closed without a review. You can still add a second take after the discussion.</p>';
  return `<p class="timer">${esc(left(dl))} to turn in your first take</p>` + revForm(id);
}
const chip = (id, f, v, label, on) => `<button type="button" class="tog" data-act="pick" data-kind="refl" data-f="${f}" data-v="${esc(v)}" data-id="${id}" aria-pressed="${on}">${esc(label)}</button>`;
function reflectForm(id) {
  const v = fvK('refl', id), first = mineFirst(id), rf = S.seconds[key(id, S.uid)];
  const tags = Array.isArray(v.tags) ? v.tags : [], th = Array.isArray(v.thanks) ? v.thanks : [];
  const others = members().filter((p) => p.id !== S.uid).sort((a, b) => a.name.localeCompare(b.name));
  return `<form class="card" data-key="refl-${id}">${first && hasBody(first) && Number(first.rating) ? `<p class="mute small">Your first take: ${stars(first.rating, 14)} Rate it again now:</p>` : '<p class="mute small">Rate it now:</p>'}${starInput(Number(v.rating) || 0, id, 'refl')}
  <p class="lbl">What changed after the discussion?</p><div class="chips" role="group" aria-label="What changed">${TAGS.map((t) => chip(id, 'tags', t, t, tags.includes(t))).join('')}</div>
  <label for="xText">What did you see differently?</label><textarea id="xText" data-f="body" rows="6" maxlength="6000" placeholder="e.g. On my own I missed that the grandmother was in a cult. Once Andrew pointed it out, all the little clues came back to me.">${esc(v.body || '')}</textarea>
  ${others.length ? `<p class="lbl">Who opened your eyes?</p><div class="chips" role="group" aria-label="Who opened your eyes">${others.map((p) => chip(id, 'thanks', p.id, p.name, th.includes(p.id))).join('')}</div>` : ''}
  <label class="chk"><input type="checkbox" id="xSpoil" data-f="spoiler"${v.spoiler ? ' checked' : ''}> Contains spoilers</label>
  <div class="row"><button type="button" class="btn pri" data-act="reflect" data-id="${id}">${rf ? 'Save changes' : 'Post second take'}</button>${rf ? `<button type="button" class="btn ghost" data-act="cancelRefl" data-id="${id}">Cancel</button>` : ''}</div></form>`;
}
const spoil = (t, sp) => { t = String(t || ''); return t ? (sp ? `<details><summary>May contain spoilers. Show it</summary><p class="rt">${esc(t)}</p></details>` : `<p class="rt">${esc(t)}</p>`) : ''; };
function afterBlock(rf, first) {
  const a = first && hasBody(first) ? Number(first.rating) || 0 : 0, b = Number(rf.rating) || 0, d = a && b ? b - a : null;
  const badge = d === null ? '' : d === 0 ? '<span class="delta">Same rating</span>' : `<span class="delta ${d > 0 ? 'up' : 'down'}">${d > 0 ? '+' : '−'}${fmtR(Math.abs(d))} ★</span>`;
  const tags = (Array.isArray(rf.tags) ? rf.tags : []).filter((t) => typeof t === 'string').slice(0, 8);
  const th = (Array.isArray(rf.thanks) ? rf.thanks : []).filter((u) => typeof u === 'string').slice(0, 10);
  return `<div class="after"><h4>After the discussion ${stars(b, 14)}${badge}</h4>${tags.length ? `<div class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}${spoil(rf.body, rf.spoiler)}${th.length ? `<p class="small mute" style="margin:8px 0 0">Thanks to ${th.map((u) => `<b style="color:var(--ink)">${esc(nm(u))}</b>`).join(', ')}</p>` : ''}</div>`;
}
const firstHead = (r) => `<div class="rh"><span>First take by <b>${esc(nm(r.user_id))}</b></span>${stars(r.rating)}${r.liked ? '<span style="color:var(--acc)" title="Liked">' + HEART + '</span>' : ''}${r.rewatch ? '<span title="Would rewatch">' + LOOP + '</span>' : ''}</div>${spoil(r.body, r.spoiler)}`;
function personCard(u, id) {
  const r = S.firsts[key(id, u)], rf = S.seconds[key(id, u)], has = r && hasBody(r);
  return `<article class="rev">${avatar(u, 44)}<div>${has ? firstHead(r) : `<div class="rh"><span><b>${esc(nm(u))}</b> didn’t turn in a first take</span></div>`}${rf ? afterBlock(rf, r) : ''}</div></article>`;
}
function myAfter(id, w) {
  const m = mineFirst(id), rf = S.seconds[key(id, S.uid)], ra = reflectAt(w);
  let h = '<h3 class="sub">Your first take</h3>' + (m && hasBody(m) ? `<div class="card">${firstHead(m)}</div>` : '<p class="mute">You didn’t turn in a first take this week.</p>') + '<h3 class="sub">Your second take</h3>';
  if (Date.now() < ra) return h + `<div class="card"><p style="margin:0">Opens ${esc(fmtWhen(ra))} (${esc(until(ra))}). Let the discussion sink in, then come back and say what changed.</p></div>`;
  if (rf && S.editing !== id) return h + `<div class="card">${afterBlock(rf, m)}<div class="row"><button type="button" class="btn ghost" data-act="editRefl" data-id="${id}">Edit second take</button></div></div>`;
  return h + reflectForm(id);
}
function turnedList(id, w) {
  const mem = members(), pr = S.progress[id] || {};
  if (!mem.length) return '<p class="mute">No members yet.</p>';
  const st = (u) => { const t = pr[u]; if (!t) return ['Hasn’t watched yet', '']; if (t.sealed) return [CHECK + ' Turned in', 'ok'];
    const dl = deadline(w, t.watched_at); return Date.now() < dl ? ['Writing, ' + esc(left(dl)), 'wip'] : [t.has_draft ? 'Time’s up, draft counts' : 'Time’s up', '']; };
  const done = mem.filter((p) => st(p.id)[1] === 'ok').length;
  return `<p><b>${done} of ${mem.length}</b> turned in</p><div class="meter"><i style="width:${(done / mem.length) * 100}%"></i></div><ul class="tl">${mem.sort((a, b) => a.name.localeCompare(b.name)).map((p) => { const [s, c] = st(p.id);
    return `<li>${avatar(p.id, 32)}<span class="n">${esc(p.name)}${p.id === S.uid ? ' (you)' : ''}</span><span class="st ${c}">${s}</span></li>`; }).join('')}</ul>`;
}
function statsBlock(list, refl) {
  const rated = list.filter((r) => Number(r.rating) > 0), avg = rated.length ? rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length / 2 : 0;
  const bins = Array(10).fill(0); rated.forEach((r) => bins[Math.min(10, Math.max(1, Math.round(r.rating))) - 1]++); const mx = Math.max(1, ...bins);
  const likes = list.filter((r) => r.liked).length;
  const pairs = refl.map((x) => [Number((S.firsts[key(x.week_id, x.user_id)] || {}).rating) || 0, Number(x.rating) || 0]).filter(([a, b]) => a && b);
  const moved = pairs.filter(([a, b]) => a !== b).length, shift = pairs.length ? pairs.reduce((s, [a, b]) => s + b - a, 0) / pairs.length / 2 : 0;
  const n = (v, t) => `<span class="fig">${v}</span> <span class="mute">${t}</span>`;
  return `<div class="stats"><div><div class="big">${rated.length ? avg.toFixed(1) : '–'}</div><span class="mute">First-take average of 5</span></div>
  <div>${n(list.length, 'first take' + (list.length === 1 ? '' : 's'))}<br>${n(refl.length, 'second take' + (refl.length === 1 ? '' : 's'))}<br>${n(moved, 'changed their rating')}${pairs.length && shift ? `<br><span class="mute small">Average shift after discussion: ${shift > 0 ? '+' : '−'}${Math.abs(shift).toFixed(1)} ★</span>` : ''}<br>${n(likes, 'like' + (likes === 1 ? '' : 's'))}</div>
  <div class="hist-wrap"><div class="hist" role="img" aria-label="Spread of first-take ratings">${bins.map((c, i) => `<div class="${c === mx && c ? 'on' : ''}" style="height:${(c / mx) * 100}%" title="${(i + 1) / 2} stars: ${c}"></div>`).join('')}</div><div class="hl"><span>½</span><span>★★★★★</span></div></div></div>`;
}
function weekView(id, cur) {
  const w = S.weeks[id], n = weekNum(id), d = parseYmd(id), e = new Date(d); e.setDate(d.getDate() + 6);
  const span = `${fmtDay(d)} – ${fmtDay(e)}`;
  if (!w) return (cur ? drawHero(id, n, span) : `<section class="band"><div class="wrap"><h1>Week of ${esc(span)}</h1><p class="mute" style="margin-top:12px">No film was logged this week.</p><a class="btn" href="#diary">Back to the diary</a></div></section>`) + installCard() + steps(0);
  if (!w.title || S.editFilm === id) return pickHero(id, w, n, span) + installCard() + (w.title ? '' : steps(1));
  if (!revealed(w)) {
    return filmHero(id, w, n, span) + installCard() + `<section class="band alt"><div class="wrap two"><div><h2>Your first take</h2><p class="mute">Your honest reaction from watching it on your own, before the discussion. It stays sealed until the meeting wraps (${esc(fmtWhen(revealAt(w)))}) or the host publishes early. Nobody else can read it before then, the host included.</p>${myFirst(id, w)}</div><div><h2>Turned in</h2>${turnedList(id, w)}</div></div></section>` + steps(Date.now() >= ms(w.meeting_at) ? 3 : 2);
  }
  const list = Object.values(S.firsts).filter((r) => r.week_id === id && hasBody(r)), refl = Object.values(S.seconds).filter((r) => r.week_id === id);
  const uids = [...new Set([...list.map((r) => r.user_id), ...refl.map((r) => r.user_id)])].filter((u) => u !== S.uid);
  return filmHero(id, w, n, span) + `<section class="band"><div class="wrap">${statsBlock(list, refl)}</div></section><section class="band alt"><div class="wrap two"><div><h2>The club’s takes</h2>${uids.length ? uids.map((u) => personCard(u, id)).join('') : '<p class="mute">No one else turned in a take this week.</p>'}</div><div>${myAfter(id, w)}</div></div></section>` + steps(Date.now() >= reflectAt(w) ? 5 : 4);
}
function diaryView() {
  const ws = Object.entries(S.weeks).filter(([, w]) => w.title).sort((a, b) => b[0].localeCompare(a[0]));
  const all = Object.values(S.firsts).filter(hasBody), rated = all.filter((r) => Number(r.rating) > 0), secs = Object.values(S.seconds);
  const avg = rated.length ? (rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length / 2).toFixed(1) : '–';
  const changed = secs.filter((x) => { const a = Number((S.firsts[key(x.week_id, x.user_id)] || {}).rating) || 0; return a && Number(x.rating) && a !== Number(x.rating); }).length;
  const gc = {}; ws.forEach(([, w]) => (gc[w.genre] = (gc[w.genre] || 0) + 1)); const gl = Object.entries(gc).sort((a, b) => b[1] - a[1]).slice(0, 8), gm = Math.max(1, ...gl.map((g) => g[1]));
  const avgOf = (id) => { const r = rated.filter((x) => x.week_id === id); return r.length ? Math.round(r.reduce((s, x) => s + Number(x.rating), 0) / r.length) : 0; };
  return `<section class="band"><div class="wrap"><h1>The club diary</h1>
  <div class="figs"><div><b>${ws.length}</b><span>films watched</span></div><div><b>${all.length}</b><span>first takes</span></div><div><b>${secs.length}</b><span>second takes</span></div><div><b>${changed}</b><span>ratings changed by discussion</span></div><div><b>${avg}</b><span>first-take average of 5</span></div></div>
  ${ws.length ? `<div class="dgrid">${ws.map(([id, w]) => { const a = avgOf(id); return `<a class="dcard" href="#week-${esc(id)}"><div class="poster">${poster(w.title, w.genre, w.year, w.poster_path, 'w342')}</div><b>${esc(w.title)}</b><span>${esc(w.genre)} · ${esc(nm(w.host_id))}</span><span>${revealed(w) ? (a ? stars(a, 14) : 'No ratings') : 'Takes sealed'}</span></a>`; }).join('')}</div>` : '<p class="mute">Watched films land here, poster first, with the club’s average once first takes go live.</p><a class="btn pri" href="#this-week">Go to this week</a>'}
  </div></section>${gl.length ? `<section class="band alt"><div class="wrap"><h2>Genres so far</h2>${gl.map(([g, c]) => `<div class="gbar"><span>${esc(g)}</span><i style="width:${(c / gm) * 100}%"></i><b>${c}</b></div>`).join('')}</div></section>` : ''}`;
}
function membersView() {
  const mem = members().sort((a, b) => a.name.localeCompare(b.name)), me = S.me || {};
  const hosted = (u) => Object.values(S.weeks).filter((w) => w.host_id === u).length;
  const firsts = (u) => Object.values(S.firsts).filter((r) => r.user_id === u && hasBody(r));
  const fav = S.forms.profile?.fav ?? me.fav_film ?? '';
  return `<section class="band"><div class="wrap"><h1>Members</h1><p class="lede mute">${mem.length} in the club. Everyone here is in the weekly host draw.</p>
  <form class="card" data-key="profile" style="margin-top:24px;max-width:560px"><div class="hostline" style="margin:0">${avatar(S.uid, 44)}<div><b>${esc(me.name)}</b>${me.discord_username ? `<br><span class="mute small">@${esc(me.discord_username)} on Discord</span>` : ''}</div></div>
  <label for="pFav">Your all-time favourite film</label><input type="text" id="pFav" data-f="fav" maxlength="80" value="${esc(fav)}">
  <div class="row"><button type="button" class="btn pri" data-act="saveProfile">Save</button><button type="button" class="btn ghost" data-act="signOut">Sign out</button></div></form>
  <div class="mgrid" style="margin-top:32px">${mem.map((p) => { const r = firsts(p.id).filter((x) => Number(x.rating) > 0), a = r.length ? (r.reduce((s, x) => s + Number(x.rating), 0) / r.length / 2).toFixed(1) : '–';
    return `<div class="card mc">${avatar(p.id, 56)}<div><h3>${esc(p.name)} ${p.role === 'admin' ? '<span class="badge">Admin</span>' : ''}</h3>${p.discord_username ? `<p class="mute small" style="margin:2px 0 0">@${esc(p.discord_username)}</p>` : ''}${p.fav_film ? `<p class="small" style="margin:6px 0 0">Favourite: <b>${esc(p.fav_film)}</b></p>` : ''}
    <div class="nums"><span><b>${hosted(p.id)}</b>hosted</span><span><b>${firsts(p.id).length}</b>first takes</span><span><b>${Object.values(S.seconds).filter((x) => x.user_id === p.id).length}</b>second takes</span><span><b>${a}</b>avg given</span></div>
    ${isAdmin() && p.id !== S.uid ? `<div class="row"><button type="button" class="btn ghost sm" data-act="role" data-id="${esc(p.id)}">${p.role === 'admin' ? 'Remove admin' : 'Make admin'}</button><button type="button" class="btn ghost sm" data-act="rm" data-id="${esc(p.id)}">Remove</button></div>` : ''}</div></div>`; }).join('')}</div>
  </div></section>`;
}
function clubView() {
  const s = { ...S.settings, ...S.forms.club }, gs = S.forms.club?.genresTxt ?? genres().join('\n');
  if (!isAdmin()) return `<section class="band"><div class="wrap"><h1>Club setup</h1><p class="lede mute">Only club admins can change these.</p>
    <div class="figs"><div><b>${esc(DAYS[S.settings.meet_day] || 'Friday')}</b><span>usual meeting day</span></div><div><b>${esc(S.settings.meet_time || '')}</b><span>meeting time (${esc(S.settings.timezone || '')})</span></div><div><b>${firstH()} h</b><span>to write a first take after watching</span></div><div><b>${reflH()} h</b><span>after the meeting, second takes open</span></div></div>
    <div class="row">${discordLinks(null)}</div><h2 style="margin-top:32px">Genre pool</h2><p>${genres().map(esc).join(' · ')}</p></div></section>`;
  const tzs = (Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [s.timezone || 'UTC']);
  const inv = S.secrets ? `${location.origin}/?invite=${encodeURIComponent(S.secrets.invite_code)}` : '';
  const hook = S.forms.secrets?.hook ?? (S.secrets ? S.secrets.discord_webhook : '');
  return `<section class="band"><div class="wrap two"><div><h1>Club setup</h1><p class="lede mute">Your Discord links, the usual meeting, and the time windows. Hosts can still move any week’s meeting.</p>
  <form data-key="club">
  <label for="cName">Club name</label><input type="text" id="cName" data-f="club_name" maxlength="60" value="${esc(s.club_name)}">
  <label for="cInv">Discord server invite link</label><input type="url" id="cInv" data-f="discord_invite" maxlength="300" value="${esc(s.discord_invite)}" placeholder="https://discord.gg/…">
  <label for="cVc">Voice channel link</label><input type="url" id="cVc" data-f="voice_link" maxlength="300" value="${esc(s.voice_link)}" placeholder="https://discord.com/channels/…">
  <p class="mute small" style="margin-top:6px">In Discord, right-click (or long-press) the voice channel and choose Copy Link.</p>
  <div class="grid2"><div><label for="cDay">Meeting day</label><select id="cDay" data-f="meet_day">${DAYS.map((d, i) => `<option value="${i}"${Number(s.meet_day) === i ? ' selected' : ''}>${d}</option>`).join('')}</select></div>
  <div><label for="cTime">Time</label><input type="time" id="cTime" data-f="meet_time" value="${esc(s.meet_time)}"></div>
  <div><label for="cTz">Time zone</label><select id="cTz" data-f="timezone">${tzs.map((z) => `<option${z === s.timezone ? ' selected' : ''}>${esc(z)}</option>`).join('')}</select></div></div>
  <div class="grid2"><div><label for="cMins">Meeting length (min)</label><input type="number" id="cMins" data-f="meet_mins" min="15" max="600" value="${esc(s.meet_mins)}"></div>
  <div><label for="cFirst">Hours for a first take</label><input type="number" id="cFirst" data-f="first_hrs" min="1" max="168" value="${esc(s.first_hrs)}"></div>
  <div><label for="cRefl">Hours until second takes</label><input type="number" id="cRefl" data-f="reflect_hrs" min="0" max="168" value="${esc(s.reflect_hrs)}"></div></div>
  <label for="cGen">Genre pool, one per line</label><textarea id="cGen" data-f="genresTxt" rows="8">${esc(gs)}</textarea>
  <div class="row"><button type="button" class="btn pri" data-act="settings">Save club setup</button></div></form></div>
  <div><h2>Invite link</h2><p class="mute">Share this in your Discord. Anyone with it can join after signing in with Discord.</p>
  <div class="codebox"><code>${esc(inv)}</code><button type="button" class="btn sm" data-act="copyInvite">Copy</button><button type="button" class="btn ghost sm" data-act="newInvite">New link</button></div>
  <p class="mute small">A new link stops the old one working.</p>
  <h2 style="margin-top:32px">Discord posts</h2><p class="mute">Paste a webhook for your club channel (Channel settings &gt; Integrations &gt; Webhooks &gt; New webhook &gt; Copy URL). cinémaly then posts each draw and pick, a reminder an hour before the meeting, when first takes go live, and when second takes open.</p>
  <form data-key="secrets"><label for="cHook">Webhook URL</label><input type="url" id="cHook" data-f="hook" value="${esc(hook)}" placeholder="https://discord.com/api/webhooks/…" autocomplete="off">
  <div class="row"><button type="button" class="btn pri" data-act="saveHook">Save webhook</button></div></form></div></div></section>`;
}
function statusView(title, body) { return `<section class="hero" style="${bd(14)}"><div class="wrap in2"><div><h1>${title}</h1><p class="lede">${body}</p></div><div class="poster" style="max-width:220px" aria-hidden="true">${artPoster('cinémaly', 'Film noir')}</div></div></section>`; }

function render() {
  if (S.spinning) { S.pending = true; return; }
  clip = 0; const r = route(), inApp = S.phase === 'app';
  document.body.classList.toggle('app', inApp);
  $('#nav').hidden = !inApp;
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', a.dataset.r === r.v && (r.v !== 'week' || r.cur)));
  $('#clubName').textContent = S.settings.club_name || 'cinémaly';
  document.title = S.settings.club_name || 'cinémaly';
  $('#me').innerHTML = S.uid && S.me ? `${S.installEvt && !matchMedia('(display-mode: standalone)').matches ? '<button type="button" class="btn ghost sm" data-act="install">Install app</button>' : ''}<a href="#members" aria-label="Your profile">${avatar(S.uid, 32)}</a>` : '';
  let h;
  if (S.phase === 'config') h = statusView('Almost ready', 'cinémaly isn’t connected to its database yet. Fill in web/config.js with your Supabase project URL and anon key (see SETUP.md).');
  else if (S.phase === 'boot' || S.phase === 'loading') h = statusView('Loading cinémaly…', 'Getting the club’s picks and takes.');
  else if (S.phase === 'signedout') h = landing();
  else if (S.phase === 'join') h = joinView();
  else if (S.phase === 'error') h = statusView('Couldn’t reach the club', esc(S.err || 'Check your connection and try again.') + ' <button type="button" class="btn" data-act="retry">Try again</button>');
  else h = (S.err ? `<div class="wrap"><p class="note">Couldn’t refresh: ${esc(S.err)}</p></div>` : '') + (r.v === 'week' ? weekView(r.id, r.cur) : r.v === 'diary' ? diaryView() : r.v === 'members' ? membersView() : clubView());
  app.innerHTML = h;
}
const typing = () => { const a = document.activeElement; return a && app.contains(a) && a.matches('input,textarea,select'); };
function schedule() { if (typing() || S.spinning) S.pending = true; else { S.pending = false; render(); } }
app.addEventListener('focusout', () => setTimeout(() => { if (S.pending && !typing()) schedule(); }, 0));

/* ---------------- loading ---------------- */
async function refresh() {
  if (!api || S.phase !== 'app') return;
  if (S.loading) { S.again = true; return; }
  S.loading = true;
  try {
    const d = await api.load(isAdmin());
    S.settings = d.settings || {}; S.secrets = d.secrets || null;
    S.profiles = Object.fromEntries((d.profiles || []).map((p) => [p.id, p]));
    S.me = S.profiles[S.uid] || S.me;
    S.weeks = Object.fromEntries((d.weeks || []).map((w) => [w.id, w]));
    S.firsts = Object.fromEntries((d.firsts || []).map((x) => [key(x.week_id, x.user_id), x]));
    S.seconds = Object.fromEntries((d.seconds || []).map((x) => [key(x.week_id, x.user_id), x]));
    const r = route(), wid = r.v === 'week' ? r.id : curWeek(), w = S.weeks[wid];
    if (w && w.title && !revealed(w)) S.progress[wid] = Object.fromEntries((await api.progress(wid)).map((p) => [p.user_id, p]));
    if (S.me && !S.me.member) { S.phase = 'join'; S.hasMembers = true; }
    S.err = null;
  } catch (e) { S.err = e.message; }
  finally { S.loading = false; schedule(); if (S.again) { S.again = false; refresh(); } }
}
async function enter(session) {
  S.uid = (session && session.user && session.user.id) || null;
  if (!S.uid) { S.me = null; S.phase = 'signedout'; return render(); }
  S.phase = 'loading'; render();
  try {
    S.me = await api.me(S.uid);
    if (!S.me || !S.me.member) { S.hasMembers = await api.hasMembers(); S.phase = 'join'; return render(); }
    S.phase = 'app'; await refresh();
    if (!S.subscribed) { S.subscribed = true; api.subscribe(() => { clearTimeout(S.rt); S.rt = setTimeout(refresh, 500); }); }
  } catch (e) { S.err = e.message; S.phase = 'error'; render(); }
}

/* ---------------- actions ---------------- */
let tt; function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(tt); tt = setTimeout(() => (el.hidden = true), 4200); }
async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Copied.'); } catch { $('#copyBox').hidden = false; const ta = $('#copyTa'); ta.value = t; ta.focus(); ta.select(); } }
$('#copyClose').onclick = () => ($('#copyBox').hidden = true);
const cleanFirst = (v) => ({ rating: Math.max(0, Math.min(10, Number(v.rating) || 0)), liked: !!v.liked, rewatch: !!v.rewatch, spoiler: !!v.spoiler, body: String(v.body || '').slice(0, 6000) });
const intOrNull = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };
function animate(names, gl) {
  const h = $('#slotHost'), g = $('#slotGenre');
  if (!h || !g || matchMedia('(prefers-reduced-motion: reduce)').matches) return { stop: (a, b) => { if (h && g) { h.textContent = a; g.textContent = b; } return Promise.resolve(); } };
  const iv = setInterval(() => { h.textContent = names[(Math.random() * names.length) | 0]; g.textContent = gl[(Math.random() * gl.length) | 0]; }, 80);
  const t0 = Date.now();
  return { stop: (a, b) => new Promise((res) => setTimeout(() => { clearInterval(iv); h.textContent = a; g.textContent = b; h.parentElement.classList.add('hit'); g.parentElement.classList.add('hit'); setTimeout(res, 1100); }, Math.max(0, 1700 - (Date.now() - t0)))) };
}
const A = {
  signIn: () => api.signIn(),
  async signOut() { await api.signOut(); location.hash = ''; },
  retry: () => api.session().then(enter),
  async join() {
    let code = String(S.forms.join?.code ?? document.getElementById('jCode')?.value ?? '').trim();
    const m = code.match(/[?&]invite=([^&#\s]+)/); if (m) code = decodeURIComponent(m[1]);
    await api.join(code, Intl.DateTimeFormat().resolvedOptions().timeZone);
    localStorage.removeItem('cinemaly-invite'); toast('Welcome to the club.'); await enter(await api.session());
  },
  install: async () => { if (!S.installEvt) return; S.installEvt.prompt(); await S.installEvt.userChoice; S.installEvt = null; render(); },
  hideInstall: () => { localStorage.setItem('cinemaly-hide-install', '1'); render(); },
  async spin(id) {
    if (S.spinning) return; S.spinning = true;
    const anim = animate(members().map((p) => p.name), genres());
    try { const w = await api.draw(id, false); await anim.stop(nm(w.host_id), w.genre); toast(`${nm(w.host_id)} is hosting. Genre: ${w.genre}.`); }
    catch (e) { await anim.stop('?', '?'); toast(e.message); }
    finally { S.spinning = false; await refresh(); }
  },
  async redraw(id) { const w = await api.draw(id, true); toast(`${nm(w.host_id)} is hosting. Genre: ${w.genre}.`); await refresh(); },
  star(id, b) { const kind = b.dataset.kind || 'rev', k = kind + '-' + id, i = +b.dataset.star, r = Number(fvK(kind, id).rating) || 0;
    (S.forms[k] ??= {}).rating = r === i * 2 ? i * 2 - 1 : i * 2; b.closest('.sin').outerHTML = starInput(S.forms[k].rating, id, kind);
    app.querySelector(`[data-kind="${kind}"][data-star="${i}"]`)?.focus(); },
  tog(id, b) { const kind = b.dataset.kind || 'rev', f = b.dataset.f, n = !fvK(kind, id)[f]; (S.forms[kind + '-' + id] ??= {})[f] = n; b.setAttribute('aria-pressed', n); },
  pick(id, b) { const kind = b.dataset.kind, f = b.dataset.f, v = b.dataset.v, cur = fvK(kind, id)[f], arr = Array.isArray(cur) ? [...cur] : [], i = arr.indexOf(v);
    if (i >= 0) arr.splice(i, 1); else arr.push(v); (S.forms[kind + '-' + id] ??= {})[f] = arr; b.setAttribute('aria-pressed', i < 0); },
  async watched(id) { await api.watched(id); toast(`Clock started: ${firstH()} hours to turn in your first take.`); await refresh(); },
  async draft(id) { await api.saveFirst(id, S.uid, { ...cleanFirst(fvK('rev', id)), sealed: false }); delete S.forms['rev-' + id]; toast('Draft saved. Only you can see it.'); await refresh(); },
  async seal(id) { const v = cleanFirst(fvK('rev', id)); if (!v.rating && !v.body.trim()) return toast('Add a rating or a few words first.');
    await api.saveFirst(id, S.uid, { ...v, sealed: true }); delete S.forms['rev-' + id]; toast('Turned in. It stays sealed until the meeting wraps.'); await refresh(); },
  async unseal(id) { await api.saveFirst(id, S.uid, { sealed: false }); await refresh(); },
  async reflect(id) {
    const v = fvK('refl', id), rating = Math.max(0, Math.min(10, Number(v.rating) || 0)), body = String(v.body || '').slice(0, 6000);
    if (!rating && !body.trim()) return toast('Add a rating or a few words first.');
    const row = { rating, body, spoiler: !!v.spoiler, tags: (Array.isArray(v.tags) ? v.tags : []).filter((t) => TAGS.includes(t)), thanks: (Array.isArray(v.thanks) ? v.thanks : []).filter((u) => S.profiles[u] && u !== S.uid).slice(0, 10) };
    await api.saveSecond(id, S.uid, row, !!S.seconds[key(id, S.uid)]); delete S.forms['refl-' + id]; S.editing = null; toast('Second take posted.'); await refresh();
  },
  editRefl(id) { S.editing = id; render(); }, cancelRefl(id) { S.editing = null; delete S.forms['refl-' + id]; render(); },
  editFilm(id) { S.editFilm = id; render(); }, cancelFilm(id) { S.editFilm = null; delete S.forms['film-' + id]; delete S.look[id]; render(); },
  usePick(id, b) { const L = S.look[id], m = L && L.items[+b.dataset.i]; if (!m) return;
    Object.assign((S.forms['film-' + id] ??= {}), { title: m.title, year: m.year || '', director: m.director || '', runtime: m.runtime || '', synopsis: m.synopsis || '', link: isLb(m.letterboxd_url) ? m.letterboxd_url : '', tmdb_id: m.tmdb_id || null, poster_path: okPoster(m.poster_path) ? m.poster_path : null });
    S.look[id] = { q: L.q, status: 'picked', picked: m.title + (m.year ? ` (${m.year})` : ''), items: [] }; lookSeq++; render(); },
  async film(id) {
    const w = S.weeks[id], f = S.forms['film-' + id] || {};
    const v = { title: w.title, year: w.year, director: w.director, runtime: w.runtime, synopsis: w.synopsis, link: w.letterboxd_url, note: w.note, meet: toLocalInput(ms(w.meeting_at)), event: w.discord_event, tmdb_id: w.tmdb_id, poster_path: w.poster_path, ...f };
    const title = String(v.title || '').trim(); if (!title) return toast('Give the film a title.');
    if (v.link && !isLb(String(v.link).trim())) return toast('The Letterboxd link must start with https://letterboxd.com/');
    if (v.event && !safe(String(v.event).trim())) return toast('Links must start with https://');
    const meet = v.meet ? new Date(v.meet) : new Date(ms(w.meeting_at));
    if (Number.isNaN(meet.getTime())) return toast('Check the meeting date and time.');
    const titleChanged = f.title !== undefined && f.title !== w.title && f.tmdb_id === undefined;
    const patchMeet = Math.abs(meet.getTime() - ms(w.meeting_at)) >= 6e4 ? { meeting_at: meet.toISOString() } : {};
    await api.updateWeek(id, { ...patchMeet, title: title.slice(0, 200), year: intOrNull(v.year), director: String(v.director || '').trim().slice(0, 120) || null, runtime: intOrNull(v.runtime),
      synopsis: String(v.synopsis || '').trim().slice(0, 600) || null, note: String(v.note || '').trim().slice(0, 600) || null, letterboxd_url: String(v.link || '').trim(),
      discord_event: String(v.event || '').trim(), tmdb_id: titleChanged ? null : intOrNull(v.tmdb_id), poster_path: titleChanged ? null : (okPoster(v.poster_path) ? v.poster_path : null) });
    S.editFilm = null; delete S.forms['film-' + id]; delete S.look[id]; toast('Pick locked in.'); await refresh();
  },
  async wrap(id) { await api.updateWeek(id, { wrapped_at: new Date().toISOString() }); toast('Meeting wrapped. First takes are live.'); await refresh(); },
  async saveProfile() { await api.updateProfile(S.uid, { fav_film: String(S.forms.profile?.fav ?? S.me.fav_film ?? '').trim().slice(0, 80) }); delete S.forms.profile; toast('Saved.'); await refresh(); },
  async role(uid) { const p = S.profiles[uid]; await api.setMember(uid, true, p.role === 'admin' ? 'member' : 'admin'); await refresh(); },
  async rm(uid, b) { if (!b.dataset.armed) { b.dataset.armed = 1; b.textContent = 'Tap again to remove'; return; } await api.setMember(uid, false); toast('Removed from the club.'); await refresh(); },
  async settings() {
    const s = { ...S.settings, ...S.forms.club };
    for (const u of [s.discord_invite, s.voice_link]) if (u && !safe(String(u).trim())) return toast('Links must start with https://');
    const gl = String(S.forms.club?.genresTxt ?? genres().join('\n')).split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 80);
    if (!gl.length) return toast('Keep at least one genre in the pool.');
    await api.updateSettings({ club_name: String(s.club_name || 'cinémaly').trim().slice(0, 60) || 'cinémaly', site_url: location.origin.startsWith('https://') ? location.origin : (S.settings.site_url || ''),
      discord_invite: String(s.discord_invite || '').trim(), voice_link: String(s.voice_link || '').trim(), meet_day: Math.min(6, Math.max(0, +s.meet_day || 0)),
      meet_time: String(s.meet_time || '20:00').slice(0, 5), timezone: String(s.timezone || 'UTC'), meet_mins: Math.min(600, Math.max(15, +s.meet_mins || 120)),
      first_hrs: Math.min(168, Math.max(1, +s.first_hrs || 24)), reflect_hrs: Math.min(168, Math.max(0, Number.isFinite(+s.reflect_hrs) ? +s.reflect_hrs : 24)), genres: gl });
    delete S.forms.club; toast('Club setup saved.'); await refresh();
  },
  async saveHook() { const h = String(S.forms.secrets?.hook ?? '').trim();
    if (h && !/^https:\/\/(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/.test(h)) return toast('That doesn’t look like a Discord webhook URL.');
    await api.updateSecrets({ discord_webhook: h }); delete S.forms.secrets; toast(h ? 'Webhook saved. New posts go to your Discord channel.' : 'Webhook removed.'); await refresh(); },
  copyInvite() { if (S.secrets) copy(`${location.origin}/?invite=${encodeURIComponent(S.secrets.invite_code)}`); },
  async newInvite() { await api.newInvite(); toast('New invite link made. The old one no longer works.'); await refresh(); },
  copyPost(id) { const w = S.weeks[id], vc = safe(S.settings.voice_link) || safe(w.discord_event) || safe(S.settings.discord_invite);
    copy([`${S.settings.club_name || 'cinémaly'}, week ${weekNum(id)}`, `Host: ${nm(w.host_id)} | Genre: ${w.genre}`, `This week: ${w.title}${w.year ? ` (${w.year})` : ''}${w.director ? `, dir. ${w.director}` : ''}${w.runtime ? `, ${w.runtime} min` : ''}`,
      w.note ? `Why: ${w.note}` : '', `Meeting: ${fmtWhen(ms(w.meeting_at))}${vc ? ` ${vc}` : ''}`, `After you watch, press "I just watched it" on ${location.origin}: you get ${firstH()} hours to turn in a sealed first take.`].filter(Boolean).join('\n')); },
  copyRecap(id) { const w = S.weeks[id], list = Object.values(S.firsts).filter((r) => r.week_id === id && hasBody(r)), rated = list.filter((r) => Number(r.rating) > 0);
    const avg = rated.length ? (rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length / 2).toFixed(1) : '–', refl = Object.values(S.seconds).filter((r) => r.week_id === id);
    const line = (u) => { const r = S.firsts[key(id, u)], x = S.seconds[key(id, u)]; let s = `${nm(u)}: ${r && hasBody(r) ? (txtStars(r.rating) || 'no rating') + (r.liked ? ' (liked)' : '') : 'no first take'}`;
      if (x) { s += ` → ${txtStars(x.rating) || 'no rating'} after the discussion`; if ((x.tags || []).length) s += ` [${x.tags.join(', ')}]`; if ((x.thanks || []).length) s += `, thanks to ${x.thanks.map(nm).join(', ')}`; }
      if (r && r.body && !r.spoiler) s += `\n  "${String(r.body).replace(/\s+/g, ' ').slice(0, 140)}${String(r.body).length > 140 ? '…' : ''}"`; return s; };
    copy([`First takes are up: ${w.title}${w.year ? ` (${w.year})` : ''}, picked by ${nm(w.host_id)} (${w.genre})`, `First-take average ${avg}/5 from ${list.length} member${list.length === 1 ? '' : 's'}${refl.length ? `, ${refl.length} second take${refl.length === 1 ? '' : 's'} so far` : ''}`, '',
      ...[...new Set([...list.map((r) => r.user_id), ...refl.map((r) => r.user_id)])].map(line)].join('\n')); },
};
app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled || !A[b.dataset.act]) return; e.preventDefault();
  if (b.dataset.busy) return; b.dataset.busy = '1';
  Promise.resolve().then(() => A[b.dataset.act](b.dataset.id, b)).catch((err) => toast(err.message || 'Something went wrong.')).finally(() => delete b.dataset.busy);
});
$('#me').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && A[b.dataset.act]) { e.preventDefault(); A[b.dataset.act](b.dataset.id, b); } });
app.addEventListener('input', (e) => {
  const el = e.target, f = el.dataset.f, form = el.closest('form[data-key]'); if (!f || !form) return;
  (S.forms[form.dataset.key] ??= {})[f] = el.type === 'checkbox' ? el.checked : el.value;
  if (el.id === 'fTitle') { const id = form.dataset.key.slice(5); delete S.forms[form.dataset.key].tmdb_id; delete S.forms[form.dataset.key].poster_path;
    clearTimeout(lookTimer); lookTimer = setTimeout(() => lookup(id, el.value), 450); }
});
app.addEventListener('submit', (e) => e.preventDefault());
addEventListener('hashchange', () => { S.editFilm = null; S.editing = null; render(); scrollTo(0, 0); const r = route(); if (r.v === 'week' && S.phase === 'app') refresh(); });
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); S.installEvt = e; schedule(); });
setInterval(() => { if (S.phase === 'app') schedule(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.phase === 'app') refresh(); });

/* ---------------- start ---------------- */
(function captureInvite() {
  const u = new URL(location.href), code = u.searchParams.get('invite');
  if (code) { try { localStorage.setItem('cinemaly-invite', code.slice(0, 40)); } catch {} u.searchParams.delete('invite'); history.replaceState(null, '', u.pathname + u.search + u.hash); }
})();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
if (!api) { S.phase = 'config'; render(); }
else {
  render();
  api.session().then((s) => { enter(s); api.onAuth((s2) => { if (((s2 && s2.user && s2.user.id) || null) !== S.uid) enter(s2); }); }).catch((e) => { S.err = e.message; S.phase = 'error'; render(); });
}
})();
