// Hari Typing Guru v5 — Admin Panel UI (used by admin.html and by Owner Mode > Admin Panel).
// Real security is in firestore.rules: every read/write here fails unless the signed-in
// Google account is a verified admin email.
const GC = window.GateCore;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = ms => ms ? new Date(ms).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

const CSS = `
.adm{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1E1B4B;max-width:min(100%,1100px);margin:0 auto}
.adm h2{font-size:clamp(18px,1.2vw + 12px,26px);font-weight:900;margin:0 0 4px}
.adm .adm-sub{font-size:12px;color:#6B7280;margin-bottom:12px}
.adm-tabs{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}
.adm-tab{border:1px solid #C7D2FE;background:#fff;color:#3730A3;border-radius:999px;padding:7px 14px;font-weight:800;font-size:13px;cursor:pointer}
.adm-tab.on{background:#3730A3;color:#fff;border-color:#3730A3}
.adm-search{width:100%;max-width:340px;border:1px solid #CBD5E1;border-radius:10px;padding:8px 12px;font-size:14px}
.adm-tbl{width:100%;border-collapse:collapse;font-size:13px;background:#fff;border-radius:12px;overflow:hidden;margin-top:10px}
.adm-tbl th{background:#EEF2FF;text-align:left;padding:8px;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:#3730A3}
.adm-tbl td{border-top:1px solid #E5E7EB;padding:8px;vertical-align:top}
.adm-btn{border:0;border-radius:8px;padding:5px 9px;margin:2px;font-weight:800;font-size:12px;cursor:pointer;background:#E0E7FF;color:#312E81}
.adm-btn.ok{background:#059669;color:#fff}.adm-btn.no{background:#BE123C;color:#fff}.adm-btn.test{background:#FEF3C7;color:#92400E}
.adm-msg{margin:8px 0;font-weight:700;font-size:13px}
.adm-empty{padding:16px;color:#6B7280;font-size:13px}
.adm-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:800}
.adm-pill.paid{background:#D1FAE5;color:#065F46}.adm-pill.cpn{background:#FEF3C7;color:#92400E}.adm-amt{font-weight:900;font-size:14px}.adm-amt.c30{color:#B45309}.adm-pill.trial{background:#E0E7FF;color:#3730A3}.adm-pill.exp{background:#FFE4E6;color:#9F1239}
.adm-scroll{overflow-x:auto}
.adm-tbl td{overflow-wrap:anywhere}
/* phones: every row becomes a card, so nothing needs sideways scrolling */
@media (max-width:700px){
  .adm-tbl,.adm-tbl tbody,.adm-tbl tr,.adm-tbl td{display:block;width:100%}
  .adm-tbl tr:first-child{display:none}
  .adm-tbl{background:transparent}
  .adm-tbl tr{background:#fff;border:1px solid #E0E7FF;border-radius:12px;margin:0 0 10px;padding:6px 4px}
  .adm-tbl td{border:0;padding:4px 8px}
  .adm-tbl td[data-l]::before{content:attr(data-l) ': ';font-size:11px;font-weight:800;color:#6366F1;text-transform:uppercase;letter-spacing:.03em}
  .adm-btn{padding:8px 10px;font-size:13px}
  .adm-search{max-width:none}
}
`;

export function mountAdmin(root, fb) {
  if (!document.getElementById('adm-css')) { const st = document.createElement('style'); st.id = 'adm-css'; st.textContent = CSS; document.head.appendChild(st); }
  let tab = 'pending', q = '', users = [], payments = [];
  root.innerHTML = `<div class="adm">
    <h2>Admin Panel</h2><div class="adm-sub">Hari Typing Guru — payments and students</div>
    <div class="adm-tabs">
      <button class="adm-tab" data-t="pending">Pending payments</button>
      <button class="adm-tab" data-t="students">All students</button>
      <button class="adm-tab" data-t="all">All payments</button>
      <button class="adm-tab" data-r="1">⟳ Refresh</button>
    </div>
    <input class="adm-search" type="search" placeholder="Search by email…" />
    <div class="adm-msg"></div><div class="adm-body adm-scroll"></div></div>`;
  const body = root.querySelector('.adm-body'), msg = root.querySelector('.adm-msg');
  const say = (t, err) => { msg.textContent = t; msg.style.color = err ? '#BE123C' : '#059669'; };
  root.querySelectorAll('.adm-tab').forEach(b => b.onclick = () => { if (b.dataset.r) load(); else { tab = b.dataset.t; render(); } });
  root.querySelector('.adm-search').oninput = e => { q = e.target.value.trim().toLowerCase(); render(); };

  // keepMsg: after an action, keep its "… ✓" message visible instead of clearing it on reload
  async function load(keepMsg) {
    if (!keepMsg) say('Loading…');
    try {
      [users, payments] = await Promise.all([fb.listUsers(), fb.listPayments()]);
      if (!keepMsg) say('');
    } catch (e) { say('Could not load: ' + (e.code || e.message) + ' — are you logged in with the admin email?', true); }
    render();
  }
  const match = r => !q || String(r.email || '').toLowerCase().includes(q);
  // v5: expected amount. ₹30 = New Year 2027 coupon HARI2027 (field "coupon", or the name tag written while old rules were live).
  const OFFER_END = Date.parse('2027-01-31T18:29:59Z');
  function payInfo(p) {
    const tag = /\[COUPON (HARI2027)/.exec(p.name || '');
    const coupon = p.coupon || (tag ? tag[1] : '');
    const amount = coupon ? 30 : (Number(p.amount) || 99);
    const late = !!(coupon && p.createdAt && p.createdAt > OFFER_END);
    const name = String(p.name || '').replace(/\s*\[COUPON [^\]]*\]/, '');
    return { coupon, amount, late, name };
  }
  const amountCell = p => { const i = payInfo(p); return `<span class="adm-amt${i.amount === 30 ? ' c30' : ''}">₹${i.amount}</span>${i.coupon ? ` <span class="adm-pill cpn" title="New Year 2027 offer coupon">${esc(i.coupon)}</span>` : ''}${i.late ? ' <span class="adm-pill exp" title="Submitted after 31 Jan 2027 23:59 IST">after offer end</span>' : ''}`; };

  function render() {
    root.querySelectorAll('.adm-tab[data-t]').forEach(b => b.classList.toggle('on', b.dataset.t === tab));
    if (tab === 'students') return renderStudents();
    const list = payments.filter(p => (tab === 'all' || p.status === 'pending') && match(p)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!list.length) { body.innerHTML = `<div class="adm-empty">${tab === 'pending' ? 'No pending payments.' : 'No payments.'}</div>`; return; }
    body.innerHTML = `<table class="adm-tbl"><tr><th>Name</th><th>Email</th><th>Amount</th><th>UTR</th><th>Date</th><th>Status</th><th></th></tr>${list.map(p => `
      <tr><td data-l="Name">${esc(payInfo(p).name)}</td><td data-l="Email">${esc(p.email)}</td><td data-l="Amount">${amountCell(p)}</td><td data-l="UTR"><b>${esc(p.utr)}</b>${p.test ? ' <span class="adm-pill exp">TEST</span>' : ''}</td><td data-l="Date">${fmt(p.createdAt)}</td><td data-l="Status">${esc(p.status)}</td>
      <td>${p.status === 'pending' ? `<button class="adm-btn ok" data-a="activate" data-u="${esc(p.id)}">Activate</button><button class="adm-btn no" data-a="reject" data-u="${esc(p.id)}">Reject</button>` : ''}
      ${p.status !== 'pending' ? `<button class="adm-btn" data-a="delpay" data-u="${esc(p.id)}" title="The student can send a UTR again">Remove payment</button>` : ''}</td></tr>`).join('')}</table>`;
    wire();
  }

  function renderStudents() {
    const now = Date.now(); // display only (admin's clock)
    const list = users.filter(match).sort((a, b) => (b.trialStart || 0) - (a.trialStart || 0));
    if (!list.length) { body.innerHTML = '<div class="adm-empty">No students found.</div>'; return; }
    body.innerHTML = `<table class="adm-tbl"><tr><th>Email / Name</th><th>Trial start</th><th>Days left</th><th>Paid</th><th>Devices</th><th>Actions</th></tr>${list.map(u => {
      const dl = u.trialUsed ? 0 : (u.trialStart ? Math.min(GC.TRIAL_DAYS, GC.daysLeft(u.trialStart, now)) : 0);
      const pay = payments.find(p => p.id === u.id);
      return `<tr><td>${esc(u.email)}<br><small>${esc(u.name)}</small></td><td data-l="Trial start">${fmt(u.trialStart)}</td><td data-l="Days left">${u.paid ? '—' : dl}</td>
      <td data-l="Status">${u.paid ? `<span class="adm-pill paid">Paid</span><br><small>${fmt(u.paidAt)}</small>` : (u.trialUsed ? '<span class="adm-pill exp" title="The free trial had already been used on this device">Trial used (device)</span>' : dl > 0 ? '<span class="adm-pill trial">Trial</span>' : '<span class="adm-pill exp">Expired</span>')}${pay ? `<br><small>payment: ${esc(pay.status)} · ₹${payInfo(pay).amount}${payInfo(pay).coupon ? ' ' + esc(payInfo(pay).coupon) : ''}</small>` : ''}</td>
      <td data-l="Devices">${(u.devices || []).length}/3</td>
      <td><button class="adm-btn" data-a="devices" data-u="${esc(u.id)}">Reset devices</button>
        ${u.paid ? `<button class="adm-btn no" data-a="deactivate" data-u="${esc(u.id)}">Deactivate</button>` : `<button class="adm-btn ok" data-a="activate" data-u="${esc(u.id)}">Activate</button>`}
        <br><button class="adm-btn test" data-a="expire" data-u="${esc(u.id)}">End trial (test)</button>
        <button class="adm-btn test" data-a="trialreset" data-u="${esc(u.id)}">Reset trial</button>
        <button class="adm-btn test" data-a="devtrial" data-u="${esc(u.id)}" title="Remove the free-trial record of this student's device(s) (a new account on that device can get a trial again)">Reset device trial</button>
        ${pay ? '' : `<button class="adm-btn test" data-a="testpay" data-u="${esc(u.id)}">Test payment</button>`}</td></tr>`;
    }).join('')}</table>`;
    wire();
  }

  const ACTIONS = {
    activate: ['Activate this account? (paid = true)', u => fb.activate(u.id), 'Activated ✓'],
    reject: ['Reject this payment?', u => fb.reject(u.id), 'Rejected'],
    delpay: ['Remove this payment record? The student can send a UTR again.', u => fb.deletePayment(u.id), 'Payment removed'],
    devices: ['Remove all devices of this student?', u => fb.resetDevices(u.id), 'Devices reset ✓'],
    deactivate: ['Deactivate this account? (paid = false)', u => fb.deactivate(u.id), 'Deactivated'],
    expire: ['TEST: treat the trial as started 8 days ago (trial ends)?', u => fb.expireTrial(u.id), 'Trial ended (test) ✓'],
    trialreset: ['Give a fresh 7-day trial from now? (the device "trial used" mark is also removed)', u => fb.resetTrial(u.id), 'Trial reset ✓'],
    devtrial: ["Remove the free-trial record of this student's device(s)? A new account on that device can get a 7-day trial again.", u => fb.resetDeviceTrial(u.id), 'Device trial reset ✓'],
    testpay: ['TEST: create a pending payment for this student with dummy UTR 000000000000?', u => fb.testPayment(u), 'Test payment created — activate it in the Pending tab']
  };
  function wire() {
    body.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
      const [ask, fn, done] = ACTIONS[b.dataset.a];
      const id = b.dataset.u;
      const u = users.find(x => x.id === id) || payments.find(x => x.id === id) || { id };
      if (!confirm(ask + '\n\n' + (u.email || id))) return;
      b.disabled = true;
      try { await fn({ ...u, id }); say(done + ' — ' + (u.email || id)); await load(true); }
      catch (e) { say('Failed: ' + (e.code || e.message), true); b.disabled = false; }
    });
  }
  load();
  return { reload: load };
}
