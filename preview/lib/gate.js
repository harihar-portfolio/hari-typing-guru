// Hari Typing Guru v6 — account gate (soft). The app always opens: no login wall. Without an account (guest),
// after the 7-day trial (unpaid), over the 3-device limit or offline too long the student gets the FREE tier
// (index.html decides what is free). Every gate screen is a dismissible modal (✕ / "Continue with free lessons").
// Owner rules unchanged: 7-day trial (server time), 3 devices, ₹99 lifetime via UPI + 12-digit UTR (₹30 with HARI2027
// until 31 Jan 2027 23:59:59 IST), manual activation by admin, admin emails in gate-core.js. Firebase calls live in ./fb.js.
import { fb } from './fb.js';

const GC = window.GateCore;
const YT = 'https://youtube.com/@learnpcwithhari';
const DEVICE_KEY = 'htg_device_id';
const CACHE_KEY = 'htg_gate_cache_v1';
const UPI_ID = 'harisinghstudy@okaxis';
const PENDING_MSG = 'Payment request received. Your account will be activated within 12 hours.';
const POLL_MS = 60000;
const html = document.documentElement;
const gateEl = document.getElementById('htgGate');
const card = document.getElementById('htgGateCard');
const banner = document.getElementById('htgTrialBanner');

let user = null, deviceId = null, verdict = null, payment = null;
let anchor = null;           // {serverMs, perf}: server time + monotonic clock, never Date.now()
let pollTimer = null, checking = false, lastCheckPerf = -1e9, authSeen = false, waitingAuth = false;
let coupon = null;           // {code, price} once a valid coupon is applied on the payment screen
let lastFull = null, lastState = undefined;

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

// ---------------- access (full / free tier) ----------------
const isFull = () => !!(verdict && (verdict.state === 'paid' || verdict.state === 'trial'));
function fireTier() {
  const full = isFull(), st = verdict ? verdict.state : (user ? 'checking' : 'guest');
  document.body.classList.toggle('signed-in', !!user);
  const hn = document.getElementById('homeUserName');
  if (hn && user) { const n = String(user.name || user.email || '').split(/[\s@]/)[0]; if (n) hn.textContent = n; }
  if (full === lastFull && st === lastState) return;
  lastFull = full; lastState = st;
  try { window.dispatchEvent(new CustomEvent('htg-tier', { detail: { full, state: st, signedIn: !!user } })); } catch (e) {}
}
// "at most once per session" for screens the app opens by itself (payment, device limit, offline)
function oncePerSession(key) {
  const k = 'htg_auto_' + key;
  try { if (sessionStorage.getItem(k)) return false; sessionStorage.setItem(k, '1'); } catch (e) {}
  return true;
}

// ---------------- UI: every screen is a dismissible modal ----------------
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let lastFocus = null;
function lock(screen, inner, freeLabel) {   // name kept from v5; it no longer locks the app
  closePoster();
  if (gateEl.classList.contains('hidden')) lastFocus = document.activeElement;
  html.classList.remove('gate-locked');
  html.classList.add('gate-modal');
  gateEl.dataset.screen = screen;
  gateEl.classList.remove('hidden');
  card.innerHTML = `<button type="button" class="gate-x" data-g="close" aria-label="Close">✕</button>${inner}` +
    `<button type="button" class="gate-link gate-free" data-g="close">${freeLabel || 'Continue with free lessons'}</button>`;
  gateEl.scrollTop = 0;
  setTimeout(() => { const f = card.querySelector('.gate-btn, input'); if (f && gateEl.dataset.screen === screen) try { f.focus({ preventScroll: true }); } catch (e) {} }, 40);
}
function closeGate() {
  html.classList.remove('gate-modal', 'gate-locked');
  gateEl.classList.add('hidden');
  gateEl.dataset.screen = 'open';
  card.innerHTML = '';
  setOfferPending(false);
  renderBanner(); updateAccountBtn();
  if (lastFocus && lastFocus.focus) try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
}
const unlock = closeGate;
const isOpen = () => !gateEl.classList.contains('hidden');
const brand = `<div class="gate-logo">⌨️</div><div class="gate-title">Hari Typing Guru</div>`;
const ytLink = `<a class="gate-yt" href="${YT}" target="_blank" rel="noopener">▶ YouTube: Learn PC With Hari</a>`;
const logoutBtn = `<button type="button" class="gate-link" data-g="logout">Log out / use another account</button>`;
gateEl.addEventListener('click', e => { if (e.target === gateEl) closeGate(); });   // tap on the dark backdrop
window.htgCloseGate = () => { if (isOpen()) closeGate(); };

function showLoading(t) { lock('loading', `${brand}<div class="gate-spin"></div><p class="gate-p">${esc(t || 'Checking your account…')}</p>`); }
// ---- Install (PWA) ----
let installEvt = null, lastWelcomeErr = '';
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (gateEl.dataset.screen === 'welcome') showWelcome(lastWelcomeErr); });
window.addEventListener('appinstalled', () => { installEvt = null; if (gateEl.dataset.screen === 'welcome') showWelcome(lastWelcomeErr); });
function installBlock() {
  if (isStandalone()) return '';
  const hint = isIOS()
    ? 'iPhone: in Safari tap <b>Share ⬆️</b> at the bottom, then <b>"Add to Home Screen"</b>.'
    : 'If the button does not work, open the Chrome menu <b>⋮</b> and tap <b>"Install app"</b> or <b>"Add to Home screen"</b>.';
  return `<div class="gate-install">
    ${installEvt ? `<button type="button" class="gate-btn install" data-g="install">📲 Install the app</button>` : `<p class="gate-p"><b>📲 Install the app:</b></p>`}
    <p class="gate-note">${hint}<br>It works on the website and in the app, with the same account.</p>
  </div>`;
}

// ---- Email + password (no OTP / no email verification) ----
const AUTH_MSG = {
  'auth/invalid-email': 'Please enter a valid email, for example: name@gmail.com',
  'auth/missing-email': 'Please enter your email.',
  'auth/missing-password': 'Please enter your password.',
  'auth/wrong-password': 'Wrong password. Try again or tap "Forgot password?".',
  'auth/invalid-credential': 'Wrong email or password. Please check and try again. New here? Tap "Create new account".',
  'auth/invalid-login-credentials': 'Wrong email or password. Please check and try again. New here? Tap "Create new account".',
  'auth/user-not-found': 'No account found with this email. Tap "Create new account".',
  'auth/email-already-in-use': 'An account with this email already exists. Tap "Log in" (or log in with Google).',
  'auth/weak-password': 'Password must be at least 6 characters.',
  'auth/network-request-failed': 'No internet connection. Turn on the internet and try again.',
  'auth/too-many-requests': 'Too many attempts. Please wait a little and try again.',
  'auth/user-disabled': 'This account has been disabled. Please contact Harihar.',
  'auth/operation-not-allowed': 'Email login is not enabled yet. Please log in with Google.',
  'auth/account-exists-with-different-credential': 'This email is linked to Google. Tap "Sign up / Log in with Google".'
};
function authMsg(err) {
  if (!navigator.onLine) return AUTH_MSG['auth/network-request-failed'];
  const c = err && err.code;
  return AUTH_MSG[c] || ('Could not log in. Please try again.' + (c ? ' (' + c + ')' : ''));
}
const cleanEmail = v => String(v || '').trim().toLowerCase();
const looksEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
let pwShown = false, authBusy = false;
function emailForm() {
  return `<div class="gate-or"><span>or with Email</span></div>
    <form class="gate-email" id="gateEmailForm" novalidate>
      <label for="gateEmail">Email</label>
      <input id="gateEmail" name="email" type="email" inputmode="email" autocomplete="username email" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="name@gmail.com" maxlength="120" />
      <label for="gatePass">Password</label>
      <div class="gate-pw">
        <input id="gatePass" name="password" type="${pwShown ? 'text' : 'password'}" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="At least 6 characters" maxlength="100" />
        <button type="button" class="gate-eye" data-g="togglepw" aria-label="${pwShown ? 'Hide password' : 'Show password'}">${pwShown ? '🙈 Hide' : '👁 Show'}</button>
      </div>
      <div class="gate-row2">
        <button type="submit" class="gate-btn" data-g="emaillogin">Log in</button>
        <button type="button" class="gate-btn alt" data-g="emailsignup">Create new account</button>
      </div>
      <button type="button" class="gate-link" data-g="forgot">Forgot password?</button>
      <p class="gate-err" id="gateAuthMsg" role="alert" aria-live="polite"></p>
    </form>`;
}
function setAuthMsg(t, ok) {
  const m = document.getElementById('gateAuthMsg'); if (!m) return;
  m.textContent = t || ''; m.classList.toggle('ok', !!ok);
}

function showWelcome(err) {
  lastWelcomeErr = err || '';
  const em = document.getElementById('gateEmail'), pw = document.getElementById('gatePass');
  const am = document.getElementById('gateAuthMsg');
  const keep = { e: em ? em.value : '', p: pw ? pw.value : '', msg: am ? am.textContent : '', ok: !!(am && am.classList.contains('ok')) };
  lock('welcome', `${brand}
    <h1 class="gate-h">Sign up free — 7-day trial 🙏</h1>
    <p class="gate-p">Unlock every English &amp; Hindi lesson, full Exam Mode and certificates.<br><b>7-day free trial</b>, then <b>Lifetime access for just ₹${GC.BASE_PRICE}</b>.</p>
    ${offerNote()}
    <button type="button" class="gate-btn google" data-g="signin"><span class="g-ico">G</span> Sign up / Log in with Google</button>
    ${emailForm()}
    <p class="gate-note">Free lessons and the 1-minute test work without an account.</p>
    ${err ? `<p class="gate-err">${esc(err)}</p>` : ''}
    ${installBlock()}`);
  if (keep.e) document.getElementById('gateEmail').value = keep.e;
  if (keep.p) document.getElementById('gatePass').value = keep.p;
  if (keep.msg && !err) setAuthMsg(keep.msg, keep.ok);
  document.getElementById('gateEmailForm').addEventListener('submit', e => { e.preventDefault(); emailAuth('login'); });
  if (offerPending() && GC.offerActive(offerNow())) setAuthMsg('Sign up or log in first — the HARI2027 offer will open right after.', true);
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
  setAuthMsg(mode === 'signup' ? 'Creating your account…' : 'Logging in…', true);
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
  if (!email) { setAuthMsg('Enter your email above first, then tap "Forgot password?".'); document.getElementById('gateEmail').focus(); return; }
  if (!looksEmail(email)) return setAuthMsg(AUTH_MSG['auth/invalid-email']);
  if (!navigator.onLine) return setAuthMsg(AUTH_MSG['auth/network-request-failed']);
  setAuthMsg('Sending…', true);
  try {
    await fb.resetPassword(email);
    setAuthMsg(`A password reset link has been sent to ${email}. Please check your Inbox (and Spam folder).`, true);
  } catch (err) {
    setAuthMsg(err && err.code === 'auth/user-not-found' ? AUTH_MSG['auth/user-not-found'] : authMsg(err));
  }
}

function showDeviceLimit(n) {
  lock('device_limit', `${brand}
    <h1 class="gate-h">Device limit reached (${Math.max(n || 3, 3)}/3)</h1>
    <p class="gate-p">One account can be used on at most 3 devices. On this device you can keep using the free lessons.<br><b>To remove an old device, please contact Harihar.</b></p>
    ${ytLink}
    <button type="button" class="gate-btn" data-g="recheck">Check again</button>
    ${logoutBtn}`);
}
function showOfflineNeeded() {
  lock('offline', `${brand}
    <h1 class="gate-h">Turn on the internet and check once</h1>
    <p class="gate-p">Your account has not been checked for 3 days (or the device date/time was changed). Free lessons still work. Turn on the internet and tap "Check now" to unlock everything again.</p>
    <button type="button" class="gate-btn" data-g="recheck">Check now</button>`);
}
function showError(e) {
  lock('error', `${brand}<h1 class="gate-h">Could not check your account</h1>
    <p class="gate-p">${esc((e && (e.code || e.message)) || 'Error')}</p>
    <button type="button" class="gate-btn" data-g="recheck">Try again</button>${logoutBtn}`);
}
function showActivated() {
  lock('activated', `${brand}
    <div class="gate-party">🎉</div><h1 class="gate-h">🎉 Lifetime Activated</h1>
    <p class="gate-p">Thank you! Your account is now unlocked for life.</p>
    <button type="button" class="gate-btn" data-g="continue">Start typing</button>`, 'Close');
}
// Trial over and the payment screen was already shown this session: a short reminder instead of the full screen.
function showTrialEnded(feature) {
  lock('trial_ended', `${brand}
    <h1 class="gate-h">Trial ended — Buy Lifetime</h1>
    <p class="gate-p">${esc(feature ? (FEATURE_TXT[feature] || 'This feature') + ' is part of the full course.' : 'Your 7-day free trial has ended.')} Free lessons, the 1-minute test and the exam demo stay free.</p>
    ${offerNote()}
    <button type="button" class="gate-btn" data-g="paynow">Buy Lifetime — ₹${GC.offerActive(offerNow()) ? GC.COUPON.price + ' with ' + GC.COUPON.code : GC.BASE_PRICE}</button>`);
}
const FEATURE_TXT = { lesson: 'This lesson', test: 'The full paragraph test', duration: 'Longer test durations', exam: 'Full Exam Mode', game: 'The typing game', progress: 'Saved progress', special: 'Special Practice', chart: 'Key charts', alt: 'Alt code practice', deo: 'DEO practice', batch: 'Batch mode', cert: 'Certificates', course: 'The course final test', full: 'Full Hindi typing and Exam Mode' };

function qrSvg(text) {
  try { const qr = window.qrcode(0, 'M'); qr.addData(text); qr.make(); return qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true }); }
  catch (e) { return ''; }
}
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (window.matchMedia && matchMedia('(pointer:coarse)').matches);

// ---- v5: New Year 2027 coupon (HARI2027 → ₹30 until 31 Jan 2027 23:59:59 IST) ----
// Time = server-anchored clock when we have one (estServerNow), else the device clock. firestore.rules re-checks with server time.
const offerNow = () => estServerNow() || Date.now();
const OFFER_TEXT = `New Year 2027 Offer: Lifetime ₹${GC.COUPON.price} with coupon code <b>${GC.COUPON.code}</b> — valid till 31 Jan 2027`;
function offerNote() { return GC.offerActive(offerNow()) ? `<div class="gate-offer" id="gateOffer">🎉 ${OFFER_TEXT}</div>` : ''; }
const price = () => (coupon ? coupon.price : GC.BASE_PRICE);
const COUPON_MSG = { empty: 'Please enter a coupon code.', invalid: 'Invalid coupon code', expired: 'Coupon expired' };
function payHead() {
  const expired = verdict && verdict.state === 'expired';
  const p = `<span class="gate-amt">₹${price()}</span>`;
  if (expired && verdict.trialUsed) return `The free trial has already been used on this device. You can buy Lifetime access for ${p}.`;
  if (expired) return `Your 7-day free trial has ended. Buy Lifetime access for ${p}`;
  return `Buy Lifetime access for ${p}`;
}
// Update price, QR, UPI link and texts in place (keeps the UTR the student already typed).
function refreshPayAmount() {
  const link = GC.upiLink(price());
  const head = document.getElementById('gatePayHead'); if (head) head.innerHTML = payHead();
  const qr = document.getElementById('gateQr'); if (qr) qr.innerHTML = qrSvg(link);
  const btn = document.getElementById('gateUpiBtn'); if (btn) { btn.href = link; btn.textContent = `Pay ₹${price()} with a UPI app`; }
  document.querySelectorAll('#htgGateCard .gate-amt').forEach(el => { el.textContent = '₹' + price(); });
  const pr = document.getElementById('gatePrice');
  if (pr) pr.innerHTML = coupon ? `Lifetime price: <s>₹${GC.BASE_PRICE}</s> <b>₹${coupon.price}</b> <span class="gate-tag">${coupon.code} applied</span>` : `Lifetime price: <b>₹${GC.BASE_PRICE}</b>`;
  if (qr) qr.dataset.amount = String(price());
}
function applyCoupon() {
  const inp = document.getElementById('gateCoupon'), msg = document.getElementById('gateCouponMsg');
  const r = GC.checkCoupon(inp ? inp.value : '', offerNow());
  coupon = r.ok ? { code: r.code, price: r.price } : null;
  if (msg) { msg.textContent = r.ok ? `Coupon applied! Lifetime price is now ₹${r.price}. Pay ₹${r.price}.` : COUPON_MSG[r.reason]; msg.classList.toggle('ok', r.ok); }
  refreshPayAmount();
}

function showPay(fromTrial) {
  if (payment && payment.status === 'pending') return showPending(fromTrial);
  if (payment && payment.status === 'rejected') return showRejected(fromTrial);
  try { sessionStorage.setItem('htg_auto_pay', '1'); } catch (e) {}
  let note = '';
  if (coupon && !GC.offerActive(offerNow())) { coupon = null; note = COUPON_MSG.expired; }
  const link = GC.upiLink(price());
  lock('pay', `${brand}
    <h1 class="gate-h" id="gatePayHead">${payHead()}</h1>
    ${offerNote()}
    <p class="gate-price" id="gatePrice"></p>
    <form class="gate-coupon" id="gateCouponForm" autocomplete="off" novalidate>
      <label for="gateCoupon">Coupon code</label>
      <div class="gate-coupon-row">
        <input id="gateCoupon" type="text" maxlength="20" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="Enter coupon code" value="${coupon ? esc(coupon.code) : ''}" />
        <button type="submit" class="gate-btn alt" data-g="coupon">Apply</button>
      </div>
      <p class="gate-err" id="gateCouponMsg" role="status" aria-live="polite">${esc(note)}</p>
    </form>
    <div class="gate-qr" id="gateQr" data-amount="${price()}">${qrSvg(link)}</div>
    <p class="gate-note">Scan the QR with any UPI app (GPay, PhonePe, Paytm, BHIM) and pay <b class="gate-amt">₹${price()}</b>.</p>
    ${isMobile() ? `<a class="gate-btn upi" id="gateUpiBtn" href="${link}">Pay ₹${price()} with a UPI app</a>` : ''}
    <div class="gate-upi"><span>UPI ID: <b id="gateUpiId">${UPI_ID}</b></span><button type="button" class="gate-copy" data-g="copy">Copy</button></div>
    <form class="gate-form" id="gateUtrForm" autocomplete="off">
      <label for="gateUtr">After paying, enter the 12-digit UTR / UPI Ref. No.</label>
      <input id="gateUtr" inputmode="numeric" placeholder="12-digit UTR" />
      <button type="submit" class="gate-btn">Submit</button>
      <p class="gate-err" id="gateUtrErr"></p>
    </form>
    ${fromTrial ? `<button type="button" class="gate-link" data-g="close">Later — keep using the trial</button>` : logoutBtn}`, fromTrial ? 'Close' : undefined);
  refreshPayAmount();
  if (coupon) { const m = document.getElementById('gateCouponMsg'); m.textContent = `Coupon applied! Lifetime price is now ₹${coupon.price}. Pay ₹${coupon.price}.`; m.classList.add('ok'); }
  document.getElementById('gateCouponForm').addEventListener('submit', e => { e.preventDefault(); applyCoupon(); });
  document.getElementById('gateUtrForm').addEventListener('submit', e => { e.preventDefault(); submitUtr(fromTrial); });
  const inp = document.getElementById('gateUtr');
  inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 12); });
}
function showPending(fromTrial) {
  lock('pending', `${brand}
    <div class="gate-party">⏳</div>
    <h1 class="gate-h" id="gatePendingMsg">${PENDING_MSG}</h1>
    <p class="gate-p">UTR: <b>${esc(payment && payment.utr)}</b>${payAmountLine()}<br>The app checks automatically every minute.</p>
    <button type="button" class="gate-btn" data-g="recheck">Check now</button>
    ${logoutBtn}`, (fromTrial || (verdict && verdict.state === 'trial')) ? 'Use the trial until then' : undefined);
  startPoll();
}
function payAmountLine() {
  if (!payment) return '';
  const c = payment.coupon || (/\[COUPON HARI2027/.test(payment.name || '') ? 'HARI2027' : '');
  const amt = c ? 30 : (payment.amount || 99);
  return `<br>Amount: <b>₹${amt}</b>${c ? ` (coupon ${esc(c)})` : ''}`;
}

function showRejected(fromTrial) {
  lock('rejected', `${brand}
    <h1 class="gate-h">Payment could not be verified</h1>
    <p class="gate-p">UTR <b>${esc(payment && payment.utr)}</b> did not match. Please contact Harihar on YouTube.</p>
    ${ytLink}
    ${logoutBtn}`);
}

function renderBanner() {
  const st = verdict && verdict.state, pend = payment && payment.status === 'pending';
  if (st === 'trial') {
    const now = estServerNow();
    const dl = now && verdict.trialEndMs ? Math.max(1, Math.ceil((verdict.trialEndMs - now) / GC.DAY)) : verdict.daysLeft;
    banner.innerHTML = `<span>Trial: <b id="trialDays">${dl}</b> ${dl === 1 ? 'day' : 'days'} left${verdict.offline ? ' (offline)' : ''}</span>` +
      (pend ? `<button type="button" data-g="paynow">Payment pending ⏳</button>` : `<button type="button" data-g="paynow">Buy Lifetime</button>`);
    banner.dataset.state = 'trial'; banner.classList.remove('hidden');
  } else if (st === 'expired') {
    banner.innerHTML = pend ? `<span>Trial ended</span><button type="button" data-g="paynow">Payment pending ⏳</button>`
      : `<span>Trial ended</span><button type="button" data-g="paynow">Buy Lifetime</button>`;
    banner.dataset.state = 'expired'; banner.classList.remove('hidden');
  } else if (st === 'device_limit' || st === 'offline') {
    banner.innerHTML = `<span>${st === 'offline' ? 'Offline — free tier' : 'Device limit 3/3'}</span><button type="button" data-g="${st === 'offline' ? 'recheck' : 'devinfo'}">${st === 'offline' ? 'Check now' : 'Details'}</button>`;
    banner.dataset.state = st; banner.classList.remove('hidden');
  } else { banner.classList.add('hidden'); banner.dataset.state = ''; }
  renderHomeOffer();
}
// Offer strip on Home: guests and unpaid students, while the coupon is valid.
function renderHomeOffer() {
  const el = document.getElementById('htgOfferHome'); if (!el) return;
  const st = verdict && verdict.state;
  const show = st !== 'paid' && st !== 'device_limit' && !(payment && payment.status === 'pending') && GC.offerActive(offerNow());
  el.innerHTML = show ? `<span class="ho-text">🎉 ${OFFER_TEXT}</span><button type="button" data-g="offer">Get Offer</button>` : '';
  el.dataset.g = 'offer';
  el.classList.toggle('hidden', !show);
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
{ const ho = document.getElementById('htgOfferHome'); if (ho) ho.addEventListener('click', onAct); }
async function googleSignIn(btn) {
  if (btn) btn.disabled = true;
  waitingAuth = true;
  try { await fb.signIn(); }
  catch (err) { waitingAuth = false; showWelcome(err && err.code === 'auth/popup-closed-by-user' ? 'Login was not completed. Please try again.' : 'Could not log in: ' + ((err && (err.code || err.message)) || '') + (navigator.onLine ? '' : ' (internet is off)')); }
}
async function onAct(e) {
  const t = e.target.closest('[data-g]'); if (!t) return;
  const a = t.dataset.g;
  if (a === 'close') { closeGate(); }
  else if (a === 'signin') { googleSignIn(t); }
  else if (a === 'emaillogin') { e.preventDefault(); waitingAuth = true; emailAuth('login'); }
  else if (a === 'emailsignup') { waitingAuth = true; emailAuth('signup'); }
  else if (a === 'forgot') { forgotPassword(); }
  else if (a === 'togglepw') {
    pwShown = !pwShown;
    const pw = document.getElementById('gatePass');
    pw.type = pwShown ? 'text' : 'password';
    t.textContent = pwShown ? '🙈 Hide' : '👁 Show';
    t.setAttribute('aria-label', pwShown ? 'Hide password' : 'Show password');
    pw.focus();
  } else if (a === 'install') {
    if (installEvt) { const ev = installEvt; installEvt = null; try { ev.prompt(); await ev.userChoice; } catch (x) {} showWelcome(lastWelcomeErr); }
  } else if (a === 'logout') { await doLogout(); }
  else if (a === 'recheck') { verify(true, true); }
  else if (a === 'devinfo') { showDeviceLimit(verdict && verdict.count); }
  else if (a === 'continue') { closeGate(); }
  else if (a === 'paynow') { openPay(); }
  else if (a === 'coupon') { e.preventDefault(); applyCoupon(); }
  else if (a === 'offer') { e.preventDefault(); takeOffer(); }
  else if (a === 'copy') {
    try { await navigator.clipboard.writeText(UPI_ID); } catch (err) {
      const ta = document.createElement('textarea'); ta.value = UPI_ID; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (x) {} ta.remove();
    }
    t.textContent = 'Copied ✓'; setTimeout(() => { t.textContent = 'Copy'; }, 1500);
  }
}
async function openPay() {
  if (!user) return showWelcome();
  if (verdict && verdict.state === 'paid') return;
  await loadPayment();
  showPay(!!(verdict && verdict.state === 'trial'));
}
// A locked feature was tapped by a signed-in student without full access.
function showLocked(feature) {
  if (!user) return showWelcome();
  const st = verdict && verdict.state;
  if (st === 'device_limit') return showDeviceLimit(verdict.count);
  if (st === 'offline') return showOfflineNeeded();
  if (st === 'expired') {
    if (payment && payment.status === 'pending') return showPending(false);
    let shown = false; try { shown = !!sessionStorage.getItem('htg_auto_pay'); } catch (e) {}
    if (!shown) return openPay();
    return showTrialEnded(feature);
  }
  if (!verdict) { showLoading(); verify(true, true); return; }
  if (st === 'error') return showError(verdict.err);
}

// ----- Mega Offer poster: once a day per device (IST date), only while HARI2027 is valid; guests too -----
const POSTER_KEY = 'htg_offer_poster_day';
const OFFER_PENDING = 'htg_offer_pending';      // "Get Offer" tapped before signing in (survives a Google redirect)
let posterTried = false;
const istDay = ms => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
function setOfferPending(v) { try { if (v) sessionStorage.setItem(OFFER_PENDING, '1'); else sessionStorage.removeItem(OFFER_PENDING); } catch (e) {} }
function offerPending() { try { return sessionStorage.getItem(OFFER_PENDING) === '1'; } catch (e) { return false; } }
function closePoster() { const p = document.getElementById('htgPoster'); if (p) p.remove(); document.removeEventListener('keydown', posterKey, true); }
function posterKey(e) { if (e.key === 'Escape') { e.stopImmediatePropagation(); closePoster(); } }
function maybePoster() {
  if (posterTried) return;
  posterTried = true;
  if (verdict && (verdict.state === 'paid' || verdict.state === 'device_limit')) return;
  if (payment && payment.status === 'pending') return;
  if (!GC.offerActive(offerNow())) return;
  if (isOpen()) return;                                   // never on top of another gate screen
  const today = istDay(Date.now());   // the device's IST calendar day
  let seen = null; try { seen = localStorage.getItem(POSTER_KEY); } catch (e) {}
  if (seen === today) return;
  try { localStorage.setItem(POSTER_KEY, today); } catch (e) {}
  showPoster();
}
function showPoster() {
  closePoster();
  const C = GC.COUPON;
  const el = document.createElement('div');
  el.id = 'htgPoster'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'New Year 2027 Mega Offer');
  el.innerHTML = `<div class="po-card">
      <button type="button" class="po-x" data-po="close" aria-label="Close offer">✕</button>
      <div class="po-confetti" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
      <div class="po-kicker">✨ Happy New Year ✨</div>
      <div class="po-title"><span class="po-year">2027</span><span class="po-mega">Mega Offer</span></div>
      <div class="po-brand">Hari Typing Guru</div>
      <div class="po-price">
        <div class="po-l">Lifetime Access only</div>
        <div class="po-nums"><s class="po-old">₹${GC.BASE_PRICE}</s><span class="po-new">₹${C.price}</span></div>
      </div>
      <div class="po-code">Use code <b>${C.code}</b></div>
      <div class="po-valid">Valid till 31 Jan 2027</div>
      <button type="button" class="po-btn" data-po="go">Get Offer →</button>
      <button type="button" class="po-free" data-po="close">Continue with free lessons</button>
      <div class="po-foot">English • Kruti Dev 010 • Mangal • 13 exam presets • Certificates</div>
    </div>`;
  el.addEventListener('click', ev => {
    const t = ev.target.closest('[data-po]');
    if (!t) { if (ev.target === el) closePoster(); return; }
    ev.preventDefault(); ev.stopPropagation();
    if (t.dataset.po === 'close') closePoster(); else { closePoster(); takeOffer(); }
  });
  document.body.appendChild(el);
  document.addEventListener('keydown', posterKey, true);
  setTimeout(() => { const b = el.querySelector('.po-btn'); if (b) b.focus({ preventScroll: true }); }, 60);
}
// "Get Offer": payment screen with HARI2027 applied. Guest → sign up first, then it opens by itself.
async function takeOffer() {
  closePoster();
  if (!user) {
    showWelcome();
    setOfferPending(true);
    setAuthMsg('Sign up or log in first — the HARI2027 offer will open right after.', true);
    return;
  }
  if (verdict && verdict.state === 'paid') { setOfferPending(false); return; }
  setOfferPending(false);
  const r = GC.checkCoupon(GC.COUPON.code, offerNow());
  coupon = r.ok ? { code: r.code, price: r.price } : null;
  await loadPayment();
  showPay(!(verdict && verdict.state === 'expired'));
  if (!r.ok) { const m = document.getElementById('gateCouponMsg'); if (m) m.textContent = COUPON_MSG[r.reason]; }
}
window.htgShowOffer = showPoster;

// Logout → guest (free tier). No login screen.
async function doLogout() {
  stopPoll(); try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
  user = null; verdict = null; payment = null; anchor = null; coupon = null;
  try { await fb.signOut(); } catch (e) {}
  toGuest();
}
function toGuest() {
  user = null; verdict = null; payment = null;
  closeGate(); updateAccountBtn(); fireTier();
  const hn = document.getElementById('homeUserName'); if (hn) hn.textContent = 'Hari';
}
window.htgLogout = () => { if (confirm((user ? user.email + '\n\n' : '') + 'Do you want to log out?')) doLogout(); };

async function submitUtr(fromTrial) {
  const inp = document.getElementById('gateUtr'), err = document.getElementById('gateUtrErr');
  const utr = (inp.value || '').trim();
  if (!GC.validUtr(utr)) { err.textContent = 'UTR must be 12 digits (numbers only).'; return; }
  if (!navigator.onLine) { err.textContent = 'Turn on the internet, then tap Submit.'; return; }
  if (coupon && !GC.offerActive(offerNow())) {
    coupon = null; refreshPayAmount();
    const m = document.getElementById('gateCouponMsg'); if (m) { m.textContent = COUPON_MSG.expired; m.classList.remove('ok'); }
    err.textContent = `Coupon expired. The price is ₹${GC.BASE_PRICE}.`; return;
  }
  err.textContent = 'Sending…';
  const amount = price(), code = coupon ? coupon.code : null;
  const name = user.name || '';
  try {
    try {
      await withTimeout(fb.createPayment(user.uid, { email: user.email, name, utr, amount, coupon: code }), 20000);
    } catch (e1) {
      // Old Firestore rules (published before v5) only accept amount 99 and no "coupon" field.
      // Keep the coupon visible to the admin by tagging the name, so the request still goes through.
      if (!(code && e1 && e1.code === 'permission-denied')) throw e1;
      await withTimeout(fb.createPayment(user.uid, { email: user.email, name: (name.slice(0, 70) + ' [COUPON ' + code + ' ₹' + amount + ']').trim(), utr, amount: GC.BASE_PRICE }), 20000);
    }
    payment = { status: 'pending', utr, amount, coupon: code || undefined };
    showPending(fromTrial);
  } catch (e) {
    try { await loadPayment(); } catch (x) {}
    if (payment) return showPay(fromTrial);
    err.textContent = 'Could not submit: ' + (e.code || e.message);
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

// Leave the open screen alone unless it is one the gate itself put up for this check.
const GATE_AUTO = ['loading', 'welcome', 'device_limit', 'offline', 'error', 'trial_ended'];
function settle(note) {
  const sc = isOpen() ? gateEl.dataset.screen : 'open';
  renderBanner(); updateAccountBtn(); fireTier();
  if (GATE_AUTO.includes(sc)) closeGate();
  if (note && window.showToast) try { window.showToast(note); } catch (e) {}
}
async function verify(force, userAsked) {
  if (!user) return toGuest();
  if (checking) return;
  if (!force && performance.now() - lastCheckPerf < 20000) return;
  checking = true; lastCheckPerf = performance.now();
  const wasWaiting = waitingAuth; waitingAuth = false;
  const prev = readCache();
  try {
    if (GC.isAdminEmail(user.email) && user.emailVerified) {
      verdict = { state: 'paid', admin: true };
      anchor = null; writeCache(GC.makeCache(user.uid, user.email, verdict, (prev && prev.serverNowMs) || 0, Date.now()));
      stopPoll(); settle(wasWaiting ? 'Admin account — full access' : ''); return;
    }
    if (!navigator.onLine) throw Object.assign(new Error('offline'), { code: 'offline' });
    if (wasWaiting || userAsked) showLoading();
    const doc = await withTimeout(serverCheck(), 20000);
    const serverNow = doc.lastSeen || doc.trialStart;
    anchor = { serverMs: serverNow, perf: performance.now() };
    verdict = GC.evaluate(doc, serverNow, deviceId, user.email, user.emailVerified);
    writeCache(GC.makeCache(user.uid, user.email, verdict, serverNow, Date.now()));
    if (verdict.state === 'device_limit') {
      stopPoll(); settle();
      if (wasWaiting || userAsked || oncePerSession('device')) showDeviceLimit(verdict.count);
      return;
    }
    if (verdict.state === 'paid') {
      stopPoll();
      const wasUnpaid = prev && prev.uid === user.uid && prev.state !== 'paid';
      settle(); if (wasUnpaid) showActivated();
      return;
    }
    await loadPayment();
    if (payment && payment.status === 'pending') startPoll(); else stopPoll();
    if (offerPending() && (verdict.state === 'trial' || verdict.state === 'expired')) {
      setOfferPending(false);
      const r = GC.checkCoupon(GC.COUPON.code, offerNow());
      if (r.ok) { coupon = { code: r.code, price: r.price }; posterTried = true; settle(); return showPay(verdict.state === 'trial'); }
    }
    const sc = isOpen() ? gateEl.dataset.screen : 'open';
    if (verdict.state === 'trial') {
      if (sc === 'pay' || sc === 'pending') { renderBanner(); fireTier(); return; } // student is on the payment screens; leave them
      settle(wasWaiting ? 'Welcome! Your 7-day free trial is on.' : '');
      maybePoster();
      return;
    }
    // expired → free tier; the payment screen opens by itself at most once per session
    settle();
    if (sc === 'pay' || sc === 'pending') return;
    if (wasWaiting || oncePerSession('pay')) showPay(false);
    else maybePoster();
  } catch (e) {
    if (e && e.code === 'permission-denied') { verdict = { state: 'error', err: { code: e.code } }; settle(); return showError(e); }
    offlineFallback(userAsked);
  } finally { checking = false; }
}

function offlineFallback(userAsked) {
  const c = readCache();
  if (!user) return toGuest();
  if (!c || c.uid !== user.uid) { verdict = { state: 'offline' }; settle(); if (userAsked || oncePerSession('offline')) showOfflineNeeded(); return; }
  const d = GC.offlineDecision(c, Date.now());
  if (d.allow) {
    bumpCacheClock();
    if (!anchor) anchor = { serverMs: d.estNowMs, perf: performance.now() };
    verdict = d.state === 'paid' ? { state: 'paid', admin: c.admin, offline: true } : { state: 'trial', daysLeft: d.daysLeft, trialEndMs: c.trialEndMs, offline: true };
    settle(); return;
  }
  if (d.reason === 'device_limit') { verdict = { state: 'device_limit', count: 3 }; settle(); if (userAsked || oncePerSession('device')) showDeviceLimit(3); return; }
  if (d.reason === 'expired') { verdict = { state: 'expired', trialEndMs: c.trialEndMs, trialUsed: !!c.trialUsed }; settle(); if (userAsked || oncePerSession('pay')) showPay(false); return; }
  verdict = { state: 'offline' }; settle();
  if (userAsked || oncePerSession('offline')) showOfflineNeeded();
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

// Every minute: trial countdown from SERVER-anchored time; trial runs out → free tier (soft lock).
setInterval(() => {
  bumpCacheClock();
  if (!verdict || verdict.state !== 'trial') { renderHomeOffer(); return; }
  const now = estServerNow();
  if (now && verdict.trialEndMs && now >= verdict.trialEndMs) { verdict = { state: 'expired', trialEndMs: verdict.trialEndMs }; renderBanner(); fireTier(); verify(true); }
  else renderBanner();
}, POLL_MS);

window.addEventListener('online', () => { if (user) verify(true); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && user) verify(false); });

// Read-only status + actions for the rest of the app.
window.HTGGate = {
  get user() { return user ? { email: user.email, name: user.name, emailVerified: user.emailVerified } : null; },
  get state() { return verdict ? verdict.state : (user ? 'checking' : 'guest'); },
  get full() { return isFull(); },
  offerActive() { return GC.offerActive(offerNow()); },
  isAdmin() { return !!(user && user.emailVerified && GC.isAdminEmail(user.email)); },
  showLocked, openAuth: () => showWelcome(), signIn: () => googleSignIn(null), openPay, showOffer: showPoster, close: closeGate,
  fb
};

// ---------------- start: the app is already usable (guest / free tier) ----------------
(async function start() {
  deviceId = await getDeviceId();
  renderHomeOffer();
  // Offline start: Firebase Auth restores the saved user from IndexedDB, but don't wait for ever.
  setTimeout(() => { if (!authSeen) maybePoster(); }, 4000);
  fb.onUser(u => {
    authSeen = true;
    if (!u) {
      const was = !!user; stopPoll();
      if (was) try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
      toGuest(); maybePoster(); return;
    }
    const changed = !user || user.uid !== u.uid;
    user = u; updateAccountBtn();
    if (changed) {
      payment = null; verdict = null;
      // optimistic: last verified status from this device while the server check runs
      const c = readCache();
      if (c && c.uid === u.uid) { const d = GC.offlineDecision(c, Date.now()); if (d.allow) verdict = d.state === 'paid' ? { state: 'paid', admin: c.admin, cached: true } : { state: 'trial', daysLeft: d.daysLeft, trialEndMs: c.trialEndMs, cached: true }; }
      renderBanner(); fireTier();
      verify(true);
    }
  });
})();
