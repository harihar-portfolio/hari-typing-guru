// Hari Typing Guru v4 — account gate: Google or email+password sign-in, one free trial per device, 7-day trial (server time), 3-device limit,
// ₹99 lifetime unlock via UPI + UTR, offline grace (3 days). Firebase calls live in ./fb.js.
import { fb } from './fb.js';

const GC = window.GateCore;
const YT = 'https://youtube.com/@learnpcwithhari';
const DEVICE_KEY = 'htg_device_id';
const CACHE_KEY = 'htg_gate_cache_v1';
const UPI_ID = 'harisinghstudy@okaxis';
const PENDING_MSG = 'Payment request mil gaya. 12 ghante ke andar aapka account activate ho jayega.';
const POLL_MS = 60000;
const html = document.documentElement;
const gateEl = document.getElementById('htgGate');
const card = document.getElementById('htgGateCard');
const banner = document.getElementById('htgTrialBanner');

let user = null, deviceId = null, verdict = null, payment = null;
let anchor = null;           // {serverMs, perf}: server time + monotonic clock, never Date.now()
let pollTimer = null, checking = false, lastCheckPerf = -1e9, authSeen = false;

// ---------------- device id: localStorage + IndexedDB ----------------
function idb(mode, fn) {
  return new Promise(res => {
    try {
      const r = indexedDB.open('htg_device', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => {
        try {
          const tx = r.result.transaction('kv', mode); const st = tx.objectStore('kv');
          const q = fn(st); tx.oncomplete = () => res(q && q.result); tx.onerror = () => res(null);
        } catch (e) { res(null); }
      };
      r.onerror = () => res(null);
    } catch (e) { res(null); }
  });
}
function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
async function getDeviceId() {
  let ls = null; try { ls = localStorage.getItem(DEVICE_KEY); } catch (e) {}
  const fromDb = await idb('readonly', st => st.get('id'));
  const id = ls || fromDb || uuid();
  try { if (ls !== id) localStorage.setItem(DEVICE_KEY, id); } catch (e) {}
  if (fromDb !== id) await idb('readwrite', st => st.put(id, 'id'));
  return id;
}

// ---------------- cache of the last server-verified status ----------------
function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (e) { return null; } }
function writeCache(c) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) {} }
function bumpCacheClock() { const c = readCache(); if (c) { c.maxDeviceMs = Math.max(c.maxDeviceMs || 0, Date.now()); writeCache(c); } }
const estServerNow = () => anchor ? anchor.serverMs + (performance.now() - anchor.perf) : null;

// ---------------- UI ----------------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function lock(screen, inner) {
  html.classList.add('gate-locked');
  gateEl.dataset.screen = screen;
  gateEl.classList.remove('hidden');
  card.innerHTML = inner;
  banner.classList.add('hidden');
}
function unlock() {
  html.classList.remove('gate-locked');
  gateEl.classList.add('hidden');
  gateEl.dataset.screen = 'open';
  renderBanner();
  updateAccountBtn();
}
const brand = `<div class="gate-logo">⌨️</div><div class="gate-title">Hari Typing Guru</div>`;
const ytLink = `<a class="gate-yt" href="${YT}" target="_blank" rel="noopener">▶ YouTube: Learn PC With Hari</a>`;
const logoutBtn = `<button type="button" class="gate-link" data-g="logout">Logout / dusra account</button>`;

function showLoading(t) { lock('loading', `${brand}<div class="gate-spin"></div><p class="gate-p">${esc(t || 'Account check ho raha hai…')}</p>`); }
// ---- Install (PWA) ----
let installEvt = null, lastWelcomeErr = '';
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (gateEl.dataset.screen === 'welcome') showWelcome(lastWelcomeErr); });
window.addEventListener('appinstalled', () => { installEvt = null; if (gateEl.dataset.screen === 'welcome') showWelcome(lastWelcomeErr); });
function installBlock() {
  if (isStandalone()) return '';
  const hint = isIOS()
    ? 'iPhone: Safari mein neeche <b>Share ⬆️</b> dabayein, phir <b>"Add to Home Screen"</b>.'
    : 'Button kaam na kare to Chrome ka menu <b>⋮</b> kholein, phir <b>"Install app"</b> ya <b>"Add to Home screen"</b> dabayein.';
  return `<div class="gate-install">
    ${installEvt ? `<button type="button" class="gate-btn install" data-g="install">📲 App Install karo</button>` : `<p class="gate-p"><b>📲 App Install karo:</b></p>`}
    <p class="gate-note">${hint}<br>Website par bhi chalega, app mein bhi. Dono mein same account.</p>
  </div>`;
}
// ---- Email + password (no OTP / no email verification) ----
const AUTH_MSG = {
  'auth/invalid-email': 'Email sahi nahi hai. Jaise: naam@gmail.com',
  'auth/missing-email': 'Email likhein.',
  'auth/missing-password': 'Password likhein.',
  'auth/wrong-password': 'Password galat hai. Dobara likhein ya "Password bhool gaye?" dabayein.',
  'auth/invalid-credential': 'Email ya password galat hai. Dobara check karein. Naye hain to "Naya account banao" dabayein.',
  'auth/invalid-login-credentials': 'Email ya password galat hai. Dobara check karein. Naye hain to "Naya account banao" dabayein.',
  'auth/user-not-found': 'Is email se koi account nahi hai. "Naya account banao" dabayein.',
  'auth/email-already-in-use': 'Is email se account pehle se bana hua hai. "Login" dabayein (ya Google se login karein).',
  'auth/weak-password': 'Password kam se kam 6 akshar (characters) ka hona chahiye.',
  'auth/network-request-failed': 'Internet nahi hai. Internet on karke dobara koshish karein.',
  'auth/too-many-requests': 'Bahut baar koshish ho gayi. Thodi der baad dobara try karein.',
  'auth/user-disabled': 'Yeh account band kar diya gaya hai. Harihar se sampark karein.',
  'auth/operation-not-allowed': 'Email se login abhi chalu nahi hai. Google se login karein.',
  'auth/account-exists-with-different-credential': 'Yeh email Google se juda hai. "Google se Sign up / Login" dabayein.'
};
function authMsg(err) {
  if (!navigator.onLine) return AUTH_MSG['auth/network-request-failed'];
  const c = err && err.code;
  return AUTH_MSG[c] || ('Login nahi ho paya. Dobara koshish karein.' + (c ? ' (' + c + ')' : ''));
}
const cleanEmail = v => String(v || '').trim().toLowerCase();
const looksEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
let pwShown = false, authBusy = false;
function emailForm() {
  return `<div class="gate-or"><span>ya Email se</span></div>
    <form class="gate-email" id="gateEmailForm" novalidate>
      <label for="gateEmail">Email</label>
      <input id="gateEmail" name="email" type="email" inputmode="email" autocomplete="username email" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="naam@gmail.com" maxlength="120" />
      <label for="gatePass">Password</label>
      <div class="gate-pw">
        <input id="gatePass" name="password" type="${pwShown ? 'text' : 'password'}" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Kam se kam 6 akshar" maxlength="100" />
        <button type="button" class="gate-eye" data-g="togglepw" aria-label="${pwShown ? 'Password chhupayein' : 'Password dikhayein'}">${pwShown ? '🙈 Chhupao' : '👁 Dikhao'}</button>
      </div>
      <div class="gate-row2">
        <button type="submit" class="gate-btn" data-g="emaillogin">Login</button>
        <button type="button" class="gate-btn alt" data-g="emailsignup">Naya account banao</button>
      </div>
      <button type="button" class="gate-link" data-g="forgot">Password bhool gaye?</button>
      <p class="gate-err" id="gateAuthMsg" role="alert" aria-live="polite"></p>
    </form>`;
}
function setAuthMsg(t, ok) {
  const m = document.getElementById('gateAuthMsg'); if (!m) return;
  m.textContent = t || ''; m.classList.toggle('ok', !!ok);
}
function showWelcome(err) {
  lastWelcomeErr = err || '';
  // keep what the student already typed when the screen is redrawn (install prompt, errors)
  const em = document.getElementById('gateEmail'), pw = document.getElementById('gatePass');
  const am = document.getElementById('gateAuthMsg');
  const keep = { e: em ? em.value : '', p: pw ? pw.value : '', msg: am ? am.textContent : '', ok: !!(am && am.classList.contains('ok')) };
  lock('welcome', `${brand}
    <h1 class="gate-h">Swagat hai! 🙏</h1>
    <p class="gate-p">English aur Hindi typing seekhne ke liye pehle apna account banayein.<br><b>7 din free trial</b>, uske baad sirf <b>₹99 mein Lifetime</b>.</p>
    <button type="button" class="gate-btn google" data-g="signin"><span class="g-ico">G</span> Google se Sign up / Login</button>
    ${emailForm()}
    <p class="gate-note">Pehli baar login ke liye internet chahiye. Uske baad app offline bhi chalegi.</p>
    ${err ? `<p class="gate-err">${esc(err)}</p>` : ''}
    ${installBlock()}`);
  if (keep.e) document.getElementById('gateEmail').value = keep.e;
  if (keep.p) document.getElementById('gatePass').value = keep.p;
  if (keep.msg && !err) setAuthMsg(keep.msg, keep.ok);
  document.getElementById('gateEmailForm').addEventListener('submit', e => { e.preventDefault(); emailAuth('login'); });
}
async function emailAuth(mode) {
  if (authBusy) return;
  const email = cleanEmail(document.getElementById('gateEmail').value);
  const pass = document.getElementById('gatePass').value || '';
  if (!email) return setAuthMsg(AUTH_MSG['auth/missing-email']);
  if (!looksEmail(email)) return setAuthMsg(AUTH_MSG['auth/invalid-email']);
  if (!pass) return setAuthMsg(AUTH_MSG['auth/missing-password']);
  if (mode === 'signup' && pass.length < 6) return setAuthMsg(AUTH_MSG['auth/weak-password']);
  if (!navigator.onLine) return setAuthMsg(AUTH_MSG['auth/network-request-failed']);
  authBusy = true;
  const btns = card.querySelectorAll('#gateEmailForm .gate-btn'); btns.forEach(b => { b.disabled = true; });
  setAuthMsg(mode === 'signup' ? 'Account ban raha hai…' : 'Login ho raha hai…', true);
  try {
    if (mode === 'signup') await fb.signUpEmail(email, pass); else await fb.signInEmail(email, pass);
    // onAuthStateChanged takes over from here (account check → trial / payment)
  } catch (err) {
    setAuthMsg(authMsg(err));
  } finally {
    authBusy = false;
    card.querySelectorAll('#gateEmailForm .gate-btn').forEach(b => { b.disabled = false; });
  }
}
async function forgotPassword() {
  const email = cleanEmail(document.getElementById('gateEmail').value);
  if (!email) { setAuthMsg('Pehle upar apna email likhein, phir "Password bhool gaye?" dabayein.'); document.getElementById('gateEmail').focus(); return; }
  if (!looksEmail(email)) return setAuthMsg(AUTH_MSG['auth/invalid-email']);
  if (!navigator.onLine) return setAuthMsg(AUTH_MSG['auth/network-request-failed']);
  setAuthMsg('Bhej rahe hain…', true);
  try {
    await fb.resetPassword(email);
    setAuthMsg(`Password badalne ka link ${email} par bhej diya hai. Inbox (aur Spam folder) check karein.`, true);
  } catch (err) {
    setAuthMsg(err && err.code === 'auth/user-not-found' ? AUTH_MSG['auth/user-not-found'] : authMsg(err));
  }
}
function showDeviceLimit(n) {
  lock('device_limit', `${brand}
    <h1 class="gate-h">Device limit poori ho gayi (${Math.max(n || 3, 3)}/3)</h1>
    <p class="gate-p">Ek account par zyada se zyada 3 device chal sakte hain.<br><b>Purana device hatane ke liye Harihar se sampark karein.</b></p>
    ${ytLink}
    <button type="button" class="gate-btn" data-g="recheck">Dobara check karein</button>
    ${logoutBtn}`);
}
function showOfflineNeeded() {
  lock('offline', `${brand}
    <h1 class="gate-h">Internet on karke ek baar check karein</h1>
    <p class="gate-p">Aapka account 3 din se check nahi hua hai (ya device ki date/time badli gayi hai). Internet on karke "Check karein" dabayein.</p>
    <button type="button" class="gate-btn" data-g="recheck">Check karein</button>`);
}
function showError(e) {
  lock('error', `${brand}<h1 class="gate-h">Account check nahi ho paya</h1>
    <p class="gate-p">${esc((e && (e.code || e.message)) || 'Error')}</p>
    <button type="button" class="gate-btn" data-g="recheck">Dobara koshish karein</button>${logoutBtn}`);
}
function showActivated() {
  lock('activated', `${brand}
    <div class="gate-party">🎉</div><h1 class="gate-h">🎉 Lifetime Activated</h1>
    <p class="gate-p">Dhanyavaad! Aapka account ab hamesha ke liye unlock hai.</p>
    <button type="button" class="gate-btn" data-g="continue">Typing shuru karein</button>`);
}

function qrSvg(text) {
  try { const qr = window.qrcode(0, 'M'); qr.addData(text); qr.make(); return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
  catch (e) { return ''; }
}
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (window.matchMedia && matchMedia('(pointer:coarse)').matches);

function showPay(fromTrial) {
  const expired = verdict && verdict.state === 'expired';
  const usedOnDevice = expired && verdict.trialUsed;
  if (payment && payment.status === 'pending') return showPending(fromTrial);
  if (payment && payment.status === 'rejected') return showRejected(fromTrial);
  const link = GC.upiLink();
  lock('pay', `${brand}
    <h1 class="gate-h" id="gatePayHead">${usedOnDevice ? 'Is device par free trial pehle hi use ho chuka hai. ₹99 mein Lifetime le sakte hain.' : expired ? 'Aapka 7 din ka free trial khatam ho gaya. ₹99 mein Lifetime khareedein' : '₹99 mein Lifetime khareedein'}</h1>
    <div class="gate-qr" id="gateQr">${qrSvg(link)}</div>
    <p class="gate-note">Kisi bhi UPI app (GPay, PhonePe, Paytm, BHIM) se QR scan karke <b>₹99</b> pay karein.</p>
    ${isMobile() ? `<a class="gate-btn upi" id="gateUpiBtn" href="${link}">UPI app se pay karein</a>` : ''}
    <div class="gate-upi"><span>UPI ID: <b id="gateUpiId">${UPI_ID}</b></span><button type="button" class="gate-copy" data-g="copy">Copy</button></div>
    <form class="gate-form" id="gateUtrForm" autocomplete="off">
      <label for="gateUtr">Payment ke baad 12 ank ka UTR / UPI Ref. No. likhein</label>
      <input id="gateUtr" inputmode="numeric" placeholder="12 digit UTR" />
      <button type="submit" class="gate-btn">Submit</button>
      <p class="gate-err" id="gateUtrErr"></p>
    </form>
    ${fromTrial ? `<button type="button" class="gate-link" data-g="continue">Baad mein — abhi trial use karein</button>` : logoutBtn}`);
  const f = document.getElementById('gateUtrForm');
  f.addEventListener('submit', e => { e.preventDefault(); submitUtr(fromTrial); });
  const inp = document.getElementById('gateUtr');
  inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 12); });
}
function showPending(fromTrial) {
  lock('pending', `${brand}
    <div class="gate-party">⏳</div>
    <h1 class="gate-h" id="gatePendingMsg">${PENDING_MSG}</h1>
    <p class="gate-p">UTR: <b>${esc(payment && payment.utr)}</b><br>App har minute apne aap check karti hai.</p>
    <button type="button" class="gate-btn" data-g="recheck">Abhi check karein</button>
    ${fromTrial || (verdict && verdict.state === 'trial') ? `<button type="button" class="gate-link" data-g="continue">Tab tak trial use karein</button>` : logoutBtn}`);
  startPoll();
}
function showRejected(fromTrial) {
  lock('rejected', `${brand}
    <h1 class="gate-h">Payment verify nahi ho paya</h1>
    <p class="gate-p">UTR <b>${esc(payment && payment.utr)}</b> match nahi hua. Harihar se YouTube par sampark karein.</p>
    ${ytLink}
    ${fromTrial ? `<button type="button" class="gate-link" data-g="continue">Wapas jayein</button>` : logoutBtn}`);
}

function renderBanner() {
  if (verdict && verdict.state === 'trial') {
    const now = estServerNow();
    const dl = now && verdict.trialEndMs ? Math.max(1, Math.ceil((verdict.trialEndMs - now) / GC.DAY)) : verdict.daysLeft;
    const pend = payment && payment.status === 'pending';
    banner.innerHTML = `<span>Trial: <b id="trialDays">${dl}</b> din baaki${verdict.offline ? ' (offline)' : ''}</span>` +
      (pend ? `<button type="button" data-g="paynow">Payment pending ⏳</button>` : `<button type="button" data-g="paynow">Buy ₹99</button>`);
    banner.classList.remove('hidden');
  } else banner.classList.add('hidden');
}

function updateAccountBtn() {
  const b = document.getElementById('htgAccountBtn');
  if (!b) return;
  b.classList.toggle('hidden', !user);
  b.title = user ? `${user.email} — Logout` : '';
}

// ---------------- actions ----------------
gateEl.addEventListener('click', onAct);
banner.addEventListener('click', onAct);
async function onAct(e) {
  const t = e.target.closest('[data-g]'); if (!t) return;
  const a = t.dataset.g;
  if (a === 'signin') {
    t.disabled = true;
    try { await fb.signIn(); }
    catch (err) { showWelcome(err && err.code === 'auth/popup-closed-by-user' ? 'Login poora nahi hua. Dobara koshish karein.' : 'Login nahi ho paya: ' + ((err && (err.code || err.message)) || '') + (navigator.onLine ? '' : ' (internet off hai)')); }
  } else if (a === 'emaillogin') { e.preventDefault(); emailAuth('login'); }
  else if (a === 'emailsignup') { emailAuth('signup'); }
  else if (a === 'forgot') { forgotPassword(); }
  else if (a === 'togglepw') {
    pwShown = !pwShown;
    const pw = document.getElementById('gatePass');
    pw.type = pwShown ? 'text' : 'password';
    t.textContent = pwShown ? '🙈 Chhupao' : '👁 Dikhao';
    t.setAttribute('aria-label', pwShown ? 'Password chhupayein' : 'Password dikhayein');
    pw.focus();
  } else if (a === 'install') {
    if (installEvt) { const ev = installEvt; installEvt = null; try { ev.prompt(); await ev.userChoice; } catch (x) {} showWelcome(lastWelcomeErr); }
  } else if (a === 'logout') { await doLogout(); }
  else if (a === 'recheck') { verify(true); }
  else if (a === 'continue') { if (verdict && (verdict.state === 'paid' || verdict.state === 'trial')) unlock(); else verify(true); }
  else if (a === 'paynow') { await loadPayment(); showPay(true); }
  else if (a === 'copy') {
    try { await navigator.clipboard.writeText(UPI_ID); } catch (err) {
      const ta = document.createElement('textarea'); ta.value = UPI_ID; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (x) {} ta.remove();
    }
    t.textContent = 'Copied ✓'; setTimeout(() => { t.textContent = 'Copy'; }, 1500);
  }
}
async function doLogout() {
  stopPoll(); try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
  user = null; verdict = null; payment = null; anchor = null;
  try { await fb.signOut(); } catch (e) {}
  showWelcome();
}
window.htgLogout = () => { if (confirm((user ? user.email + '\n\n' : '') + 'Logout karna hai?')) doLogout(); };

async function submitUtr(fromTrial) {
  const inp = document.getElementById('gateUtr'), err = document.getElementById('gateUtrErr');
  const utr = (inp.value || '').trim();
  if (!GC.validUtr(utr)) { err.textContent = 'UTR 12 ank ka hona chahiye (sirf number).'; return; }
  if (!navigator.onLine) { err.textContent = 'Internet on karke Submit karein.'; return; }
  err.textContent = 'Bhej rahe hain…';
  try {
    await withTimeout(fb.createPayment(user.uid, { email: user.email, name: user.name, utr }), 20000);
    payment = { status: 'pending', utr };
    showPending(fromTrial);
  } catch (e) {
    try { await loadPayment(); } catch (x) {}
    if (payment) return showPay(fromTrial);
    err.textContent = 'Submit nahi hua: ' + (e.code || e.message);
  }
}
async function loadPayment() { if (user) { try { payment = await withTimeout(fb.getPayment(user.uid), 15000); } catch (e) {} } return payment; }

// ---------------- verification ----------------
function withTimeout(p, ms) { return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]); }

async function serverCheck() {
  let doc = await fb.getUser(user.uid);
  if (!doc) {
    await fb.createUser(user.uid, { email: user.email, name: (user.name || String(user.email || '').split('@')[0] || '').slice(0, 100), deviceId });
    doc = await fb.getUser(user.uid);
  } else {
    const act = GC.deviceAction(doc.devices, deviceId);
    if (act !== 'limit') { await fb.touch(user.uid, act === 'add' ? deviceId : null); doc = await fb.getUser(user.uid); }
  }
  return doc;
}

async function verify(force) {
  if (!user) return showWelcome();
  if (checking) return;
  if (!force && performance.now() - lastCheckPerf < 20000) return;
  checking = true; lastCheckPerf = performance.now();
  const prev = readCache();
  try {
    if (GC.isAdminEmail(user.email) && user.emailVerified) {
      verdict = { state: 'paid', admin: true };
      anchor = null; writeCache(GC.makeCache(user.uid, user.email, verdict, (prev && prev.serverNowMs) || 0, Date.now()));
      stopPoll(); unlock(); return;
    }
    if (!navigator.onLine) throw Object.assign(new Error('offline'), { code: 'offline' });
    if (gateEl.dataset.screen === 'loading' || !gateEl.dataset.screen) showLoading();
    const doc = await withTimeout(serverCheck(), 20000);
    const serverNow = doc.lastSeen || doc.trialStart;
    anchor = { serverMs: serverNow, perf: performance.now() };
    verdict = GC.evaluate(doc, serverNow, deviceId, user.email, user.emailVerified);
    writeCache(GC.makeCache(user.uid, user.email, verdict, serverNow, Date.now()));
    if (verdict.state === 'device_limit') { stopPoll(); return showDeviceLimit(verdict.count); }
    if (verdict.state === 'paid') {
      stopPoll();
      const wasUnpaid = prev && prev.uid === user.uid && prev.state !== 'paid';
      return wasUnpaid ? showActivated() : unlock();
    }
    await loadPayment();
    if (payment && payment.status === 'pending') startPoll(); else stopPoll();
    if (verdict.state === 'trial') {
      const sc = gateEl.dataset.screen;
      if (sc === 'pay') return; // student is filling the payment form; leave it open
      if (sc === 'pending' && payment && payment.status === 'pending') return showPending(true);
      return unlock();
    }
    showPay(false); // expired
  } catch (e) {
    if (e && e.code === 'permission-denied') return showError(e);
    offlineFallback();
  } finally { checking = false; }
}

function offlineFallback() {
  const c = readCache();
  if (!c || (user && c.uid !== user.uid)) return user ? showOfflineNeeded() : showWelcome();
  const d = GC.offlineDecision(c, Date.now());
  if (d.allow) {
    bumpCacheClock();
    if (!anchor) anchor = { serverMs: d.estNowMs, perf: performance.now() };
    verdict = d.state === 'paid' ? { state: 'paid', admin: c.admin, offline: true } : { state: 'trial', daysLeft: d.daysLeft, trialEndMs: c.trialEndMs, offline: true };
    return unlock();
  }
  if (d.reason === 'device_limit') return showDeviceLimit(3);
  if (d.reason === 'expired') { verdict = { state: 'expired', trialEndMs: c.trialEndMs, trialUsed: !!c.trialUsed }; return showPay(false); }
  showOfflineNeeded();
}

// Poll every ~60s while a payment is pending (a read only; no writes).
function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (!user || !navigator.onLine) return;
    try {
      const doc = await withTimeout(fb.getUser(user.uid), 15000);
      if (doc && doc.paid === true) { stopPoll(); verify(true); }
      else { const p = await withTimeout(fb.getPayment(user.uid), 15000); if (p && p.status !== 'pending') { payment = p; stopPoll(); verify(true); } }
    } catch (e) {}
  }, POLL_MS);
}
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }

// Every minute: trial countdown from SERVER-anchored time; end the session when the trial runs out.
setInterval(() => {
  bumpCacheClock();
  if (!verdict || verdict.state !== 'trial') return;
  const now = estServerNow();
  if (now && verdict.trialEndMs && now >= verdict.trialEndMs) { verdict = { state: 'expired', trialEndMs: verdict.trialEndMs }; verify(true).then(() => { if (verdict.state === 'expired' && gateEl.dataset.screen === 'open') showPay(false); }); }
  else if (gateEl.dataset.screen === 'open') renderBanner();
}, POLL_MS);

window.addEventListener('online', () => verify(true));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && user) verify(false); });

// Expose a tiny read-only status for the rest of the app (Owner Mode > Admin Panel).
window.HTGGate = {
  get user() { return user ? { email: user.email, name: user.name, emailVerified: user.emailVerified } : null; },
  get state() { return verdict ? verdict.state : null; },
  isAdmin() { return !!(user && user.emailVerified && GC.isAdminEmail(user.email)); },
  fb
};

// ---------------- start ----------------
(async function start() {
  showLoading();
  deviceId = await getDeviceId();
  // Offline start: Firebase Auth restores the saved user from IndexedDB, but don't hang if it is slow.
  setTimeout(() => { if (!authSeen) { const c = readCache(); if (c && !navigator.onLine) offlineFallback(); } }, 4000);
  fb.onUser(u => {
    authSeen = true;
    if (!u) { const was = !!user; user = null; verdict = null; stopPoll(); updateAccountBtn(); if (was) try { localStorage.removeItem(CACHE_KEY); } catch (e) {} return showWelcome(); }
    const changed = !user || user.uid !== u.uid;
    user = u; updateAccountBtn();
    if (changed) { payment = null; verify(true); }
  });
})();
