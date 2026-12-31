// Hari Typing Guru v5 — pure access-gate logic (no DOM, no Firebase). Works in the browser
// (window.GateCore) and in Node (module.exports) so it can be unit-tested.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GateCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DAY = 86400000;
  const TRIAL_DAYS = 7;
  const TRIAL_MS = TRIAL_DAYS * DAY;
  const GRACE_MS = 3 * DAY;          // offline use allowed up to 3 days after the last server check
  const MAX_DEVICES = 3;
  const CLOCK_SLACK_MS = 10 * 60000; // tolerate a 10-minute backwards clock jitter
  const ADMIN_EMAILS = ['harisinghstudy@gmail.com', 'hariug4@gmail.com'];

  function isAdminEmail(email) { return ADMIN_EMAILS.indexOf(String(email || '').toLowerCase()) !== -1; }

  function trialEnd(trialStartMs) { return trialStartMs + TRIAL_MS; }

  // Whole days left, rounded up (6.2 days left shows "7 days left"; 0.3 shows "1 day left"); 0 when over.
  function daysLeft(trialStartMs, nowMs) {
    const left = trialEnd(trialStartMs) - nowMs;
    return left <= 0 ? 0 : Math.ceil(left / DAY);
  }

  // What does this device need to do with the user doc it just read from the server?
  // returns 'ok' | 'add' | 'limit'
  function deviceAction(devices, deviceId) {
    const list = Array.isArray(devices) ? devices : [];
    if (list.indexOf(deviceId) !== -1) return 'ok';
    return list.length < MAX_DEVICES ? 'add' : 'limit';
  }

  // Decide from a server-verified user doc + server time.
  // user: {paid, trialStart(ms), devices[], trialUsed?}; returns {state, daysLeft, trialEndMs, trialUsed?}
  // state: 'paid' | 'trial' | 'expired' | 'device_limit'
  // Admin only when the email is on the list AND verified (Google). Email/password accounts are never
  // verified, so someone signing up with an admin address gets no admin bypass.
  // trialUsed:true = this account was created on a device that had already used its free trial → expired.
  function evaluate(user, serverNowMs, deviceId, email, emailVerified) {
    if (emailVerified === true && isAdminEmail(email)) return { state: 'paid', admin: true, daysLeft: 0, trialEndMs: null };
    const devs = (user && user.devices) || [];
    if (devs.indexOf(deviceId) === -1) return { state: 'device_limit', count: devs.length, daysLeft: 0, trialEndMs: null };
    if (user.paid === true) return { state: 'paid', daysLeft: 0, trialEndMs: null };
    if (user.trialUsed === true) return { state: 'expired', trialUsed: true, daysLeft: 0, trialEndMs: user.trialStart || 0 };
    const end = trialEnd(user.trialStart);
    const dl = daysLeft(user.trialStart, serverNowMs);
    return { state: dl > 0 ? 'trial' : 'expired', daysLeft: dl, trialEndMs: end };
  }

  // Build the cache saved after every successful server check.
  function makeCache(uid, email, verdict, serverNowMs, deviceNowMs) {
    return {
      v: 1, uid, email, state: verdict.state, admin: !!verdict.admin, trialEndMs: verdict.trialEndMs, trialUsed: !!verdict.trialUsed,
      serverNowMs, deviceAtCheckMs: deviceNowMs, maxDeviceMs: deviceNowMs
    };
  }

  // Offline decision from the cache, using the device clock only to measure time ELAPSED since the
  // last server check. A clock moved backwards is treated as "needs an online check".
  // returns {allow, state, reason, estNowMs, daysLeft, graceLeftMs}
  function offlineDecision(cache, deviceNowMs) {
    if (!cache || !cache.serverNowMs) return { allow: false, reason: 'no_cache' };
    if (deviceNowMs + CLOCK_SLACK_MS < (cache.maxDeviceMs || cache.deviceAtCheckMs)) return { allow: false, reason: 'clock_back' };
    const elapsed = Math.max(0, deviceNowMs - cache.deviceAtCheckMs);
    const estNowMs = cache.serverNowMs + elapsed;
    if (cache.state === 'device_limit') return { allow: false, reason: 'device_limit', state: 'device_limit' };
    if (elapsed > GRACE_MS) return { allow: false, reason: 'grace_over', estNowMs };
    const graceLeftMs = GRACE_MS - elapsed;
    if (cache.state === 'paid') return { allow: true, state: 'paid', estNowMs, graceLeftMs };
    if (cache.trialUsed) return { allow: false, reason: 'expired', state: 'expired', trialUsed: true, estNowMs };
    if (cache.trialEndMs && estNowMs < cache.trialEndMs) {
      return { allow: true, state: 'trial', estNowMs, graceLeftMs, daysLeft: Math.ceil((cache.trialEndMs - estNowMs) / DAY) };
    }
    return { allow: false, reason: 'expired', state: 'expired', estNowMs };
  }

  function validUtr(utr) { return /^\d{12}$/.test(String(utr || '').trim()); }

  // ---- v5: New Year 2027 coupon. Normal lifetime price stays ₹99; HARI2027 makes it ₹30 until
  // 31 Jan 2027 23:59:59 IST (= 2027-01-31T18:29:59Z). firestore.rules enforces the same date with server time.
  const BASE_PRICE = 99;
  const COUPON = { code: 'HARI2027', price: 30, untilMs: Date.parse('2027-01-31T18:29:59Z') };
  function offerActive(nowMs) { return typeof nowMs === 'number' && isFinite(nowMs) && nowMs <= COUPON.untilMs; }
  // returns {ok:true, code, price:30} | {ok:false, reason:'empty'|'invalid'|'expired', price:99}
  function checkCoupon(code, nowMs) {
    const c = String(code == null ? '' : code).trim().toUpperCase();
    if (!c) return { ok: false, reason: 'empty', price: BASE_PRICE };
    if (c !== COUPON.code) return { ok: false, reason: 'invalid', price: BASE_PRICE };
    if (!offerActive(nowMs)) return { ok: false, reason: 'expired', price: BASE_PRICE };
    return { ok: true, code: COUPON.code, price: COUPON.price };
  }

  function upiLink(amount) {
    const am = amount === COUPON.price ? COUPON.price : BASE_PRICE;
    return 'upi://pay?pa=harisinghstudy@okaxis&pn=Harihar%20Singh&am=' + am + '&cu=INR&tn=Hari%20Typing%20Guru%20Lifetime' + (am === COUPON.price ? '%20' + COUPON.code : '');
  }

  return { DAY, TRIAL_DAYS, TRIAL_MS, GRACE_MS, MAX_DEVICES, ADMIN_EMAILS, BASE_PRICE, COUPON, isAdminEmail, trialEnd, daysLeft, deviceAction, evaluate, makeCache, offlineDecision, validUtr, upiLink, offerActive, checkCoupon };
});
