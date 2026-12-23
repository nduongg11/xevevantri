/* PeakZone — Chốt doanh thu v2: gộp nguồn thu, đối soát tiền mặt, khóa ca + PIN, trừ chi phí, in/Excel */
(function () {
  'use strict';
  const money = n => fmtMoney(Math.round(num(n)));
  const parseMoney = v => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, ''))); return Number.isFinite(n) ? n : 0; };
  const lastShift = () => (state.shifts || []).reduce((a, s) => (!a || num(s.ts) > num(a.ts)) ? s : a, null);

  async function verifyPin(why) {
    if (guardAdmin()) return false;
    const st = state.settings || {};
    if (!st.adminPinHash && !st.adminPin) return confirm(why + '\n\n(Chưa đặt PIN quản trị — nên đặt PIN trong Thiết lập để khóa ca an toàn.) Tiếp tục?');
    const pin = prompt(why + '\n\nNhập mã PIN quản trị:');
    if (pin === null) return false;
    const ok = st.adminPinHash ? (await hashPin(pin)) === st.adminPinHash : pin === st.adminPin;
    if (!ok) toast('Sai mã PIN!', 'error');
    return ok;
  }

  // ---------- Tính toán ----------
  function calc() {
    const now = shiftNow(), last = lastShift(), startTs = last ? num(last.ts) : 0;
    const snap = last && last.snap ? last.snap : null;
    const bks = (state.bookings || []).filter(b => b.status !== 'cancelled');
    const mems = state.memberships || [];
    const bookingNow = bks.reduce((s, b) => s + num(b.paidAmount), 0);
    const memberNow = mems.reduce((s, m) => s + num(m.paidAmount), 0);
    const startDay = startTs ? dayKeyOf(startTs) : '';
    const bookingBase = snap ? num(snap.booking) : bks.filter(b => num(b.createdAt) && num(b.createdAt) < startTs).reduce((s, b) => s + num(b.paidAmount), 0);
    const memberBase = snap ? num(snap.membership) : (startTs ? mems.filter(m => String(m.startDate || '') < startDay).reduce((s, m) => s + num(m.paidAmount), 0) : 0);
    const booking = bookingNow - bookingBase, membership = memberNow - memberBase;
    // chuyển khoản của khách trong phòng (webhook đã xác nhận)
    const prevOnline = (last && last.onlineMap) || {};
    const onlineMap = {};
    let roomOnline = 0;
    state.players.filter(p => p.approved !== false).forEach(p => {
      const o = Math.max(0, num(p.onlinePaidAmt)); onlineMap[p.id] = o;
      roomOnline += Math.max(0, o - num(prevOnline[p.id]));
    });
    roomOnline = Math.min(roomOnline, Math.max(0, now.collected));
    // chi phí chưa được ca nào tính
    const used = new Set(); let legacyDay = '';
    (state.shifts || []).forEach(s => { if (Array.isArray(s.expIds)) s.expIds.forEach(i => used.add(i)); else if (s.ts) { const d = dayKeyOf(s.ts); if (d > legacyDay) legacyDay = d; } });
    const exps = (state.expenses || []).filter(e => !used.has(e.id) && !(legacyDay && String(e.date || '') <= legacyDay));
    const expenses = exps.reduce((s, e) => s + num(e.amount), 0);
    const revenue = now.revenue + booking + membership;
    const collected = now.collected + booking + membership;
    return { now, last, startTs, booking, membership, bookingNow, memberNow, onlineMap, roomOnline, exps, expenses, revenue, collected,
      roomRevenue: now.revenue, roomCollected: now.collected, opening: last ? num(last.cashKept) : 0 };
  }

  // ---------- Modal chốt ca ----------
  function ensureModal() {
    let m = document.getElementById('pzCloseModal'); if (m) return m;
    m = document.createElement('div'); m.id = 'pzCloseModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:90;background:rgba(0,0,0,.7);display:none;overflow:auto;padding:16px';
    document.body.appendChild(m); return m;
  }
  function row(l, v, cls) { return `<div class="flex justify-between py-1 text-sm"><span class="text-slate-400">${l}</span><b class="font-mono ${cls || 'text-white'}">${v}</b></div>`; }
  function inp(id, label, val, hint) { return `<label class="block text-xs text-slate-400">${label}<input id="${id}" type="text" inputmode="numeric" value="${val}" class="mt-1 w-full px-3 py-2 rounded-lg bg-[#142238] border border-[#40516a] text-white text-sm outline-none font-mono">${hint ? `<span class="text-[10px] text-slate-500">${hint}</span>` : ''}</label>`; }

  let cur = null;
  function recompute() {
    if (!cur) return;
    const g = id => parseMoney(document.getElementById(id)?.value);
    const roomTotal = Math.max(0, num(cur.roomCollected));
    const roomTransfer = Math.min(roomTotal, Math.max(0, num(cur.roomOnline)));
    const roomCash = Math.max(0, g('pzcRoomCash'));
    const bkC = Math.max(0, g('pzcBkCash')), bkT = Math.max(0, g('pzcBkTransfer'));
    const msC = Math.max(0, g('pzcMsCash')), msT = Math.max(0, g('pzcMsTransfer'));
    const bkTotal = Math.max(0, num(cur.booking)), msTotal = Math.max(0, num(cur.membership));
    const roomOver = Math.max(0, roomCash + roomTransfer - roomTotal);
    const bkOver = Math.max(0, bkC + bkT - bkTotal);
    const msOver = Math.max(0, msC + msT - msTotal);
    const roomUnknown = Math.max(0, roomTotal - roomCash - roomTransfer);
    const bkUnknown = Math.max(0, bkTotal - bkC - bkT);
    const msUnknown = Math.max(0, msTotal - msC - msT);
    const transfer = roomTransfer + bkT + msT;
    const cashIn = roomCash + bkC + msC;
    const unclassified = roomUnknown + bkUnknown + msUnknown;
    const opening = g('pzcOpening');
    const cashExpected = opening + cashIn - cur.expenses;
    const countedStr = document.getElementById('pzcCounted').value.trim();
    const counted = g('pzcCounted');
    const diff = counted - cashExpected;
    const invalid = roomOver + bkOver + msOver > 0;
    cur.calc = { roomCash, roomTransfer, bkC, bkT, msC, msT, roomUnknown, bkUnknown, msUnknown, transfer, cashIn, unclassified, opening, cashExpected, counted, diff, hasCount: countedStr !== '', invalid };
    const _tt = document.getElementById('pzTopTransfer'), _tc = document.getElementById('pzTopCash');
    if (_tt) _tt.textContent = money(transfer); if (_tc) _tc.textContent = money(cashIn);
    const parts = [
      row('Chuyển khoản / QR đã xác nhận (vé + nước)', money(roomTransfer), 'text-[#22d3ee]'),
      row('Tiền mặt vé + nước do chủ sân xác nhận', money(roomCash), 'text-emerald-400'),
      row('Đặt sân • tiền mặt / chuyển khoản', `${money(bkC)} / ${money(bkT)}`),
      row('Thành viên • tiền mặt / chuyển khoản', `${money(msC)} / ${money(msT)}`),
      row('Chưa xác định phương thức', money(unclassified), unclassified ? 'text-amber-300' : 'text-slate-400'),
      row('Tổng chuyển khoản / QR', money(transfer), 'text-[#22d3ee]'),
      row('Tổng tiền mặt trong ca', money(cashIn), 'text-emerald-400'),
      row('+ Quỹ đầu ca', money(opening)), row('− Chi phí trong ca', money(cur.expenses), 'text-rose-300'),
      row('Tiền mặt hệ thống tính', money(cashExpected), 'text-[#2dd4bf]')
    ];
    if (invalid) parts.push('<p class="text-xs text-rose-400 font-bold">Số tiền phân bổ đang vượt số tiền thực thu ở một nguồn. Hãy kiểm tra lại.</p>');
    else if (unclassified) parts.push(`<p class="text-xs text-amber-300">Còn ${money(unclassified)} chưa rõ phương thức. Chủ sân có thể tiếp tục chốt; khoản này sẽ được lưu riêng và không cộng vào két hoặc chuyển khoản.</p>`);
    parts.push(cur.calc.hasCount ? row('Chênh lệch (kiểm đếm − hệ thống)', (diff > 0 ? '+' : '') + money(diff), diff === 0 ? 'text-emerald-400' : diff > 0 ? 'text-amber-300' : 'text-rose-400') + `<p class="text-[11px] ${diff === 0 ? 'text-emerald-400' : 'text-amber-300'}">${diff === 0 ? '✓ Khớp tiền' : diff > 0 ? 'Thừa tiền so với hệ thống' : 'Thiếu tiền so với hệ thống'}</p>` : '<p class="text-[11px] text-slate-500">Nhập tiền mặt đếm được để đối soát.</p>');
    document.getElementById('pzCashBox').innerHTML = parts.join('');
    const confirmBtn = document.getElementById('pzcConfirm');
    if (confirmBtn) { confirmBtn.disabled = invalid; confirmBtn.style.opacity = invalid ? '.45' : '1'; }
  }
  window.pzCloseRecompute = recompute;

  window.closeShift = function () {
    if (guardAdmin()) return;
    const c = cur = calc(); const m = ensureModal();
    const warn = (c.now.owed ? `<p class="text-xs text-amber-300">⚠️ Còn ${c.now.owed} chai thắng chưa phát.</p>` : '') + (c.now.due ? `<p class="text-xs text-amber-300">⚠️ Còn ${money(c.now.due)} chưa thu (chuyển sang ca sau, không tính lại doanh thu).</p>` : '');
    const expList = c.exps.map(e => `<div class="flex justify-between text-[11px] text-slate-400"><span>${esc(e.date || '')} • ${esc(e.title || e.category || '')}</span><span class="font-mono">${money(e.amount)}</span></div>`).join('');
    m.innerHTML = `<div class="pz-card p-5 max-w-lg mx-auto space-y-3" style="background:#0f172a;border:1px solid #40516a;border-radius:16px">
      <div class="flex justify-between items-center"><h3 class="font-bold text-white text-lg">✅ Chốt ca & đối soát tiền mặt</h3><button onclick="pzCloseCancel()" class="text-slate-400 text-xl px-2">✕</button></div>
      <div class="rounded-lg border border-[#40516a] p-3">
        ${row('Vé + nước (phòng chơi)', money(c.roomRevenue))}${row('Đặt sân (đã thu mới)', money(c.booking))}${row('Gói thành viên (đã thu mới)', money(c.membership))}
        <div class="border-t border-[#40516a] my-1"></div>
        ${row('Tổng doanh thu ca', money(c.revenue), 'text-[#2dd4bf]')}${row('Đã thu thực tế', money(c.collected), 'text-emerald-400')}
        <div class="flex justify-between py-1 text-sm"><span class="text-slate-400">↳ Chuyển khoản / QR</span><b id="pzTopTransfer" class="font-mono text-[#22d3ee]">${money(c.roomOnline)}</b></div>
        <div class="flex justify-between py-1 text-sm"><span class="text-slate-400">↳ Tiền mặt đã xác nhận</span><b id="pzTopCash" class="font-mono text-slate-200">${money(0)}</b></div>
        ${row('Chi phí trong ca', '− ' + money(c.expenses), 'text-rose-300')}${row('Doanh thu thuần (đã thu − chi phí)', money(c.collected - c.expenses), 'text-[#2dd4bf]')}
        ${expList ? '<div class="mt-1">' + expList + '</div>' : ''}
      </div>
      <div class="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
        <b class="text-xs text-amber-200">XÁC NHẬN PHƯƠNG THỨC THANH TOÁN</b>
        <p class="text-[11px] text-slate-400">Hệ thống chỉ tự nhận chuyển khoản đã xác nhận qua webhook. Với các khoản chưa rõ, chủ sân nhập số tiền mặt và chuyển khoản; phần còn lại được ghi là chưa xác định, không tự mặc định.</p>
        ${row('Vé + nước: chuyển khoản đã xác nhận', money(c.roomOnline), 'text-[#22d3ee]')}
        ${inp('pzcRoomCash', 'Vé + nước: tiền mặt chủ sân xác nhận', 0, `Tổng khoản thu phòng: ${money(c.roomCollected)}; phần chưa phân loại sẽ hiện bên dưới.`)}
        ${inp('pzcBkCash', 'Đặt sân: tiền mặt', 0, `Tổng đã thu đặt sân trong ca: ${money(c.booking)}`)}
        ${inp('pzcBkTransfer', 'Đặt sân: chuyển khoản', 0, '')}
        ${inp('pzcMsCash', 'Thành viên: tiền mặt', 0, `Tổng đã thu thành viên trong ca: ${money(c.membership)}`)}
        ${inp('pzcMsTransfer', 'Thành viên: chuyển khoản', 0, '')}
      </div>
      <div class="grid grid-cols-2 gap-2">
        ${inp('pzcOpening', 'Quỹ tiền mặt đầu ca', c.opening, 'Mặc định = tiền để lại ca trước')}
        ${inp('pzcCounted', 'Tiền mặt đếm được trong két', '', 'Để trống nếu chưa kiểm đếm')}
        ${inp('pzcKept', 'Tiền để lại két cho ca sau', 0, '')}
        <label class="block text-xs text-slate-400">Ghi chú / lý do chênh lệch<input id="pzcNote" type="text" maxlength="200" class="mt-1 w-full px-3 py-2 rounded-lg bg-[#142238] border border-[#40516a] text-white text-sm outline-none"></label>
      </div>
      <div id="pzCashBox" class="rounded-lg border border-[#40516a] p-3"></div>${warn}
      <p class="text-[11px] text-slate-500">Ca sau khi chốt sẽ bị <b>khóa</b>: muốn sửa/xóa/mở lại phải nhập PIN và được ghi vào Audit Log. Tồn kho cuối ca chuyển thành tồn đầu ca mới.</p>
      <div class="flex gap-2 justify-end"><button onclick="pzCloseCancel()" class="pz-btn-sub px-4 py-2 rounded-lg text-xs font-bold">Hủy</button><button id="pzcConfirm" onclick="pzCloseConfirm()" class="pz-btn-lime px-4 py-2 rounded-lg text-xs">Chốt ca & in phiếu</button></div></div>`;
    m.style.display = 'block';
    m.querySelectorAll('input').forEach(i => i.addEventListener('input', recompute));
    recompute();
  };
  window.pzCloseCancel = () => { const m = document.getElementById('pzCloseModal'); if (m) m.style.display = 'none'; cur = null; };

  window.pzCloseConfirm = function () {
    if (guardAdmin() || !cur) return; recompute();
    const c = cur, k = c.calc;
    if (k.invalid) { toast('Số tiền phân bổ vượt tổng thực thu. Hãy kiểm tra lại.', 'error'); return; }
    if (k.unclassified > 0 && !confirm(`Còn ${money(k.unclassified)} chưa xác định tiền mặt hay chuyển khoản. Khoản này sẽ được lưu riêng, không cộng vào két hoặc tổng chuyển khoản. Bạn vẫn muốn chốt ca?`)) return;
    if (k.hasCount && k.diff !== 0 && !document.getElementById('pzcNote').value.trim() && !confirm(`Tiền mặt ${k.diff > 0 ? 'thừa' : 'thiếu'} ${money(Math.abs(k.diff))}. Chốt mà không ghi lý do?`)) return;
    const kept = Math.max(0, parseMoney(document.getElementById('pzcKept').value));
    const note = document.getElementById('pzcNote').value.trim().slice(0, 200);
    try { exportCsv(); } catch (e) {}
    const now = c.now, ts = Date.now();
    const shift = {
      id: uid('sh'), time: new Date(ts).toLocaleString('vi-VN'), ts, revenue: c.revenue, collected: c.collected, due: now.due,
      bottlesLost: now.lost, bottlesOwed: now.owed, players: now.players,
      byRoom: Object.entries(now.byRoom).map(([id, v]) => ({ id, code: v.code, revenue: v.revenue, collected: v.collected })),
      stock: state.waterProducts.map(w => ({ name: w.name, qty: stockOf(w) })), archived: 0,
      src: { room: c.roomRevenue, roomCollected: c.roomCollected, booking: c.booking, membership: c.membership },
      transfer: k.transfer, cashIn: k.cashIn, unclassified: k.unclassified, methodBreakdown: { room: { cash: k.roomCash, transfer: k.roomTransfer, unknown: k.roomUnknown }, booking: { cash: k.bkC, transfer: k.bkT, unknown: k.bkUnknown }, membership: { cash: k.msC, transfer: k.msT, unknown: k.msUnknown } }, expenses: c.expenses, net: c.collected - c.expenses,
      expList: c.exps.map(e => ({ date: String(e.date || ''), title: String(e.title || e.category || '').slice(0, 60), amount: num(e.amount) })),
      expIds: c.exps.map(e => e.id),
      cashOpening: k.opening, cashExpected: k.cashExpected, cashCounted: k.hasCount ? k.counted : null, cashDiff: k.hasCount ? k.diff : null, cashKept: kept,
      note, locked: true, closedBy: session.email || 'Chủ sân', history: [],
      snap: { booking: c.bookingNow, membership: c.memberNow }, onlineMap: c.onlineMap
    };
    state.players.filter(p => p.approved !== false).forEach(p => { const b = billOf(p); p.rep = { total: b.total, paid: b.paid, lost: p.lost }; });
    state.shiftCarry = { revenue: 0, collected: 0, lost: 0, byRoom: {} };
    state.waterProducts.forEach(w => { w.opening = stockOf(w); w.inQty = 0; w.outQty = 0; w.adjQty = 0; });
    const busy = busyPlayerIds();
    const settled = state.players.filter(p => p.approved !== false && !busy.has(p.id) && billOf(p).due <= 0 && owedBottles(p) === 0);
    if (settled.length && confirm(`Dọn ${settled.length} VĐV đã thu đủ & đã phát hết nước để bắt đầu buổi mới?\n(Số liệu đã nằm trong file CSV vừa xuất.)`)) {
      const ids = new Set(settled.map(p => p.id));
      state.players = state.players.filter(p => !ids.has(p.id)); shift.archived = settled.length;
    }
    state.shifts.unshift(shift); if (state.shifts.length > 400) state.shifts.length = 400;
    addAuditLog(`Chốt ca (khóa): doanh thu ${money(c.revenue)}, đã thu ${money(c.collected)}, chi phí ${money(c.expenses)}, thuần ${money(shift.net)}` + (k.hasCount ? `, kiểm đếm ${money(k.counted)} (chênh ${k.diff > 0 ? '+' : ''}${money(k.diff)})` : ', chưa kiểm đếm tiền mặt'));
    saveState(); pzCloseCancel(); renderAll(); toast('Đã chốt & khóa ca!', 'success');
    pzPrintShift(shift.id);
  };

  // ---------- Sửa / xóa / mở khóa (PIN + audit) ----------
  window.editShift = async function (id) {
    if (guardAdmin()) return;
    const sh = state.shifts.find(x => x.id === id); if (!sh) return;
    if (sh.locked && !(await verifyPin(`Ca ${sh.time} đang KHÓA. Xác thực để sửa số liệu.`))) return;
    const ask = (label, curV) => { const v = prompt(`${label}\n(hiện tại: ${curV})`, curV); if (v === null) return null; const n = parseMoney(v); return Math.max(0, n); };
    const rev = ask(`Ca ${sh.time} — Doanh thu (đ):`, sh.revenue); if (rev === null) return;
    const col = ask('Đã thu trong ca (đ):', sh.collected); if (col === null) return;
    const lost = ask('Tổng vật phẩm nộp trong ca:', sh.bottlesLost); if (lost === null) return;
    const reason = (prompt('Lý do sửa (bắt buộc ghi lại):', '') || '').trim(); if (!reason) { toast('Cần nhập lý do sửa ca.', 'error'); return; }
    const old = `${sh.revenue}/${sh.collected}/${sh.bottlesLost}`;
    sh.history = Array.isArray(sh.history) ? sh.history : [];
    sh.history.push({ t: new Date().toLocaleString('vi-VN'), act: 'edit', from: old, to: `${rev}/${col}/${lost}`, reason });
    sh.revenue = rev; sh.collected = col; sh.bottlesLost = lost; sh.edited = true;
    if (sh.net !== undefined) sh.net = col - num(sh.expenses);
    addAuditLog(`Sửa ca ${sh.time}: doanh thu/đã thu/chai ${old} → ${rev}/${col}/${lost}. Lý do: ${reason}`);
    saveState(); renderAll(); toast('Đã sửa ca.', 'success');
  };
  window.deleteShift = async function (id) {
    if (guardAdmin()) return;
    const sh = state.shifts.find(x => x.id === id); if (!sh) return;
    if (sh.locked && !(await verifyPin(`Ca ${sh.time} đang KHÓA. Xác thực để xóa.`))) return;
    if (!confirm(`Xóa ca ${sh.time}? (doanh thu ${money(sh.revenue)} sẽ không còn trong báo cáo tuần/tháng)`)) return;
    const reason = (prompt('Lý do xóa:', '') || '').trim(); if (!reason) { toast('Cần nhập lý do xóa ca.', 'error'); return; }
    state.shifts = state.shifts.filter(x => x.id !== id);
    addAuditLog(`Xóa ca ${sh.time} (doanh thu ${money(sh.revenue)}). Lý do: ${reason}`); saveState(); renderAll();
  };
  window.pzToggleLock = async function (id) {
    if (guardAdmin()) return;
    const sh = state.shifts.find(x => x.id === id); if (!sh) return;
    if (sh.locked) {
      if (!(await verifyPin(`Mở khóa ca ${sh.time}?`))) return;
      const reason = (prompt('Lý do mở khóa:', '') || '').trim(); if (!reason) { toast('Cần nhập lý do.', 'error'); return; }
      sh.locked = false; (sh.history = sh.history || []).push({ t: new Date().toLocaleString('vi-VN'), act: 'reopen', reason });
      addAuditLog(`Mở khóa ca ${sh.time}. Lý do: ${reason}`);
    } else {
      sh.locked = true; (sh.history = sh.history || []).push({ t: new Date().toLocaleString('vi-VN'), act: 'lock', reason: '' });
      addAuditLog(`Khóa lại ca ${sh.time}`);
    }
    saveState(); renderAll();
  };

  // ---------- In phiếu & Excel ----------
  function shiftRows(s) {
    const src = s.src || { room: s.revenue, roomCollected: s.collected, booking: 0, membership: 0 };
    const rows = [
      ['PHIẾU CHỐT CA', state.settings.venueName || 'PeakZone'], ['Thời điểm chốt', s.time], ['Người chốt', s.closedBy || ''], ['Trạng thái', s.locked ? 'Đã khóa' : 'Đang mở'], [],
      ['DOANH THU THEO NGUỒN', 'Số tiền (đ)'], ['Vé + nước (phòng chơi)', src.room], ['Đặt sân (đã thu)', src.booking], ['Gói thành viên (đã thu)', src.membership],
      ['Tổng doanh thu ca', s.revenue], ['Đã thu thực tế', s.collected], ['Chưa thu (chuyển ca sau)', s.due], [],
      ['PHƯƠNG THỨC THU', ''], ['Chuyển khoản / QR', s.transfer ?? ''], ['Tiền mặt', s.cashIn ?? ''], ['Chưa xác định phương thức', s.unclassified ?? 0], [],
      ['CHI PHÍ', ''], ...((s.expList || []).map(e => [(e.date ? e.date + ' - ' : '') + e.title, e.amount])), ['Tổng chi phí', s.expenses ?? 0],
      ['DOANH THU THUẦN (thu − chi)', s.net ?? (s.collected - num(s.expenses))], [],
      ['ĐỐI SOÁT TIỀN MẶT', ''], ['Quỹ đầu ca', s.cashOpening ?? ''], ['Tiền mặt hệ thống tính', s.cashExpected ?? ''], ['Tiền mặt đếm được', s.cashCounted ?? 'Chưa kiểm đếm'],
      ['Chênh lệch', s.cashDiff ?? ''], ['Để lại két', s.cashKept ?? ''], ['Ghi chú', s.note || '']
    ];
    return rows;
  }
  window.pzPrintShift = function (id) {
    const s = state.shifts.find(x => x.id === id); if (!s) return;
    const body = shiftRows(s).map(r => r.length === 0 ? '<tr><td colspan="2">&nbsp;</td></tr>' : r.length === 2 && (r[1] === '' || (typeof r[1] === 'string' && r[1] === 'Số tiền (đ)')) ? `<tr><th colspan="2" style="text-align:left;background:#eee">${esc(r[0])}</th></tr>` : `<tr><td>${esc(r[0])}</td><td style="text-align:right;font-family:monospace">${typeof r[1] === 'number' ? money(r[1]) : esc(r[1])}</td></tr>`).join('');
    const w = window.open('', '_blank', 'width=520,height=760');
    if (!w) { toast('Trình duyệt chặn cửa sổ in. Hãy cho phép pop-up.', 'error'); return; }
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Phiếu chốt ca</title><style>body{font:13px Arial;margin:20px;color:#000}table{width:100%;border-collapse:collapse}td,th{padding:4px 6px;border-bottom:1px solid #ddd}.sig{display:flex;justify-content:space-between;margin-top:40px;text-align:center}</style></head><body><table>${body}</table><div class="sig"><div>Người chốt ca<br><br><br>.....................</div><div>Chủ sân / Kế toán<br><br><br>.....................</div></div>

<!-- PEAKZONE GLOBAL NAVY + EMERALD THEME: same palette on desktop and mobile -->
<style id="pz-global-screenshot-theme-v1">
:root {
  --bg-main:#0f172a !important;
  --bg-sidebar:#0f172a !important;
  --bg-card:#40516a !important;
  --border-color:#334155 !important;
  --accent-lime:#10a582 !important;
  --accent-emerald:#10a582 !important;
  --accent-cyan:#22d3ee !important;
  color-scheme:dark;
}
html, body { background:#0f172a !important; color:#e2e8f0 !important; }
.pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
.pz-btn-lime, .pz-btn-lime:hover {
  background:#109f7d !important; color:#f0fdfa !important; border-color:#20b99a !important;
}
.pz-btn-sub { background:#40516a !important; border-color:#334155 !important; color:#e2e8f0 !important; }
.pz-nav-item.active { background:rgba(16,165,130,.16) !important; border-color:rgba(16,185,150,.42) !important; color:#6ee7c2 !important; }
/* Main Tailwind surface colors: keep all sections on the same dark navy palette. */
[class~="bg-slate-950"], [class~="bg-gray-950"], [class~="bg-zinc-950"], [class~="bg-neutral-950"] { background-color:#0f172a !important; }
[class~="bg-slate-900"], [class~="bg-gray-900"], [class~="bg-zinc-900"], [class~="bg-neutral-900"] { background-color:#40516a !important; }
[class~="bg-slate-800"], [class~="bg-gray-800"], [class~="bg-zinc-800"], [class~="bg-neutral-800"] { background-color:#223149 !important; }
[class~="border-slate-800"], [class~="border-slate-700"], [class~="border-gray-800"], [class~="border-gray-700"] { border-color:#334155 !important; }
/* Common lime/emerald action buttons become the emerald green shown in the reference. */
button[class*="bg-lime-"], button[class*="bg-emerald-"], a[class*="bg-lime-"], a[class*="bg-emerald-"] { background-color:#109f7d !important; color:#f0fdfa !important; }
/* Restore dark guest settings panel; remove the old white-only contrast patch. */
#guestConfigSection { background:#40516a !important; color:#e2e8f0 !important; border-color:#334155 !important; }
#guestConfigSection h3, #guestConfigSection label, #guestConfigSection label span,
#guestConfigSection .grid + div, #guestConfigSection .grid + div div,
#guestConfigSection .grid + div span, #guestConfigSection .space-y-2 > div > span { color:#cbd5e1 !important; }
#guestConfigSection .grid, #guestConfigSection .grid + div, #guestConfigSection #activeGuestSessionsList { background:#172438 !important; border-color:#334155 !important; }
#guestConfigSection input[type="number"] { background:#0b1220 !important; color:#e2e8f0 !important; border-color:#475569 !important; }
#guestConfigSection button[onclick="saveGuestConfig()"] { background:#109f7d !important; color:#fff !important; border-color:#20b99a !important; }
/* Dark navy leaderboard and activity cards on both desktop and mobile. */
#rankBody > *, #lbNhBody > *, #lbPerfMobileList > *, #lbNhMobileList > * {
  background:#40516a !important; background-image:none !important;
  color:#e2e8f0 !important; border-color:#334155 !important;
  box-shadow:0 5px 14px rgba(0,0,0,.14) !important;
}
#rankBody *, #lbNhBody *, #lbPerfMobileList *, #lbNhMobileList * { text-shadow:none !important; }
#rankBody .text-slate-400, #rankBody .text-slate-500, #lbNhBody .text-slate-400,
#lbNhBody .text-slate-500, #lbPerfMobileList .text-slate-400,
#lbPerfMobileList .text-slate-500, #lbNhMobileList .text-slate-400,
#lbNhMobileList .text-slate-500 { color:#94a3b8 !important; }
/* Ensure the palette is identical at every viewport width. */
@media (max-width:767px) {
  html, body { background:#0f172a !important; }
  .pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
}
</style>

</body></html>`);
    w.document.close(); w.onload = () => { try { w.focus(); w.print(); } catch (e) {} };
  };
  function downloadXls(html, name) {
    const blob = new Blob(['\uFEFF' + html], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  window.pzExportShiftXls = function (id) {
    const s = state.shifts.find(x => x.id === id); if (!s) return;
    const t = shiftRows(s).map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('');
    downloadXls(`<html><head><meta charset="utf-8"></head><body><table border="1">${t}</table>

<!-- PEAKZONE GLOBAL NAVY + EMERALD THEME: same palette on desktop and mobile -->
<style id="pz-global-screenshot-theme-v1">
:root {
  --bg-main:#0f172a !important;
  --bg-sidebar:#0f172a !important;
  --bg-card:#40516a !important;
  --border-color:#334155 !important;
  --accent-lime:#10a582 !important;
  --accent-emerald:#10a582 !important;
  --accent-cyan:#22d3ee !important;
  color-scheme:dark;
}
html, body { background:#0f172a !important; color:#e2e8f0 !important; }
.pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
.pz-btn-lime, .pz-btn-lime:hover {
  background:#109f7d !important; color:#f0fdfa !important; border-color:#20b99a !important;
}
.pz-btn-sub { background:#40516a !important; border-color:#334155 !important; color:#e2e8f0 !important; }
.pz-nav-item.active { background:rgba(16,165,130,.16) !important; border-color:rgba(16,185,150,.42) !important; color:#6ee7c2 !important; }
/* Main Tailwind surface colors: keep all sections on the same dark navy palette. */
[class~="bg-slate-950"], [class~="bg-gray-950"], [class~="bg-zinc-950"], [class~="bg-neutral-950"] { background-color:#0f172a !important; }
[class~="bg-slate-900"], [class~="bg-gray-900"], [class~="bg-zinc-900"], [class~="bg-neutral-900"] { background-color:#40516a !important; }
[class~="bg-slate-800"], [class~="bg-gray-800"], [class~="bg-zinc-800"], [class~="bg-neutral-800"] { background-color:#223149 !important; }
[class~="border-slate-800"], [class~="border-slate-700"], [class~="border-gray-800"], [class~="border-gray-700"] { border-color:#334155 !important; }
/* Common lime/emerald action buttons become the emerald green shown in the reference. */
button[class*="bg-lime-"], button[class*="bg-emerald-"], a[class*="bg-lime-"], a[class*="bg-emerald-"] { background-color:#109f7d !important; color:#f0fdfa !important; }
/* Restore dark guest settings panel; remove the old white-only contrast patch. */
#guestConfigSection { background:#40516a !important; color:#e2e8f0 !important; border-color:#334155 !important; }
#guestConfigSection h3, #guestConfigSection label, #guestConfigSection label span,
#guestConfigSection .grid + div, #guestConfigSection .grid + div div,
#guestConfigSection .grid + div span, #guestConfigSection .space-y-2 > div > span { color:#cbd5e1 !important; }
#guestConfigSection .grid, #guestConfigSection .grid + div, #guestConfigSection #activeGuestSessionsList { background:#172438 !important; border-color:#334155 !important; }
#guestConfigSection input[type="number"] { background:#0b1220 !important; color:#e2e8f0 !important; border-color:#475569 !important; }
#guestConfigSection button[onclick="saveGuestConfig()"] { background:#109f7d !important; color:#fff !important; border-color:#20b99a !important; }
/* Dark navy leaderboard and activity cards on both desktop and mobile. */
#rankBody > *, #lbNhBody > *, #lbPerfMobileList > *, #lbNhMobileList > * {
  background:#40516a !important; background-image:none !important;
  color:#e2e8f0 !important; border-color:#334155 !important;
  box-shadow:0 5px 14px rgba(0,0,0,.14) !important;
}
#rankBody *, #lbNhBody *, #lbPerfMobileList *, #lbNhMobileList * { text-shadow:none !important; }
#rankBody .text-slate-400, #rankBody .text-slate-500, #lbNhBody .text-slate-400,
#lbNhBody .text-slate-500, #lbPerfMobileList .text-slate-400,
#lbPerfMobileList .text-slate-500, #lbNhMobileList .text-slate-400,
#lbNhMobileList .text-slate-500 { color:#94a3b8 !important; }
/* Ensure the palette is identical at every viewport width. */
@media (max-width:767px) {
  html, body { background:#0f172a !important; }
  .pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
}
</style>

</body></html>`, 'chot-ca-' + dayKeyOf(s.ts || Date.now()) + '.xls');
  };
  window.pzExportAllShiftsXls = function () {
    if (guardAdmin()) return;
    const head = ['Thời điểm', 'Doanh thu', 'Vé+nước', 'Đặt sân', 'Thành viên', 'Đã thu', 'Chuyển khoản', 'Tiền mặt', 'Chưa xác định', 'Chi phí', 'Doanh thu thuần', 'Tiền mặt hệ thống', 'Kiểm đếm', 'Chênh lệch', 'Khóa', 'Ghi chú'];
    const rows = state.shifts.map(s => { const x = s.src || {}; return [s.time, s.revenue, x.room ?? s.revenue, x.booking ?? 0, x.membership ?? 0, s.collected, s.transfer ?? '', s.cashIn ?? '', s.unclassified ?? '', s.expenses ?? 0, s.net ?? '', s.cashExpected ?? '', s.cashCounted ?? '', s.cashDiff ?? '', s.locked ? 'Khóa' : '', s.note || '']; });
    const t = [head, ...rows].map((r, i) => `<tr>${r.map(v => i ? `<td>${esc(v)}</td>` : `<th>${esc(v)}</th>`).join('')}</tr>`).join('');
    downloadXls(`<html><head><meta charset="utf-8"></head><body><table border="1">${t}</table>

<!-- PEAKZONE GLOBAL NAVY + EMERALD THEME: same palette on desktop and mobile -->
<style id="pz-global-screenshot-theme-v1">
:root {
  --bg-main:#0f172a !important;
  --bg-sidebar:#0f172a !important;
  --bg-card:#40516a !important;
  --border-color:#334155 !important;
  --accent-lime:#10a582 !important;
  --accent-emerald:#10a582 !important;
  --accent-cyan:#22d3ee !important;
  color-scheme:dark;
}
html, body { background:#0f172a !important; color:#e2e8f0 !important; }
.pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
.pz-btn-lime, .pz-btn-lime:hover {
  background:#109f7d !important; color:#f0fdfa !important; border-color:#20b99a !important;
}
.pz-btn-sub { background:#40516a !important; border-color:#334155 !important; color:#e2e8f0 !important; }
.pz-nav-item.active { background:rgba(16,165,130,.16) !important; border-color:rgba(16,185,150,.42) !important; color:#6ee7c2 !important; }
/* Main Tailwind surface colors: keep all sections on the same dark navy palette. */
[class~="bg-slate-950"], [class~="bg-gray-950"], [class~="bg-zinc-950"], [class~="bg-neutral-950"] { background-color:#0f172a !important; }
[class~="bg-slate-900"], [class~="bg-gray-900"], [class~="bg-zinc-900"], [class~="bg-neutral-900"] { background-color:#40516a !important; }
[class~="bg-slate-800"], [class~="bg-gray-800"], [class~="bg-zinc-800"], [class~="bg-neutral-800"] { background-color:#223149 !important; }
[class~="border-slate-800"], [class~="border-slate-700"], [class~="border-gray-800"], [class~="border-gray-700"] { border-color:#334155 !important; }
/* Common lime/emerald action buttons become the emerald green shown in the reference. */
button[class*="bg-lime-"], button[class*="bg-emerald-"], a[class*="bg-lime-"], a[class*="bg-emerald-"] { background-color:#109f7d !important; color:#f0fdfa !important; }
/* Restore dark guest settings panel; remove the old white-only contrast patch. */
#guestConfigSection { background:#40516a !important; color:#e2e8f0 !important; border-color:#334155 !important; }
#guestConfigSection h3, #guestConfigSection label, #guestConfigSection label span,
#guestConfigSection .grid + div, #guestConfigSection .grid + div div,
#guestConfigSection .grid + div span, #guestConfigSection .space-y-2 > div > span { color:#cbd5e1 !important; }
#guestConfigSection .grid, #guestConfigSection .grid + div, #guestConfigSection #activeGuestSessionsList { background:#172438 !important; border-color:#334155 !important; }
#guestConfigSection input[type="number"] { background:#0b1220 !important; color:#e2e8f0 !important; border-color:#475569 !important; }
#guestConfigSection button[onclick="saveGuestConfig()"] { background:#109f7d !important; color:#fff !important; border-color:#20b99a !important; }
/* Dark navy leaderboard and activity cards on both desktop and mobile. */
#rankBody > *, #lbNhBody > *, #lbPerfMobileList > *, #lbNhMobileList > * {
  background:#40516a !important; background-image:none !important;
  color:#e2e8f0 !important; border-color:#334155 !important;
  box-shadow:0 5px 14px rgba(0,0,0,.14) !important;
}
#rankBody *, #lbNhBody *, #lbPerfMobileList *, #lbNhMobileList * { text-shadow:none !important; }
#rankBody .text-slate-400, #rankBody .text-slate-500, #lbNhBody .text-slate-400,
#lbNhBody .text-slate-500, #lbPerfMobileList .text-slate-400,
#lbPerfMobileList .text-slate-500, #lbNhMobileList .text-slate-400,
#lbNhMobileList .text-slate-500 { color:#94a3b8 !important; }
/* Ensure the palette is identical at every viewport width. */
@media (max-width:767px) {
  html, body { background:#0f172a !important; }
  .pz-card, .pz-sidebar { background-color:#40516a !important; border-color:#334155 !important; }
}
</style>

</body></html>`, 'lich-su-chot-ca-' + dayKeyOf(Date.now()) + '.xls');
  };

  // ---------- Báo cáo ----------
  const _origRenderReports = renderReports;
  renderReports = function () {
    _origRenderReports();
    if (isGuest()) return;
    const box = document.getElementById('reportCards'); if (!box) return;
    // thay bảng lịch sử chốt ca bằng bản nâng cấp
    const cards = [...box.querySelectorAll('h3')].filter(h => h.textContent.trim() === 'Lịch sử chốt ca');
    const c = calc();
    const th = t => `<th class="py-1.5 px-2 text-right">${t}</th>`;
    const rows = state.shifts.map(s => {
      const lock = s.locked ? '🔒' : '🔓';
      const diff = s.cashDiff;
      return `<tr><td class="py-1.5 px-2 whitespace-nowrap">${lock} ${esc(s.time)}${s.edited ? ' <span class="text-[10px] text-amber-300">(đã sửa)</span>' : ''}</td>
        <td class="py-1.5 px-2 text-right font-mono">${money(s.revenue)}</td><td class="py-1.5 px-2 text-right font-mono text-emerald-400">${money(s.collected)}</td>
        <td class="py-1.5 px-2 text-right font-mono text-[#22d3ee]">${s.transfer != null ? money(s.transfer) : '—'}</td>
        <td class="py-1.5 px-2 text-right font-mono text-slate-200">${s.cashIn != null ? money(s.cashIn) : '—'}</td>
        <td class="py-1.5 px-2 text-right font-mono text-amber-300">${s.unclassified != null ? money(s.unclassified) : '—'}</td>
        <td class="py-1.5 px-2 text-right font-mono text-rose-300">${s.expenses != null ? money(s.expenses) : '—'}</td>
        <td class="py-1.5 px-2 text-right font-mono text-[#2dd4bf]">${s.net != null ? money(s.net) : '—'}</td>
        <td class="py-1.5 px-2 text-right font-mono ${diff == null ? 'text-slate-500' : diff === 0 ? 'text-emerald-400' : 'text-amber-300'}">${diff == null ? '—' : (diff > 0 ? '+' : '') + money(diff)}</td>
        <td class="py-1.5 px-2 text-center whitespace-nowrap">
          <button onclick="pzPrintShift('${esc(s.id)}')" class="px-2 py-0.5 rounded bg-slate-700/60 text-slate-200 text-[10px] font-bold">In</button>
          <button onclick="pzExportShiftXls('${esc(s.id)}')" class="px-2 py-0.5 rounded bg-slate-700/60 text-slate-200 text-[10px] font-bold">Excel</button>
          <button onclick="pzToggleLock('${esc(s.id)}')" class="px-2 py-0.5 rounded bg-slate-700/60 text-slate-200 text-[10px] font-bold">${s.locked ? 'Mở khóa' : 'Khóa'}</button>
          <button onclick="editShift('${esc(s.id)}')" class="px-2 py-0.5 rounded bg-slate-700/60 text-slate-200 text-[10px] font-bold">Sửa</button>
          <button onclick="deleteShift('${esc(s.id)}')" class="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-bold">Xóa</button></td></tr>`;
    }).join('');
    const html = `<div class="pz-card p-4 md:col-span-3 overflow-x-auto"><div class="flex justify-between items-center mb-2 flex-wrap gap-2"><h3 class="font-bold text-white text-sm">Lịch sử chốt ca (khóa, đối soát, chi phí)</h3><button onclick="pzExportAllShiftsXls()" class="pz-btn-sub px-3 py-1.5 rounded-lg text-xs font-bold">📊 Xuất Excel</button></div>
      ${rows ? `<table class="w-full text-xs text-left min-w-[980px]"><thead class="text-slate-400 border-b border-[#40516a]"><tr><th class="py-1.5 px-2">Thời điểm</th>${th('Doanh thu')}${th('Đã thu')}${th('Chuyển khoản')}${th('Tiền mặt')}${th('Chưa rõ')}${th('Chi phí')}${th('Thuần')}${th('Chênh tiền mặt')}<th class="py-1.5 px-2 text-center">Thao tác</th></tr></thead><tbody class="divide-y divide-[#40516a]/60">${rows}</tbody></table>` : '<p class="text-xs text-slate-500">Chưa có ca nào được chốt.</p>'}</div>`;
    const sum = `<div class="pz-card p-4 md:col-span-3"><h3 class="font-bold text-white text-sm mb-2">Ca đang mở — tổng hợp mọi nguồn thu</h3><div class="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
      <div><p class="text-slate-400">Vé + nước</p><b class="text-white">${money(c.roomRevenue)}</b></div><div><p class="text-slate-400">Đặt sân (thu mới)</p><b class="text-white">${money(c.booking)}</b></div>
      <div><p class="text-slate-400">Thành viên (thu mới)</p><b class="text-white">${money(c.membership)}</b></div><div><p class="text-slate-400">Chi phí</p><b class="text-rose-300">${money(c.expenses)}</b></div>
      <div><p class="text-slate-400">Thuần (thu − chi)</p><b class="text-[#2dd4bf]">${money(c.collected - c.expenses)}</b></div>
      <div><p class="text-slate-400">Chuyển khoản vé/nước (đã xác nhận)</p><b class="text-[#22d3ee]">${money(c.roomOnline)}</b></div><div><p class="text-slate-400">Chưa phân loại (cần chủ sân xác nhận)</p><b class="text-amber-300">${money(Math.max(0,c.collected-c.roomOnline))}</b></div></div>
      <p class="text-[10px] text-slate-500 mt-2">Số chuyển khoản gồm cả đặt sân/thành viên được chốt chính xác khi bấm "Chốt ca".</p></div>`;
    if (cards[0]) cards[0].closest('.pz-card').outerHTML = html; else box.insertAdjacentHTML('beforeend', html);
    box.insertAdjacentHTML('afterbegin', sum);
  };

  // ---------- Giữ nguyên các trường mới khi chuẩn hóa ----------
  const _origNorm = normalizeState;
  normalizeState = function (raw) {
    const st = _origNorm(raw);
    (st.shifts || []).forEach(sh => {
      ['transfer', 'cashIn', 'unclassified', 'expenses', 'net', 'cashOpening', 'cashExpected', 'cashKept'].forEach(k => { if (sh[k] != null) sh[k] = num(sh[k]); });
      ['cashCounted', 'cashDiff'].forEach(k => { if (sh[k] != null) sh[k] = num(sh[k]); });
      sh.locked = !!sh.locked; sh.note = String(sh.note || '').slice(0, 200);
      if (!Array.isArray(sh.history)) sh.history = []; else sh.history = sh.history.slice(-30);
    });
    return st;
  };

  // Nút xuất Excel cạnh nút Chốt ca
  document.addEventListener('DOMContentLoaded', () => {});
})();
