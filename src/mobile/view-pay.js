// ---------- PAY ----------
let lastPayReceipt = null;
function payClientOptions(filterQ, preselectedId) {
  const q = String(filterQ || '').trim().toLowerCase();
  const list = (data.clients || []).filter(c => {
    if (preselectedId != null && String(c.id) === String(preselectedId)) return true;
    if (!q) return true;
    return ((c.name || '') + ' ' + (c.phone || '')).toLowerCase().includes(q);
  });
  return list.map(c => '<option value="' + c.id + '"' + (preselectedId != null && String(c.id) === String(preselectedId) ? ' selected' : '') + '>' + esc(c.name) + ' — ' + pesoBal(c.balance) + '</option>').join('');
}
function filterPayClients(q) {
  const sel = document.getElementById('pay-client');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = payClientOptions(q, cur);
  if (cur) sel.value = cur;
  updatePayBalHint();
}
function updatePayBalHint() {
  const hint = document.getElementById('pay-client-hint');
  const sel = document.getElementById('pay-client');
  if (!hint || !sel) return;
  const c = (data.clients || []).find(x => String(x.id) === String(sel.value));
  if (!c) { hint.textContent = ''; return; }
  const amt = parseFloat((document.getElementById('pay-amount') || {}).value) || 0;
  const cur = Number(c.balance) || 0;
  const next = amt > 0 ? Math.round((cur - amt) * 100) / 100 : cur;
  hint.innerHTML = `Current balance: <b class="num text-orange-300">${esc(pesoBal(cur))}</b>${amt > 0 ? ` → After payment: <b class="num ${next <= 0 ? 'text-green-400' : 'text-blue-300'}">${esc(pesoBal(next))}</b>` : ''}`;
}
async function renderPay(preselectedId) {
  const v = document.getElementById('view');
  v.innerHTML = skeleton(T('common.loading'));
  if (!data.clients.length) await loadClients();
  const picked = preselectedId != null ? preselectedId : ((data.clients[0] && data.clients[0].id) || '');
  v.innerHTML = `
    <div class="max-w-md mx-auto glass-card rounded-2xl p-4 fade-in">
      <div class="space-y-3.5">
        <div>
          <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('sale.client')}</label>
          <input id="pay-client-filter" type="text" placeholder="Filter client…" oninput="filterPayClients(this.value)" autocomplete="off" class="inp mb-1.5" style="padding:.4rem .65rem;font-size:.8rem" />
          <select id="pay-client" onchange="payClientChanged()" class="inp">${payClientOptions('', picked)}</select>
          <div id="pay-client-status" class="mt-1.5"></div>
          <div id="pay-client-hint" class="text-[11px] text-gray-400 mt-1.5"></div>
        </div>
        <div>
          <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('pay.date')}</label>
          <div class="flex gap-1.5"><input id="pay-date" ${dateTypedAttrs()} value="${escAttr(phoneToday())}" class="inp flex-1" />${datePickBtn('pay-date')}</div>
        </div>
        <div>
          <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('pay.amount')}</label>
          <input id="pay-amount" type="number" step="0.01" placeholder="0.00" inputmode="decimal" oninput="updatePayBalHint()" class="inp text-2xl font-bold text-center num" style="height:3.5rem" />
        </div>
        <div class="grid grid-cols-4 gap-2">
          <button onclick="setAmt(100)" class="btn btn-ghost btn-sm">+₱100</button>
          <button onclick="setAmt(500)" class="btn btn-ghost btn-sm">+₱500</button>
          <button onclick="setAmt(1000)" class="btn btn-ghost btn-sm">+₱1000</button>
          <button onclick="setAmt('full')" class="btn btn-sm" style="background:rgba(59,130,246,.18);color:#60a5fa;border:1px solid rgba(59,130,246,.35)">${T('pay.full')}</button>
        </div>
        <div class="grid grid-cols-2 gap-2">
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('pay.kind')}</label>
            <select id="pay-kind" class="inp"><option>Partial</option><option>Full</option></select>
          </div>
          <div>
            <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('pay.method')}</label>
            <select id="pay-method" class="inp"><option>Cash</option><option>GCash</option><option>Maya</option><option>Bank Transfer</option></select>
          </div>
        </div>
        <div>
          <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">Reference # (GCash/Maya/Bank, optional)</label>
          <input id="pay-ref" type="text" maxlength="40" placeholder="e.g. 1234 567 890" autocomplete="off" class="inp" />
        </div>
        <div>
          <label class="text-[11px] font-semibold uppercase tracking-wider text-gray-500 block mb-1.5">${T('pay.notes')}</label>
          <textarea id="pay-notes" rows="2" maxlength="300" placeholder="" class="inp"></textarea>
        </div>
        <div style="height:2rem"></div>
      </div>
    </div>
    <div id="pay-record-bar" class="glass-card rounded-2xl px-3 pt-2.5 pb-3 fade-in" style="position:fixed;bottom:calc(4.4rem + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:min(29.5rem,calc(100% - 1.5rem));box-shadow:0 -8px 30px rgba(0,0,0,.5)">
      <button onclick="submitPay()" class="btn btn-success btn-lg w-full"><svg xmlns="http://www.w3.org/2000/svg" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="shrink-0"><polyline points="20 6 9 17 4 12"/></svg>${T('pay.record')}</button>
    </div>
    <div style="height:6rem"></div>`;
  payClientChanged();
}
// Keep the due/overdue badge and projected balance hint in step with the client picker.
function payClientChanged() {
  const sel = document.getElementById('pay-client');
  const box = document.getElementById('pay-client-status');
  if (box) {
    const c = (data.clients || []).find(x => String(x.id) === String(sel && sel.value));
    box.innerHTML = c ? clientStatusChip(c) : '';
  }
  updatePayBalHint();
}
function setAmt(val) {
  const input = document.getElementById('pay-amount');
  if (!input) return;
  if (val === 'full') { const sel = document.getElementById('pay-client'); const id = sel ? parseInt(sel.value) : NaN; const c = data.clients.find(x => String(x.id) === String(id)); input.value = c ? Math.max(0, c.balance || 0).toFixed(2) : ''; const k = document.getElementById('pay-kind'); if (k) k.value = 'Full'; }
  else input.value = ((parseFloat(input.value) || 0) + val).toFixed(2);
  updatePayBalHint();
}
function payThermalLines(rec) {
  const s = (data && data.settings) || {};
  const W = 32;
  const center = (x) => { x = String(x).slice(0, W); return ' '.repeat(Math.max(0, Math.floor((W - x.length) / 2))) + x; };
  const row2 = (l, r) => { l = String(l); r = String(r); return l + ' '.repeat(Math.max(1, W - l.length - r.length)) + r; };
  const pesoP = (n) => 'P' + (Number(n) || 0).toFixed(2);
  const L = [];
  if (s.receiptHeaderText) L.push({ t: 'center', text: s.receiptHeaderText });
  L.push({ t: 'center', bold: true, size: 'double', text: s.shopName || 'Shop Ledger PH' });
  if (s.shopAddress) L.push({ t: 'center', text: s.shopAddress });
  if (s.shopContact) L.push({ t: 'center', text: 'Contact: ' + s.shopContact });
  L.push({ t: 'divider' });
  L.push({ t: 'center', bold: true, text: 'PAYMENT RECEIPT' });
  L.push({ text: 'Date: ' + (rec.date || phoneToday()) });
  L.push({ text: 'Client: ' + (rec.clientName || 'Client') });
  L.push({ text: 'Method: ' + (rec.paymentMethod || 'Cash') + ' (' + (rec.type || 'Partial') + ')' });
  if (rec.referenceNo) L.push({ text: 'Ref #: ' + rec.referenceNo });
  if (rec.notes) L.push({ text: 'Notes: ' + rec.notes });
  L.push({ t: 'divider' });
  L.push({ text: row2('Previous Bal:', pesoP(rec.balanceBefore)) });
  L.push({ bold: true, text: row2('Amount Paid:', pesoP(rec.amount)) });
  L.push({ bold: true, text: row2('New Balance:', pesoP(rec.balanceAfter)) });
  L.push({ t: 'divider' });
  if (s.cashierName) L.push({ text: 'Served by: ' + s.cashierName });
  L.push({ t: 'spacer' });
  L.push({ t: 'center', text: s.receiptFooter || 'Thank you for your payment!' });
  L.push({ t: 'spacer' });
  return L;
}
function bondPayHtml(rec) {
  const s = (data && data.settings) || {};
  const p = printPrefs();
  const css = typeof bondReceiptCss === 'function' ? bondReceiptCss() : '';
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Payment Receipt</title><style>${printPageRule(p.size, p.orientation)}body{margin:0;background:#fff}${css}</style></head><body>
    <div class="bond-receipt">
      <div class="bond-top"></div>
      <div class="bond-head">
        <div>
          <div class="bond-shop">${esc(s.shopName || 'Shop Ledger PH')}</div>
          ${s.shopAddress ? `<div class="bond-muted">${esc(s.shopAddress)}</div>` : ''}
          ${s.shopContact ? `<div class="bond-muted">${esc(s.shopContact)}</div>` : ''}
        </div>
        <div class="bond-badge">PAYMENT RECEIPT</div>
      </div>
      <div class="bond-meta">
        <div><span>Date</span><b>${esc(rec.date || phoneToday())}</b></div>
        <div><span>Client</span><b>${esc(rec.clientName || 'Client')}</b></div>
        <div><span>Method</span><b>${esc(rec.paymentMethod || 'Cash')}</b></div>
        <div><span>Type</span><b>${esc(rec.type || 'Partial')}</b></div>
        ${rec.referenceNo ? `<div><span>Ref #</span><b>${esc(rec.referenceNo)}</b></div>` : ''}
        ${rec.notes ? `<div><span>Notes</span><b>${esc(rec.notes)}</b></div>` : ''}
      </div>
      <table class="bond-totals">
        <tr><td class="lbl">Previous Balance</td><td class="num">${peso(rec.balanceBefore)}</td></tr>
        <tr class="grand"><td>AMOUNT PAID</td><td class="num">${peso(rec.amount)}</td></tr>
        <tr><td class="lbl">New Balance</td><td class="num">${pesoBal(rec.balanceAfter)}</td></tr>
      </table>
      <div class="bond-sign">
        <div class="line">Served by${s.cashierName ? ' — ' + esc(s.cashierName) : ''}</div>
        <div class="line">Received by (signature)</div>
      </div>
      <div class="bond-foot">${esc(s.receiptFooter || 'Thank you for your payment!')}</div>
    </div>
  </body></html>`;
}
async function printPayThermal() {
  if (!lastPayReceipt) return;
  toast(T('sale.sending_print'), 'info');
  const lines = payThermalLines(lastPayReceipt);
  try {
    await apiPostRaw('/api/print-thermal', { lines });
    feelOk();
    toast(T('sale.printed_ok'), 'ok');
  } catch (e) {
    systemPrintHtml(bondPayHtml(lastPayReceipt), 'Payment Receipt');
  }
}
function printPayBond() {
  if (!lastPayReceipt) return;
  systemPrintHtml(bondPayHtml(lastPayReceipt), 'Payment Receipt');
}
async function sharePayReceipt() {
  if (!lastPayReceipt) return;
  const r = lastPayReceipt;
  const s = (data && data.settings) || {};
  const L = [
    s.shopName || 'Shop Ledger PH',
    'PAYMENT RECEIPT',
    'Date: ' + (r.date || phoneToday()),
    'Client: ' + (r.clientName || 'Client'),
    'Method: ' + (r.paymentMethod || 'Cash') + ' (' + (r.type || 'Partial') + ')',
    ...(r.referenceNo ? ['Ref #: ' + r.referenceNo] : []),
    'Previous Balance: ' + pesoBal(r.balanceBefore),
    'Amount Paid: ' + peso(r.amount),
    'New Balance: ' + pesoBal(r.balanceAfter),
    ...(s.cashierName ? ['Served by: ' + s.cashierName] : [])
  ];
  await shareText('Payment Receipt — ' + (r.clientName || ''), L.join('\n'));
}
function paySuccessSheet(rec) {
  lastPayReceipt = rec;
  feelSale();
  const v = document.getElementById('view');
  if (!v) return;
  v.innerHTML = `
    <div class="glass-card rounded-2xl p-5 mt-6 max-w-md mx-auto fade-in">
      <div class="text-center mb-4">
        <div class="text-green-400 mb-2 flex justify-center">${icon('check', 40)}</div>
        <div class="text-lg font-bold text-gray-100">Payment recorded</div>
        <div class="text-sm text-gray-300 font-semibold">${esc(rec.clientName || '')}</div>
      </div>
      <div class="rounded-xl p-3 mb-4 space-y-1.5 text-sm" style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)">
        <div class="flex justify-between"><span class="text-gray-400">Amount paid</span><span class="font-bold text-green-400 num">${peso(rec.amount)}</span></div>
        <div class="flex justify-between text-xs"><span class="text-gray-400">Method / Type</span><span class="text-gray-200">${esc(rec.paymentMethod || 'Cash')} · ${esc(rec.type || 'Partial')}</span></div>
        ${rec.referenceNo ? `<div class="flex justify-between text-xs"><span class="text-gray-400">Reference #</span><span class="text-gray-200 font-mono">${esc(rec.referenceNo)}</span></div>` : ''}
        <div class="flex justify-between text-xs border-t border-white/10 pt-1.5"><span class="text-gray-400">Previous balance</span><span class="text-gray-300 num">${pesoBal(rec.balanceBefore)}</span></div>
        <div class="flex justify-between text-sm font-bold"><span class="text-gray-300">New balance</span><span class="num ${Number(rec.balanceAfter) <= 0 ? 'text-green-400' : 'text-orange-400'}">${pesoBal(rec.balanceAfter)}</span></div>
      </div>
      <button onclick="printPayThermal()" class="btn btn-primary btn-lg mb-2">${icon('printer', 16)} Print thermal receipt</button>
      <button onclick="printPayBond()" class="btn btn-ghost btn-lg mb-2">${icon('receipt', 16)} ${esc(T('receipt.find_printer'))}</button>
      <button onclick="sharePayReceipt()" class="btn btn-ghost btn-lg mb-2">${icon('upload', 16)} ${esc(T('sale.share'))}</button>
      <div class="grid grid-cols-2 gap-2">
        <button onclick="renderPay()" class="btn btn-ghost">Another payment</button>
        <button onclick="showView('home')" class="btn btn-ghost">Home</button>
      </div>
    </div>`;
  try { window.scrollTo(0, 0); } catch (e) {}
}
async function submitPay() {
  const sel = document.getElementById('pay-client');
  const amtEl = document.getElementById('pay-amount');
  const kindEl = document.getElementById('pay-kind');
  const methodEl = document.getElementById('pay-method');
  if (!sel || !amtEl) return toast(T('pay.fill'), 'err');
  const clientId = parseInt(sel.value);
  const amount = parseFloat(amtEl.value);
  const type = kindEl ? kindEl.value : 'Partial';
  const paymentMethod = methodEl ? methodEl.value : 'Cash';
  const referenceNo = ((document.getElementById('pay-ref') || {}).value || '').trim().slice(0, 40);
  const notes = ((document.getElementById('pay-notes') || {}).value || '').trim().slice(0, 300);
  const dateVal = validDateStr((document.getElementById('pay-date') || {}).value) || phoneToday();
  if (!clientId || !(amount > 0)) return toast(T('pay.fill'), 'err');
  const c = (data.clients || []).find(x => String(x.id) === String(clientId));
  const estBefore = c ? (Number(c.balance) || 0) : 0;
  if (!takeSubmitLock('pay')) return;
  try {
    const r = await apiPost('/api/payments', { clientId, amount, type, paymentMethod, notes, referenceNo, date: dateVal });
    if (r.queued) {
      toast(T('pay.queued'), 'ok');
      showView('home');
      await refreshAll();
      return;
    }
    toast(T('pay.ok'), 'ok');
    const rec = {
      paymentId: r.paymentId || null,
      date: r.date || dateVal,
      clientName: r.clientName || (c && c.name) || 'Client',
      amount: r.amount != null ? r.amount : amount,
      type: r.type || type,
      paymentMethod: r.paymentMethod || paymentMethod,
      referenceNo: r.referenceNo != null ? r.referenceNo : referenceNo,
      notes: r.notes != null ? r.notes : notes,
      balanceBefore: r.balanceBefore != null ? r.balanceBefore : estBefore,
      balanceAfter: r.balanceAfter != null ? r.balanceAfter : Math.round((estBefore - amount) * 100) / 100
    };
    await refreshAll();
    paySuccessSheet(rec);
  } catch (e) { toast(T('pay.failed', { msg: e.message }), 'err'); }
  finally { releaseSubmitLock('pay'); }
}
