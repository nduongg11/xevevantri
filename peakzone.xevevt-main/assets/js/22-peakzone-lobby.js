/* PeakZone: phòng điểm danh + hàng chờ tự động + cờ / chat / mic / video.
   Giữ slot nằm ở máy chủ (database/peakzone_lobby.sql). Ghép trận do máy chủ sân (đang mở trang) thực hiện. */
(function () {
  'use strict';
  const STORE = 'pz_lobby_v1';
  const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, ...(Array.isArray(window.PZ_TURN_SERVERS) ? window.PZ_TURN_SERVERS : [])]; // cấu hình TURN qua window.PZ_TURN_SERVERS để hỗ trợ NAT khó
  const dg = v => String(v || '').replace(/\D/g, '');
  const h = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = id => document.getElementById(id);
  const G = window.PZGames;
  const cache = {};                 // MÃ PHÒNG -> danh sách điểm danh
  let me = null;                    // { court, room, phone, sessionId, token, id, ready }
  let channel = null, tab = 'list', joining = false, blockedSession = '', sendingChat = false;
  let voiceRecorder = null, voiceCaptureStream = null, voiceChunks = [], voicePreview = null, voicePreviewUrl = '', voiceStartedAt = 0, voiceDurationMs = 0, voiceClientId = '', voiceUploadBusy = false, textClientId = '', textClientIdFor = '';
  let memberView = 'all', ownerView = 'all';
  let cursor = null, pulling = false, noServer = false;
  let muted = new Set();            // id người đang bị KHÓA MÕM trong phòng của tôi
  let ownerMute = { code: '', muted: new Set(), log: [] }, showLog = false;
  const RULES = `<div class="pzl-rules" style="border:1px solid #f59e0b;background:#451a03;color:#fef3c7;border-radius:10px;padding:10px 12px;margin:8px 0;font-size:13px;line-height:1.5;text-align:left"><b>QUY ĐỊNH PHÒNG ĐIỂM DANH</b><div>Yêu cầu tất cả anh chị em không tổ chức cá cược dưới mọi hình thức trong khuôn viên và các hoạt động của sân.</div></div>`;


  function roomTimeSlots(room) {
    const configured = Array.isArray(room?.timeSlots) ? room.timeSlots.filter(x => typeof x === 'string' && /^\d{2}:\d{2}\s*[-–]\s*\d{2}:\d{2}$/.test(x)).map(x => x.replace(/[–—]/g, '-').replace(/\s*-\s*/, ' - ').trim()) : [];
    if (configured.length) return [...new Set(configured)];
    const raw = String(room?.timeRange || '').trim();
    const m = raw.match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
    if (!m) return raw ? [raw] : ['Chưa cấu hình khung giờ'];
    const start = Number(m[1]) * 60 + Number(m[2]);
    let end = Number(m[3]) * 60 + Number(m[4]);
    if (end <= start) end += 24 * 60;
    const step = Math.max(30, Math.min(240, Number(room?.slotMinutes) || 120));
    const out = [];
    for (let t = start; t < end; t += step) {
      const e = Math.min(end, t + step);
      const fmt = n => `${String(Math.floor((n % 1440) / 60)).padStart(2,'0')}:${String(n % 60).padStart(2,'0')}`;
      out.push(`${fmt(t)} - ${fmt(e)}`);
    }
    return out.length ? out : [raw];
  }
  function renderMemberRows(list, room, view) {
    const row = e => `<div class="row"><span>${h(e.name)}${e.id === me?.id ? ' (bạn)' : ''}${muted.has(e.id) ? ' 🔇 Đã khóa' : ''}</span>${room ? statusText(e, room) : ''}</div>`;
    if (view === 'all') return list.map(row).join('') || '<p>Chưa có người điểm danh.</p>';
    const groups = new Map();
    list.forEach(e => (Array.isArray(e.time_slots) ? e.time_slots : []).forEach(slot => {
      if (!groups.has(slot)) groups.set(slot, []);
      groups.get(slot).push(e);
    }));
    const slots = roomTimeSlots(room);
    return slots.map(slot => {
      const people = groups.get(slot) || [];
      return `<section class="pzl-time-group"><h4>${h(slot)} <small>(${people.length} người)</small></h4>${people.map(row).join('') || '<p>Chưa có người đăng ký khung giờ này.</p>'}</section>`;
    }).join('') + [...groups.keys()].filter(k => !slots.includes(k)).map(slot => `<section class="pzl-time-group"><h4>${h(slot)} <small>(${groups.get(slot).length} người)</small></h4>${groups.get(slot).map(row).join('')}</section>`).join('');
  }
  function chooseTimeSlots(room, initial) {
    return new Promise(resolve => {
      const slots = roomTimeSlots(room);
      let modal = $('pzlTimeModal');
      if (!modal) {
        modal = document.createElement('div'); modal.id = 'pzlTimeModal';
        modal.style.cssText = 'position:fixed;inset:0;z-index:10060;background:#020617eF;display:flex;align-items:center;justify-content:center;padding:16px';
        document.body.appendChild(modal);
      }
      const selected = new Set((Array.isArray(initial) ? initial : []).filter(x => slots.includes(x)));
      modal.innerHTML = `<div style="width:min(100%,440px);max-height:85vh;overflow:auto;background:#142238;border:1px solid #475569;border-radius:16px;padding:18px;color:#fff"><h3 style="font-weight:800;font-size:18px">🕒 Chọn khung giờ điểm danh</h3><p style="color:#cbd5e1;font-size:13px;margin:8px 0 12px">Bạn có thể tích một hoặc nhiều khung giờ trước khi xác nhận.</p><div id="pzlTimeChoices">${slots.map((s,i)=>`<label style="display:flex;gap:10px;align-items:center;padding:11px;border:1px solid #475569;border-radius:10px;margin:7px 0"><input type="checkbox" data-time-index="${i}" ${selected.has(s)?'checked':''} style="width:18px;height:18px;accent-color:#22d3ee"><b>${h(s)}</b></label>`).join('')}</div><p id="pzlTimeError" style="color:#fca5a5;font-size:12px;display:none">Vui lòng chọn ít nhất một khung giờ.</p><div style="display:flex;gap:8px;margin-top:14px"><button type="button" data-time-confirm style="flex:1;background:#0e7490">XÁC NHẬN ĐIỂM DANH</button></div></div>`;
      modal.onclick = ev => {
        if (ev.target === modal || ev.target.closest('[data-time-cancel]')) return;
        if (ev.target.closest('[data-time-confirm]')) {
          const picked = [...modal.querySelectorAll('input[data-time-index]:checked')].map(x => slots[Number(x.dataset.timeIndex)]);
          if (!picked.length) { modal.querySelector('#pzlTimeError').style.display = 'block'; return; }
          modal.remove(); resolve(picked);
        }
      };
    });
  }

  const rpc = async (fn, args) => {
    const { data, error } = await sbClient.rpc(fn, args);
    if (error) throw error;
    return data;
  };
  let warned = false, problem = '';
  const reason = e => /pz_lobby|could not find|does not exist|schema cache/i.test(String(e?.message || ''))
    ? 'Máy chủ chưa có đủ RPC cho sảnh và điểm danh theo giờ. Cần SQL26 và database/27_peakzone_multi_time_checkin.sql.'
    : 'Chưa kết nối được sảnh chờ: ' + String(e?.message || 'lỗi mạng');
  const fail = e => {
    problem = reason(e);
    console.warn('[PeakZone lobby]', e);
    if (!warned) { warned = true; toast(problem, 'error'); }
  };
  async function fetchList(court, code, auth) {
    // SQL lobby migration requires either a member token or a verified owner token.
    const args = { p_court: court, p_room: code };
    if (auth?.kind === 'member' && auth.token) args.p_token = auth.token;
    else if (auth?.kind === 'owner' && auth.token) args.p_owner = auth.token;
    else throw new Error('Thiếu token xác thực khi đọc danh sách sảnh.');
    const rows = await rpc('pz_lobby_list', args);
    if (rows?.status === 'unauthorized') throw new Error('Phiên đọc danh sách sảnh không hợp lệ hoặc đã hết hạn.');
    cache[String(code).toUpperCase()] = Array.isArray(rows) ? rows : [];
    const mine = cache[String(code).toUpperCase()].find(e => e.id === me?.id);
    if (mine && Array.isArray(mine.time_slots)) { me.timeSlots = mine.time_slots; keep(); }
    problem = ''; warned = false;
    return rows || [];
  }
  const entryOf = p => {
    const r = getRoom(p.roomId);
    return r && dg(p.phone) ? (cache[String(r.code).toUpperCase()] || []).find(e => dg(e.phone) === dg(p.phone)) : null;
  };

  /* ---------- Hàng chờ: chỉ người đã bấm BẮT ĐẦU XÉ VÉ ---------- */
  const eligible = p => { const e = entryOf(p); return e ? !!(e.ready && e.online) : !!(p.manualReady && !p.viaLobby); };
  const baseQueue = getSmartQueue;
  getSmartQueue = function (r) {
    const seen = new Set();
    return baseQueue(r).filter(p => {
      const k = dg(p.phone) || p.id;
      if (p.left || !eligible(p) || seen.has(k)) return false;
      seen.add(k); return true;
    });
  };

  /* ---------- Máy chủ sân: đồng bộ điểm danh -> VĐV, rồi ghép trận ---------- */
  function syncRoom(room, list) {
    let changed = false;
    const busy = busyPlayerIds();
    for (const e of list) {
      const phone = dg(e.phone);
      if (room.kicked && room.kicked[phone]) continue;
      let p = state.players.find(x => x.roomId === room.id && dg(x.phone) === phone);
      if (!e.ready) {
        if (p && p.viaLobby && p.lobbyReady) { p.lobbyReady = false; changed = true; }
        continue;
      }
      if (!p) {
        const old = state.players.find(x => dg(x.phone) === phone) || {};
        p = { id: 'p_lb_' + room.id + '_' + phone, roomId: room.id, name: e.name, phone, level: old.level || 'Trung Bình', group: old.group || '', gender: old.gender || 'U',
          won: 0, lost: 0, redeemed: 0, playedCount: 0, approved: true, ticketPaid: false, ticketPaidAmt: 0, lostPaid: 0, waterPaidAmt: 0, redeemHistory: [], lastFinishedAt: 0, viaLobby: true };
        if (old.dupr !== undefined) p.dupr = old.dupr;
        state.players.push(p); changed = true;
      } else if (!p.viaLobby || p.left) { p.viaLobby = true; p.left = false; delete p.manualReady; changed = true; }
      if (p.lobbyReady !== !!e.ready) {
        const wasReady = p.lobbyReady === true;
        p.lobbyReady = !!e.ready; changed = true;
        if (e.ready && !wasReady) window.pzOwnerReadyNotification?.(p.name || e.name, room.code);
      }
    }
    const here = new Set(list.map(e => dg(e.phone)));
    state.players.forEach(p => {
      if (p.roomId === room.id && p.viaLobby && !p.left && !here.has(dg(p.phone)) && !busy.has(p.id)) { p.left = true; changed = true; }
    });
    return changed;
  }
  function autoMatch(room) {
    for (let i = 0; i < 8 && room.autoDispatch; i++) {
      const court = freeCourtFor(room);
      if (!court || getSmartQueue(room).length < (isSinglesType(courtMatchType(room, court)) ? 2 : 4)) return;
      const n = state.matches.length;
      autoPairMatch(room.id, true);
      if (state.matches.length === n) return;
    }
  }
  async function ownerTick() {
    if (session?.role !== 'admin' || !remoteReady) return;
    const court = courtKey();
    const ownerToken = window.PZOwner?.token();
    if (!ownerToken) return; // Không đọc danh sách sảnh nếu chưa có phiên chủ sân hợp lệ.
    for (const code of (state.rooms || []).map(r => String(r.code))) {
      const list = await fetchList(court, code, { kind: 'owner', token: ownerToken });
      const room = state.rooms.find(r => String(r.code) === code);   // state có thể vừa được thay
      if (!room || session?.role !== 'admin') continue;
      let changed = syncRoom(room, list);
      if (room.lobbyAuto === undefined) { room.lobbyAuto = true; room.autoDispatch = true; changed = true; }
      if (changed) { saveState(); renderAll(); }
      autoMatch(room);
    }
    const shown = getRoom(selectedRoomId);
    if (shown) await loadMutes(String(shown.code).toUpperCase()).catch(e => console.warn('[PeakZone mute]', e));
    renderOwner();
  }
  function renderOwner() {
    const anchor = $('rdPlayersList'); if (!anchor) return;
    let box = $('pzlOwner');
    if (!box) { box = document.createElement('div'); box.id = 'pzlOwner'; box.className = 'pz-card p-4 mb-3 text-xs'; anchor.parentElement.before(box); }
    const r = getRoom(selectedRoomId);
    box.style.display = r && session?.role === 'admin' ? '' : 'none';
    if (!r || session?.role !== 'admin') return;
    const list = cache[String(r.code).toUpperCase()] || [];
    const phones = new Set(list.map(e => dg(e.phone)));
    const walkIns = state.players.filter(p => p.roomId === r.id && !p.left && p.approved !== false && !p.viaLobby && !phones.has(dg(p.phone)));
    const om = ownerMute.code === String(r.code).toUpperCase() ? ownerMute : { muted: new Set(), log: [] };
    const ownerRows = entries => entries.map(e => `<div class="flex justify-between py-1 text-slate-200"><span>${h(e.name)}${om.muted.has(e.id) ? ' <b style="color:#f87171">🔇 Đã khóa mõm</b>' : ''}</span><span>${statusText(e, r)} <button type="button" data-mute="${h(e.id)}" data-on="${om.muted.has(e.id) ? '' : '1'}" class="px-2 py-1 rounded font-bold ${om.muted.has(e.id) ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'}">${om.muted.has(e.id) ? 'MỞ KHÓA' : 'KHÓA MÕM'}</button></span></div>`).join('');
    let ownerDirectory = ownerRows(list);
    if (ownerView === 'time') {
      const groups = new Map(); list.forEach(e => (Array.isArray(e.time_slots) ? e.time_slots : []).forEach(slot => { if (!groups.has(slot)) groups.set(slot, []); groups.get(slot).push(e); }));
      const configuredSlots = roomTimeSlots(r);
      ownerDirectory = configuredSlots.map(slot => `<section class="pzl-time-group"><h4>${h(slot)} <small>(${(groups.get(slot)||[]).length} người)</small></h4>${ownerRows(groups.get(slot)||[]) || '<p>Chưa có người đăng ký.</p>'}</section>`).join('') + [...groups.keys()].filter(slot => !configuredSlots.includes(slot)).map(slot => `<section class="pzl-time-group"><h4>${h(slot)} <small>(${groups.get(slot).length} người)</small></h4>${ownerRows(groups.get(slot))}</section>`).join('');
    }
    box.innerHTML = RULES + (problem ? `<p class="mb-2 font-bold" style="color:#fbbf24">${h(problem)}</p>` : '') + `<p class="font-bold text-sm text-white mb-2">⏳ Sảnh chờ: ${list.length + walkIns.length}/${h(r.maxSlots)} • ${getSmartQueue(r).length} trong hàng chờ</p><div class="pzl-view"><button type="button" data-owner-view="all" class="${ownerView==='all'?'on':''}">👥 Tất cả</button><button type="button" data-owner-view="time" class="${ownerView==='time'?'on':''}">🕒 Theo khung giờ</button></div>`
      + ownerDirectory
      + walkIns.map(p => `<div class="flex justify-between items-center py-1 text-slate-200"><span>${h(p.name)} <span class="text-slate-500">(thêm tay)</span></span><button type="button" data-walk="${h(p.id)}" class="px-2 py-1 rounded font-bold ${p.manualReady ? 'bg-emerald-500/20 text-emerald-300' : 'pz-btn-sub'}">${p.manualReady ? '✓ Đang chờ ghép' : 'Sẵn sàng hộ'}</button></div>`).join('')
      + `<button type="button" data-log="1" class="mt-2 px-2 py-1 rounded font-bold pz-btn-sub">Lịch sử khóa mõm</button>`
      + (showLog ? om.log.map(l => `<div class="py-1 text-slate-300">${h(new Date(l.at).toLocaleString('vi-VN'))} • ${l.action === 'khoa' ? 'KHÓA' : 'MỞ KHÓA'} • ${h(l.name)} (${h(l.phone)})</div>`).join('') || '<p class="text-slate-400">Chưa có dữ liệu (cần nhập mã quản lý).</p>' : '');
    box.onclick = ev => {
      const d = ev.target.dataset;
      if (d.ownerView) { ownerView = d.ownerView; return renderOwner(); }
      if (d.mute) return setMute(String(r.code).toUpperCase(), d.mute, !!d.on, ev.target);
      if (d.log) return toggleLog(String(r.code).toUpperCase());
      const id = d.walk; if (!id) return;
      const p = getPlayer(id); if (!p) return;
      p.manualReady = !p.manualReady; saveState(); renderAll();
    };
  }
  async function loadMutes(code) {
    const O = window.PZOwner; if (!O?.token()) return;
    const res = await O.call('pz_mute_state', { p_owner: O.token(), p_room: code });
    if (res.status === 'ok') ownerMute = { code, muted: new Set(res.muted), log: res.log };
  }
  async function setMute(code, id, on, button) {
    const O = window.PZOwner, t = await O.login();
    if (t === 'absent') return toast('Máy chủ chưa chạy file SQL 21.', 'error');
    if (!t) return;
    button.disabled = true; button.textContent = 'Đang xử lý…';
    try {
      const res = await O.call('pz_mute_set', { p_owner: t, p_room: code, p_member: id, p_muted: on });
      if (res.status === 'ok') toast(on ? 'Đã khóa chat và video.' : 'Đã mở khóa.', 'success');
      else toast(res.status === 'gone' ? 'Người này đã rời phòng.' : 'Không có quyền, hãy nhập lại mã.', 'error');
      await loadMutes(code);
    } catch (e) { toast('Thao tác thất bại: ' + (e?.message || 'lỗi mạng'), 'error'); }
    renderOwner();
  }
  async function toggleLog(code) {
    if (!showLog && !(await window.PZOwner.login())) return;
    showLog = !showLog;
    try { await loadMutes(code); } catch (e) { fail(e); }
    renderOwner();
  }
  function statusText(e, room) {
    const playing = state.players.some(p => p.roomId === room.id && dg(p.phone) === dg(e.phone) && busyPlayerIds().has(p.id));
    const [t, c] = !e.online ? ['Mất kết nối, đang giữ slot', '#fbbf24'] : playing ? ['Đang đánh', '#38bdf8'] : e.ready ? ['Trong hàng chờ', '#4ade80'] : ['Đã điểm danh', '#94a3b8'];
    return `<span style="color:${c};font-weight:700">${t}</span>`;
  }
  const baseDetail = renderRoomDetail;
  renderRoomDetail = function () { const out = baseDetail.apply(this, arguments); renderOwner(); return out; };

  // Sổ đăng ký thủ công: không tính người đã thoát, nhưng tính người đang điểm danh.
  window.pzLobbyUsed = function (roomId) {
    const r = getRoom(roomId); if (!r) return 0;
    const list = cache[String(r.code).toUpperCase()] || [];
    const phones = new Set(list.map(e => dg(e.phone)));
    return list.length + state.players.filter(p => p.roomId === roomId && !p.left && !p.viaLobby && !phones.has(dg(p.phone))).length;
  };

  /* ---------- Khách: vào phòng = điểm danh ---------- */
  const saved = () => { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } };
  const keep = () => { try { me ? localStorage.setItem(STORE, JSON.stringify(me)) : localStorage.removeItem(STORE); } catch (e) {} };
  const isMine = (m, s) => m && !!s?.sessionId && m.sessionId === s.sessionId && m.court === s.courtCode && m.room === s.roomCode && m.phone === dg(s.phone);
  const REFUSED = { full: 'Phòng đã đủ slot, chưa thể điểm danh.', locked: 'Phòng đang khóa, không nhận thêm khách.', kicked: 'Bạn đã bị chủ sân mời ra khỏi phòng này.', no_room: 'Không tìm thấy phòng.', bad_phone: 'Số điện thoại không hợp lệ.' };

  async function join() {
    const s = session;
    if (joining || s.role !== 'guest' || !s.roomCode || !s.courtCode || !sbClient) return;
    const key = s.sessionId + '|' + s.roomCode;
    if (blockedSession === key) return;
    joining = true;
    try {
      const room = (state.rooms || []).find(r => String(r.code || '').toUpperCase() === String(s.roomCode).toUpperCase());
      if (!room) { toast('Không tìm thấy cấu hình khung giờ của phòng.', 'error'); return; }
      const old = saved();
      if (isMine(old, s)) {
        const p = await rpc('pz_lobby_ping', { p_token: old.token });
        if (p.status === 'ok') {
          const allowed = roomTimeSlots(room);
          let selected = Array.isArray(old.timeSlots) ? old.timeSlots.filter(x => allowed.includes(x)) : null;
          if (!selected || !selected.length) selected = await chooseTimeSlots(room, null);
          if (!selected) return;
          const upd = await rpc('pz_lobby_set_time_slots', { p_token: old.token, p_time_slots: selected });
          if (upd.status !== 'ok') throw new Error('Không lưu được khung giờ điểm danh.');
          me = Object.assign(old, { ready: p.ready, timeSlots: selected }); keep(); return await enter();
        }
      }
      const selected = await chooseTimeSlots(room, old?.timeSlots);
      if (!selected) return;
      const res = await rpc('pz_lobby_join', { p_court: s.courtCode, p_room: s.roomCode, p_phone: dg(s.phone), p_name: s.name || '', p_session_id: s.sessionId, p_time_slots: selected });
      if (res.status !== 'ok') {
        blockedSession = key; toast(REFUSED[res.status] || 'Không điểm danh được.', 'error');
        clearPersistentGuestSession(); logout(true); return;
      }
      me = { court: s.courtCode, room: s.roomCode, phone: dg(s.phone), sessionId: s.sessionId, token: res.token, id: res.id, ready: res.ready, timeSlots: selected };
      keep(); await enter();
    } catch (e) { fail(e); } finally { joining = false; }
  }
  async function enter() {
    build(); $('pzl').hidden = false;
    cursor = null;
    connect();
    await refresh();
    await pull();
  }
  async function refresh() {
    if (!me) return;
    await fetchList(me.court, me.room, { kind: 'member', token: me.token });
    renderPanel();
  }
  function drop(tellServer) {
    if (!me) return;
    const token = me.token;
    hangUp();
    if (voiceRecorder) { voiceRecorder.onstop = null; voiceRecorder.ondataavailable = null; try { if (voiceRecorder.state !== 'inactive') voiceRecorder.stop(); } catch (e) {} voiceRecorder = null; }
    voiceCaptureStream?.getTracks().forEach(t => t.stop()); voiceCaptureStream = null;
    if (tellServer) rpc('pz_lobby_leave', { p_token: token }).catch(fail);
    if (channel) { sbClient.removeChannel(channel); channel = null; }
    me = null; keep(); chats.forEach(m => { if (m.url) URL.revokeObjectURL(m.url); }); chats.length = 0; if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = ''; voicePreview = null; voiceClientId = ''; textClientId = ''; textClientIdFor = ''; cursor = null; muted = new Set(); game = null; invite = null;
    if ($('pzl')) $('pzl').hidden = true;
  }
  async function guestTick() {
    if (!me) return join();
    if (!isMine(me, session)) return drop(true);
    const p = await rpc('pz_lobby_ping', { p_token: me.token });
    if (p.status === 'kicked') { drop(false); toast(REFUSED.kicked, 'error'); clearPersistentGuestSession(); logout(true); return; }
    if (p.status === 'gone') {      // hết hạn giữ slot, hoặc SĐT này vừa vào từ thiết bị khác
      const other = (await fetchList(me.court, me.room, { kind: 'member', token: me.token })).some(e => dg(e.phone) === me.phone && e.online);
      drop(false);
      if (other) { toast('SĐT này đang điểm danh trên thiết bị khác.', 'error'); clearPersistentGuestSession(); logout(true); }
      return;
    }
    me.ready = p.ready;
    await refresh();
  }
  async function editMyTimeSlots() {
    if (!me) return;
    const room = (state.rooms || []).find(r => String(r.code || '').toUpperCase() === me.room);
    const selected = await chooseTimeSlots(room, me.timeSlots);
    if (!selected) return;
    try {
      const res = await rpc('pz_lobby_set_time_slots', { p_token: me.token, p_time_slots: selected });
      if (res.status !== 'ok') throw new Error('Không lưu được khung giờ.');
      me.timeSlots = selected; keep(); await refresh();
      toast('Đã cập nhật khung giờ điểm danh.', 'success');
    } catch (e) { toast('Không cập nhật được khung giờ: ' + (e?.message || 'lỗi máy chủ'), 'error'); }
  }
  async function setReady(on) {
    try {
      const r = await rpc('pz_lobby_ready', { p_token: me.token, p_ready: on });
      if (r.status === 'ok') { me.ready = on; keep(); await refresh(); } else await guestTick();
    } catch (e) { fail(e); }
  }
  async function leave() {
    await refreshBeforeGuestWrite();         // lấy trạng thái trận mới nhất trước khi cho thoát
    const room = state.rooms.find(r => String(r.code).toUpperCase() === me.room);
    const p = room && state.players.find(x => x.roomId === room.id && !x.left && dg(x.phone) === me.phone);
    if (p) { $('pzl').hidden = true; return window.vtLeave(); }   // có vé/nợ: dùng luồng thoát phòng sẵn có
    if (!confirm('Thoát phòng và nhường slot?')) return;
    drop(true); clearPersistentGuestSession(); logout(true);
  }
  const baseLeave = window.vtLeave;
  if (baseLeave) {
    window.vtLeave = async function () {
      await baseLeave.apply(this, arguments);
      if (me && state.players.some(p => p.left && dg(p.phone) === me.phone)) {
        blockedSession = session.sessionId + '|' + session.roomCode;   // đừng tự điểm danh lại khi bảng tổng kết còn mở
        drop(true);
      }
    };
    finishMyXeveSession = window.vtLeave;
  }
  const baseLogout = logout;
  logout = function () { drop(true); blockedSession = ''; return baseLogout.apply(this, arguments); };

  /* ---------- Kênh trực tiếp của phòng ---------- */
  function connect() {
    if (channel) sbClient.removeChannel(channel);
    channel = sbClient.channel(`pz-room:${me.court}:${me.room}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'g' }, ({ payload }) => onGame(payload))
      .subscribe(status => { if (status === 'SUBSCRIBED' && game) send('g', { type: 'sync', to: game.foe, gid: game.gid, kind: game.kind, moves: game.moves, foeWhite: !game.white }); });
  }
  const myName = () => (cache[me.room] || []).find(e => e.id === me.id)?.name || session.name || 'Khách';
  const send = (event, payload) => channel && channel.send({ type: 'broadcast', event, payload: Object.assign({ from: me.id, name: myName() }, payload) });
  async function post(event, payload) {
    const res = await rpc('pz_room_send', { p_token: me.token, p_event: event, p_payload: payload });
    if (res.status === 'muted') { toast('Bạn đang bị KHÓA MÕM, không gửi được tin nhắn.', 'error'); await pull(); }
    return res.status === 'ok';
  }
  const signal = payload => (me ? post('rtc', payload).catch(fail) : Promise.resolve());
  async function pull() {
    if (!me || pulling || noServer) return;
    pulling = true;
    const mine = me.token;
    try {
      const res = await rpc('pz_room_pull', { p_token: mine, p_after: cursor });
      if (!me || me.token !== mine || res.status !== 'ok') return;
      const history = cursor === null;
      cursor = res.cursor;
      applyMuted(res.muted);          // áp khóa trước khi xử lý tín hiệu video
      if (history) chats.length = 0;
      for (const ev of res.events) {
        if (ev.event === 'chat') addChat({ ...ev.payload, type: 'text' });
        else if (ev.event === 'voice') await receiveVoice(ev.payload).catch(e => { console.warn('[PeakZone voice]', e); toast('Không tải được tin nhắn thoại.', 'error'); });
        else await onRtc(ev.payload).catch(e => console.warn('[PeakZone call]', e));
      }
      if (history) renderChat();
    } catch (e) {
      if (/could not find|does not exist|schema cache/i.test(String(e?.message || ''))) { noServer = true; toast('Chưa cài đủ RPC lobby/chat: chủ sân cần kiểm tra SQL21, SQL26 và SQL27.', 'error'); }
      else console.warn('[PeakZone lobby]', e);
    } finally { pulling = false; }
  }
  const imMuted = () => !!me && muted.has(me.id);
  function applyMuted(ids) {
    const was = imMuted();
    muted = new Set(ids);
    const now = imMuted();
    if (was !== now) {
      stream?.getVideoTracks().forEach(t => { t.enabled = !now; });
      toast(now ? 'Chủ sân đã KHÓA MÕM bạn: tạm khóa chat và video.' : 'Bạn đã được mở khóa chat và video.', now ? 'error' : 'success');
      renderCall();
    }
    const input = $('pzlText'), btn = $('pzlSend');
    if (input) { input.disabled = btn.disabled = now; input.placeholder = now ? '🔇 Bạn đang bị khóa chat' : 'Nhắn cả phòng…'; }
    if ($('pzlRecord')) $('pzlRecord').disabled = now;
    if ($('pzlVoiceSend')) $('pzlVoiceSend').disabled = now || voiceUploadBusy;
    document.querySelectorAll('#pzlVideos figure').forEach(paint);
  }
  // Máy người xem tự bỏ hình của người bị khóa (giữ tiếng), kể cả khi máy người đó vẫn gửi.
  function paint(el) {
    const id = el.id.slice('pzlVid-'.length), v = el.querySelector('video'), blocked = muted.has(id === 'me' ? me?.id : id);
    const src = !el.media ? null : blocked ? (el.media.getAudioTracks().length ? new MediaStream(el.media.getAudioTracks()) : null) : el.media;
    if (el.shown !== blocked || el.source !== el.media) {
      el.shown = blocked; el.source = el.media; v.srcObject = src;
      if (src) v.play().catch(() => { v.controls = true; });
    }
    el.querySelector('figcaption').textContent = el.label + (blocked ? ' • 🔇 video đã khóa' : '');
  }
  const member = id => me && (cache[me.room] || []).find(e => e.id === id);

  /* ---------- Chat chữ + tin nhắn thoại ---------- */
  const chats = [];
  function addChat(m) {
    const id = String(m.voice_id || m.client_id || m.id || '');
    if (id && chats.some(x => String(x.voice_id || x.id || '') === id)) return;
    chats.push({ type: m.type || 'text', name: String(m.name || '').slice(0, 60), text: String(m.text || '').slice(0, 500), from: m.from, voice_id: m.voice_id, url: m.url || '', duration_ms: Number(m.duration_ms || 0), file_name: m.file_name || '' });
    if (chats.length > 200) { const old = chats.shift(); if (old.url) URL.revokeObjectURL(old.url); }
    renderChat();
    if (tab !== 'chat') $('pzlTab-chat')?.classList.add('new');
  }
  function durationLabel(ms) {
    const sec = Math.max(0, Math.floor(Number(ms || 0) / 1000));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  }
  function renderChat() {
    const box = $('pzlLog'); if (!box || !me) return;
    box.innerHTML = chats.map(m => m.type === 'voice'
      ? `<div class="msg ${m.from === me.id ? 'mine' : ''}"><b>${h(m.name)}</b><div class="voice-msg"><span>🎙️ Tin nhắn thoại • ${durationLabel(m.duration_ms)}</span><audio controls preload="none" src="${h(m.url)}"></audio></div></div>`
      : `<p class="${m.from === me.id ? 'mine' : ''}"><b>${h(m.name)}</b> ${h(m.text)}</p>`).join('') || '<p>Chưa có tin nhắn.</p>';
    box.scrollTop = box.scrollHeight;
  }
  function blobPartBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(reader.error || new Error('Không đọc được dữ liệu ghi âm.'));
      reader.readAsDataURL(blob);
    });
  }
  async function receiveVoice(meta) {
    if (!me || !meta?.voice_id || chats.some(x => x.voice_id === meta.voice_id)) return;
    const parts = [];
    for (let i = 0; i < Number(meta.chunk_count || 0); i++) {
      const r = await rpc('pz_room_voice_get_chunk', { p_token: me.token, p_voice_id: meta.voice_id, p_chunk_index: i });
      if (r.status !== 'ok' || !r.data) throw new Error('Thiếu dữ liệu âm thanh.');
      const raw = atob(String(r.data).replace(/\s/g, '')), bytes = new Uint8Array(raw.length);
      for (let j = 0; j < raw.length; j++) bytes[j] = raw.charCodeAt(j);
      parts.push(bytes);
    }
    const blob = new Blob(parts, { type: meta.mime_type || 'audio/webm' });
    addChat({ ...meta, type: 'voice', url: URL.createObjectURL(blob) });
  }
  async function startVoiceRecording() {
    if (!me || imMuted()) return;
    if (voicePreview || voiceUploadBusy) return toast('Gửi hoặc hủy bản ghi hiện tại trước khi ghi âm tin mới.', 'info');
    voiceClientId = '';
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('Trình duyệt chưa hỗ trợ ghi âm. Hãy dùng Chrome/Safari bản mới và HTTPS.', 'error');
    try {
      voiceCaptureStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceChunks = []; voiceStartedAt = Date.now();
      const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(x => MediaRecorder.isTypeSupported?.(x));
      voiceRecorder = new MediaRecorder(voiceCaptureStream, mime ? { mimeType: mime } : undefined);
      voiceRecorder.ondataavailable = e => { if (e.data?.size) voiceChunks.push(e.data); };
      voiceRecorder.onstop = () => {
        voiceCaptureStream?.getTracks().forEach(t => t.stop()); voiceCaptureStream = null;
        voiceDurationMs = Math.max(0, Date.now() - voiceStartedAt);
        voiceClientId = voiceClientId || (crypto.randomUUID ? crypto.randomUUID() : 'voice_' + Date.now() + '_' + Math.random().toString(36).slice(2));
        voicePreview = new Blob(voiceChunks, { type: voiceRecorder?.mimeType || 'audio/webm' });
        if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
        voicePreviewUrl = URL.createObjectURL(voicePreview);
        const preview = $('pzlVoicePreview'), audio = $('pzlVoiceAudio');
        if (audio) audio.src = voicePreviewUrl;
        if (preview) preview.hidden = false;
        if ($('pzlRecord')) $('pzlRecord').textContent = '🎙️ Ghi âm';
        if ($('pzlVoiceDuration')) $('pzlVoiceDuration').textContent = durationLabel(voiceDurationMs);
        voiceRecorder = null;
      };
      voiceRecorder.start(1000); // không đặt bộ đếm hoặc giới hạn thời lượng; người dùng tự dừng.
      if ($('pzlRecord')) $('pzlRecord').textContent = '⏹ Dừng ghi âm';
      toast('Đang ghi âm. Bấm Dừng ghi âm khi bạn nói xong.', 'info');
    } catch (e) { voiceCaptureStream?.getTracks().forEach(t => t.stop()); voiceCaptureStream = null; toast('Không mở được micro. Hãy cấp quyền cho trang.', 'error'); }
  }
  function stopVoiceRecording() {
    if (voiceRecorder && voiceRecorder.state !== 'inactive') voiceRecorder.stop();
  }
  async function uploadVoiceMessage() {
    if (!me || !voicePreview || voiceUploadBusy) return;
    if (voicePreview.size > 104857600) return toast('File ghi âm vượt giới hạn dung lượng 100 MB. Hãy giảm chất lượng hoặc chia thành các tin nhắn riêng.', 'error');
    voiceUploadBusy = true;
    const sendBtn = $('pzlVoiceSend'); if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = 'Đang gửi…'; }
    try {
      const mime = voicePreview.type || 'audio/webm';
      const init = await rpc('pz_room_voice_init', { p_token: me.token, p_total_bytes: voicePreview.size, p_mime_type: mime, p_file_name: 'voice-note', p_client_id: voiceClientId });
      if (init.status === 'already_sent') { if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = ''; voicePreview = null; voiceClientId = ''; if ($('pzlVoicePreview')) $('pzlVoicePreview').hidden = true; if ($('pzlVoiceAudio')) $('pzlVoiceAudio').removeAttribute('src'); toast('Tin nhắn thoại này đã được gửi trước đó.', 'success'); await pull(); return; }
      if (init.status !== 'ok') throw new Error(init.status === 'muted' ? 'Bạn đang bị khóa chat.' : init.status === 'too_large' ? 'File vượt giới hạn 100 MB.' : 'Không tạo được tin nhắn thoại.');
      const chunkSize = Number(init.chunk_size || 262144), count = Number(init.chunk_count || 0);
      for (let i = 0; i < count; i++) {
        const part = voicePreview.slice(i * chunkSize, Math.min(voicePreview.size, (i + 1) * chunkSize));
        const data = await blobPartBase64(part);
        const saved = await rpc('pz_room_voice_chunk', { p_token: me.token, p_voice_id: init.voice_id, p_chunk_index: i, p_data: data });
        if (saved.status !== 'ok') throw new Error('Tải lên tin nhắn thoại bị gián đoạn ở phần ' + (i + 1) + '.');
      }
      const done = await rpc('pz_room_voice_finish', { p_token: me.token, p_voice_id: init.voice_id, p_duration_ms: voiceDurationMs });
      if (done.status !== 'ok') throw new Error(done.status === 'muted' ? 'Bạn đang bị khóa chat.' : 'Chưa hoàn tất lưu tin nhắn thoại.');
      if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl);
      voicePreviewUrl = ''; voicePreview = null; voiceClientId = '';
      if ($('pzlVoicePreview')) $('pzlVoicePreview').hidden = true;
      if ($('pzlVoiceAudio')) $('pzlVoiceAudio').removeAttribute('src');
      toast('Đã gửi tin nhắn thoại.', 'success'); await pull();
    } catch (e) { toast(e?.message || 'Không gửi được tin nhắn thoại.', 'error'); }
    finally { voiceUploadBusy = false; if ($('pzlVoiceSend')) { $('pzlVoiceSend').disabled = false; $('pzlVoiceSend').textContent = 'Gửi voice'; } }
  }
  /* ---------- Cờ vua / cờ tướng ---------- */
  let game = null, invite = null, pick = -1;
  const GLYPH = {
    chess: { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟' },
    xiangqi: { K: '帥', A: '仕', E: '相', H: '傌', R: '俥', C: '炮', P: '兵', k: '將', a: '士', e: '象', h: '馬', r: '車', c: '砲', p: '卒' }
  };
  const KIND = { chess: 'Cờ vua', xiangqi: 'Cờ tướng' };
  const newGame = (kind, gid, foe, foeName, white) => ({ kind, gid, foe, foeName, white, moves: [], s: G[kind].start(), over: null });
  function play(mv) {                          // chỉ nhận nước đi hợp lệ
    const g = G[game.kind];
    const m = !game.over && g.legal(game.s).find(x => x.from === mv.from && x.to === mv.to && (x.promo || '') === (mv.promo || ''));
    if (!m) return false;
    game.s = g.apply(game.s, m);
    game.moves.push({ from: m.from, to: m.to, promo: m.promo });
    game.over = g.result(game.s);
    pick = -1; return true;
  }
  function onGame(m) {
    if (!me || m.to !== me.id) return;
    if (m.type === 'invite' && G[m.kind]) {
      if (game && !game.over) return send('g', { type: 'decline', to: m.from, gid: m.gid });
      invite = m; toast(`${m.name} mời bạn chơi ${KIND[m.kind]}`, 'success'); playBeep();
    } else if (m.type === 'accept' && game && game.gid === m.gid) game.waiting = false;
    else if (m.type === 'decline' && game && game.gid === m.gid) { game = null; toast(`${m.name} đang bận hoặc từ chối.`, 'info'); }
    else if (m.type === 'move' && game && game.gid === m.gid && m.from === game.foe) { if (m.n !== game.moves.length || !play(m.move)) send('g', { type: 'sync', to: game.foe, gid: game.gid, kind: game.kind, moves: game.moves, foeWhite: !game.white }); }
    else if (m.type === 'resign' && game && game.gid === m.gid) game.over = { winner: game.white ? 'w' : 'b', why: 'Đối thủ xin thua' };
    else if (m.type === 'sync' && G[m.kind]) {
      if (!game || (game.over && game.gid !== m.gid)) game = newGame(m.kind, m.gid, m.from, m.name, !!m.foeWhite);
      if (game.gid !== m.gid) return;
      game.waiting = false;
      if (m.moves.length > game.moves.length) m.moves.slice(game.moves.length).forEach(play);
      else if (m.moves.length < game.moves.length) send('g', { type: 'sync', to: m.from, gid: game.gid, kind: game.kind, moves: game.moves, foeWhite: !game.white });
    }
    renderGames();
  }
  function gameClick(el) {
    const d = el.dataset;
    if (d.invite) {
      const foe = member(d.invite); if (!foe) return;
      game = newGame(tab, me.id + '-' + Date.now(), foe.id, foe.name, true); game.waiting = true;
      send('g', { type: 'invite', to: foe.id, gid: game.gid, kind: tab });
    } else if (d.answer && invite) {
      if (d.answer === 'yes') {
        game = newGame(invite.kind, invite.gid, invite.from, invite.name, false);
        send('g', { type: 'accept', to: invite.from, gid: invite.gid });
        show(invite.kind);
      } else send('g', { type: 'decline', to: invite.from, gid: invite.gid });
      invite = null;
    } else if (d.quit) {
      if (!game.over && !confirm('Xin thua / hủy ván này?')) return;
      if (!game.over) send('g', { type: 'resign', to: game.foe, gid: game.gid });
      game = null;
    } else if (d.sq !== undefined && game && !game.over && !game.waiting) {
      const sq = +d.sq, mine = game.white ? 'w' : 'b';
      if (game.s.turn !== mine) return;
      if (G[game.kind].side(game.s.b[sq]) === mine) pick = sq;
      else if (pick >= 0) {
        const moves = G[game.kind].legal(game.s).filter(x => x.from === pick && x.to === sq);
        if (!moves.length) return;
        const mv = { from: pick, to: sq };
        if (moves[0].promo) {
          const c = (prompt('Phong cấp: q = Hậu, r = Xe, b = Tượng, n = Mã', 'q') || 'q').toLowerCase();
          mv.promo = 'qrbn'.includes(c[0]) ? c[0] : 'q';
        }
        const n = game.moves.length;
        if (play(mv)) send('g', { type: 'move', to: game.foe, gid: game.gid, n, move: mv });
      }
    }
    renderGames();
  }
  function renderGames() {
    if (!me) return;
    const inv = $('pzlInvite');
    inv.innerHTML = invite ? `<div class="bar">${h(invite.name)} mời chơi ${KIND[invite.kind]} <button data-answer="yes" class="go">Chơi</button><button data-answer="no">Từ chối</button></div>` : '';
    if (tab !== 'chess' && tab !== 'xiangqi') return;
    const box = $('pzlPane-game');
    if (!game || game.kind !== tab) {
      const foes = (cache[me.room] || []).filter(e => e.id !== me.id && e.online);
      box.innerHTML = game && !game.over ? `<p>Bạn đang có ván ${KIND[game.kind]}. Kết thúc ván đó trước.</p>`
        : `<p>Chọn người để mời chơi ${KIND[tab]}:</p>` + (foes.map(e => `<div class="row"><span>${h(e.name)}</span><button data-invite="${h(e.id)}">Mời</button></div>`).join('') || '<p>Chưa có ai khác trong phòng.</p>');
      return;
    }
    const g = G[game.kind], W = g.W, mine = game.white ? 'w' : 'b';
    const targets = new Set(pick >= 0 ? g.legal(game.s).filter(m => m.from === pick).map(m => m.to) : []);
    let cells = '';
    for (let i = 0; i < W * g.H; i++) {
      const sq = game.white ? i : W * g.H - 1 - i, p = game.s.b[sq];
      const dark = tab === 'chess' && ((sq % 8) + (sq >> 3)) % 2;
      const glyph = p ? GLYPH[tab][tab === 'chess' ? p.toUpperCase() : p] : '';
      cells += `<button data-sq="${sq}" class="${dark ? 'dk' : ''}${sq === pick ? ' sel' : ''}${targets.has(sq) ? ' to' : ''}">${glyph ? `<i class="${g.side(p)}">${glyph}</i>` : ''}</button>`;
    }
    const status = game.over ? `${game.over.why}: ${!game.over.winner ? 'hòa' : game.over.winner === mine ? 'bạn thắng 🎉' : 'bạn thua'}`
      : game.waiting ? `Đang chờ ${game.foeName} nhận lời…` : game.s.turn === mine ? (g.inCheck(game.s, mine) ? 'Bạn đang bị chiếu!' : 'Đến lượt bạn') : `Lượt của ${game.foeName}`;
    const xiangqiLines = `<svg class="xq-lines" viewBox="0 0 800 900" preserveAspectRatio="none" aria-hidden="true"><g fill="none" stroke="#70451f" stroke-width="4"><path d="M0 0H800 M0 100H800 M0 200H800 M0 300H800 M0 400H800 M0 500H800 M0 600H800 M0 700H800 M0 800H800 M0 900H800 M0 0V900 M100 0V400 M100 500V900 M200 0V400 M200 500V900 M300 0V400 M300 500V900 M400 0V400 M400 500V900 M500 0V400 M500 500V900 M600 0V400 M600 500V900 M700 0V400 M700 500V900 M800 0V900 M300 0L500 200 M500 0L300 200 M300 700L500 900 M500 700L300 900"/></g><g fill="#70451f" font-size="44" font-weight="700" text-anchor="middle"><text x="245" y="468">楚 河</text><text x="555" y="468">漢 界</text></g></svg>`;
    const boardMarkup = tab === 'xiangqi' ? `<div class="board xiangqi">${xiangqiLines}${cells}</div>` : `<div class="board chess">${cells}</div>`;
    box.innerHTML = `<div class="row"><b>${h(status)}</b><button data-quit="1">${game.over ? 'Ván mới' : 'Xin thua'}</button></div><p>Đối thủ: ${h(game.foeName)}</p>${boardMarkup}`;
  }

  /* ---------- Gọi mic / video (WebRTC, nối trực tiếp giữa các máy) ---------- */
  let stream = null, connectingCall = false;
  const peers = new Map();   // id -> { pc, ice: [] }
  async function callUp(video) {
    if (stream || connectingCall) return;
    connectingCall = true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: 'user', width: { ideal: 480 } } : false });
      if (!me) return s.getTracks().forEach(t => t.stop());
      stream = s; if (imMuted()) s.getVideoTracks().forEach(t => { t.enabled = false; }); tile('me', 'Bạn', stream); await signal({ type: 'hello' });
    } catch (e) { toast('Không mở được mic/camera. Hãy cấp quyền cho trang.', 'error'); }
    finally { connectingCall = false; renderCall(); }
  }
  function hangUp() {
    if (stream) { signal({ type: 'bye' }); stream.getTracks().forEach(t => t.stop()); stream = null; }
    [...peers.keys()].forEach(closePeer);
    $('pzlVid-me')?.remove(); renderCall();
  }
  async function switchCallMode(video) {
    if (stream) { await signal({ type: 'bye' }); stream.getTracks().forEach(t => t.stop()); stream = null; }
    [...peers.keys()].forEach(closePeer); $('pzlVid-me')?.remove();
    await callUp(!!video);
  }
  function closePeer(id) { peers.get(id)?.pc.close(); peers.delete(id); $('pzlVid-' + id)?.remove(); }
  function tile(id, name, media) {
    let el = $('pzlVid-' + id);
    if (!el) {
      el = document.createElement('figure'); el.id = 'pzlVid-' + id;
      el.innerHTML = `<video autoplay playsinline></video><figcaption></figcaption>`;
      $('pzlVideos').appendChild(el);
    }
    el.querySelector('video').muted = id === 'me'; el.media = media; el.label = name;
    paint(el);
  }
  function makePeer(id, name) {
    // Reuse peer đang tồn tại để không làm mất signaling state / ICE queue.
    const current = peers.get(id);
    if (current && current.pc.signalingState !== 'closed') return current;

    const pc = new RTCPeerConnection({ iceServers: ICE });
    const peer = { pc, ice: [], offerSent: false };

    pc.onicecandidate = e => {
      if (e.candidate) {
        signal({ type: 'ice', to: id, data: e.candidate.toJSON() });
      }
    };
    pc.ontrack = e => tile(id, name, e.streams[0] || new MediaStream([e.track]));
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        toast(`Không nối được cuộc gọi với ${name}.`, 'error');
        closePeer(id);
      }
    };

    peers.set(id, peer);
    return peer;
  }

  async function onRtc(m) {
    if (!me || !m || !m.from) return;

    const id = String(m.from).replace(/[^\w-]/g, '');
    if (!id || id === me.id) return; // Bỏ tín hiệu do chính mình gửi.
    if (m.to && m.to !== me.id) return;

    if (m.type === 'bye') return closePeer(id);
    if (!stream) return;

    let peer = peers.get(id);

    if (m.type === 'hello') {
      // Chỉ máy có ID nhỏ hơn chủ động tạo offer.
      if (me.id > id) return;

      peer = peer || makePeer(id, m.name);
      if (peer.offerSent) return;

      const pc = peer.pc;
      stream.getTracks().forEach(t => {
        if (!pc.getSenders().some(sender => sender.track?.kind === t.kind)) {
          pc.addTrack(t, stream);
        }
      });
      ['audio', 'video'].forEach(kind => {
        if (!stream.getTracks().some(t => t.kind === kind) &&
            !pc.getTransceivers().some(t => t.receiver.track.kind === kind)) {
          pc.addTransceiver(kind, { direction: 'recvonly' });
        }
      });

      peer.offerSent = true;
      await pc.setLocalDescription(await pc.createOffer());
      return signal({ type: 'offer', to: id, data: pc.localDescription.toJSON() });
    }

    if (m.type === 'offer') {
      // Máy ID nhỏ hơn giữ vai trò offerer; máy ID lớn hơn trả lời.
      if (me.id < id) return;

      peer = peer || makePeer(id, m.name);
      const pc = peer.pc;
      if (pc.signalingState !== 'stable') return;

      await pc.setRemoteDescription(m.data);
      stream.getTracks().forEach(t => {
        if (!pc.getSenders().some(sender => sender.track?.kind === t.kind)) {
          pc.addTrack(t, stream);
        }
      });
      ['audio', 'video'].forEach(kind => {
        if (!stream.getTracks().some(t => t.kind === kind) &&
            !pc.getTransceivers().some(t => t.receiver.track.kind === kind)) {
          pc.addTransceiver(kind, { direction: 'recvonly' });
        }
      });

      await pc.setLocalDescription(await pc.createAnswer());
      await signal({ type: 'answer', to: id, data: pc.localDescription.toJSON() });
    } else if (m.type === 'answer' && peer) {
      if (peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setRemoteDescription(m.data);
      }
    } else if (m.type === 'ice') {
      peer = peer || makePeer(id, m.name);
      if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(m.data);
      else peer.ice.push(m.data);
      return;
    }

    // Áp dụng ICE đã đến trước offer/answer sau khi có remote description.
    if (peer?.pc.remoteDescription) {
      for (const candidate of peer.ice.splice(0)) {
        await peer.pc.addIceCandidate(candidate);
      }
    }
  }
  function renderCall() {
    const bar = $('pzlCallBar'); if (!bar) return;
    bar.innerHTML = !stream ? `<button data-call="mic" class="go">🎙️ Gọi mic</button><button data-call="video" class="go">📹 Gọi video</button>`
      : stream.getTracks().map(t => t.kind === 'video' && imMuted() ? '<button disabled>📷 Camera: đã khóa</button>' : `<button data-track="${t.kind}">${t.kind === 'audio' ? '🎙️ Mic' : '📷 Camera'}: ${t.enabled ? 'bật' : 'tắt'}</button>`).join('') + (stream.getVideoTracks().length ? `<button data-call="switch-audio">Chuyển sang gọi thoại</button>` : `<button data-call="switch-video">Chuyển sang gọi video</button>`) + `<button data-call="end" class="bad">Kết thúc cuộc gọi</button>`;
  }

  /* ---------- Màn hình phòng ---------- */
  function show(t) {
    tab = t; pick = -1;
    const pane = t === 'chess' || t === 'xiangqi' ? 'game' : t;
    ['list', 'game', 'chat', 'call'].forEach(p => { $('pzlPane-' + p).hidden = p !== pane; });
    document.querySelectorAll('#pzl nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    $('pzlTab-' + t)?.classList.remove('new');
    renderGames();
  }
  function renderPanel() {
    if (!me || !$('pzl')) return;
    const room = state.rooms.find(r => String(r.code).toUpperCase() === me.room);
    const list = cache[me.room] || [];
    $('pzlTitle').textContent = `Phòng ${me.room} • ${list.length}/${room?.maxSlots ?? '?'} người`;
    const start = $('pzlStart');
    start.textContent = me.ready ? '⏸ Tạm dừng, rời hàng chờ' : '🎾 BẮT ĐẦU XÉ VÉ';
    start.className = me.ready ? 'start on' : 'start';
    $('pzlHint').textContent = me.ready ? 'Bạn đang trong hàng chờ. Hệ thống sẽ tự ghép trận.' : 'Bạn đã điểm danh và có slot. Chưa bấm bắt đầu thì không bị ghép trận.';
    const court = room && state.matches.find(m => m.roomId === room.id && [...m.teamA, ...m.teamB].some(id => dg(getPlayer(id)?.phone) === me.phone));
    if (court) $('pzlHint').textContent = `Đến lượt bạn: ra ${court.courtName}!`;
    $('pzlMembers').innerHTML = `<div class="pzl-view"><button type="button" data-member-view="all" class="${memberView === 'all' ? 'on' : ''}">👥 Tất cả</button><button type="button" data-member-view="time" class="${memberView === 'time' ? 'on' : ''}">🕒 Theo khung giờ</button><button type="button" data-member-edit="1">Sửa giờ của tôi</button></div>` + renderMemberRows(list, room, memberView);
    renderGames();
  }
  function build() {
    if ($('pzl')) return;
    const css = document.createElement('style');
    css.textContent = `#pzl{position:fixed;inset:0;z-index:10001;background:#0f172a;color:#e2e8f0;display:flex;flex-direction:column;font-size:14px}#pzl[hidden],#pzl [hidden]{display:none!important}
#pzl>*{width:100%;max-width:560px;margin-inline:auto;box-sizing:border-box;padding-inline:12px}#pzl button{background:#263449;color:#fff;border-radius:10px;padding:8px 12px;font-weight:700;min-height:36px}#pzl button.go{background:#0e7490}#pzl button.bad{background:#be123c}
#pzl .pzl-view{display:flex;gap:8px;margin:8px 0}#pzl .pzl-view button.on{background:#0e7490}#pzl .pzl-time-group{border:1px solid #334155;border-radius:12px;padding:10px;margin:10px 0}#pzl .pzl-time-group h4{font-weight:800;color:#67e8f9;margin-bottom:6px}#pzl .pzl-time-group h4 small{color:#94a3b8;font-weight:500}#pzl .row{justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #263449}#pzl .bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;background:#713f12;padding:8px;border-radius:10px;margin:6px 0}#pzl p{margin:6px 0;color:#94a3b8}
#pzl .start{width:100%;background:#65a30d;font-size:18px;padding:14px}#pzl .start.on{background:#475569;font-size:14px}#pzl nav{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;padding-block:6px}#pzl nav button{padding:6px 2px;font-size:11px;line-height:1.3}#pzl nav button.on{background:#0891b2}#pzl nav button.new::after{content:' •';color:#f87171}
#pzl main{flex:1;overflow:auto;padding-bottom:16px}#pzl .board{display:grid;width:min(100%,62vh);margin:8px auto;gap:1px;background:#92400e}#pzl .board.chess{grid-template-columns:repeat(8,1fr)}#pzl .board.xiangqi{position:relative;display:grid;grid-template-columns:repeat(9,1fr);grid-template-rows:repeat(10,1fr);gap:0;width:min(100%,52vh);aspect-ratio:8/9;background:#f1d29a;border:1px solid #70451f;overflow:hidden}#pzl .xq-lines{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
#pzl .board button{aspect-ratio:1;padding:0;min-height:0;min-width:0;border-radius:0;background:#f0d9b5;display:flex;align-items:center;justify-content:center;font-size:min(8vw,36px);line-height:1}#pzl .board button.dk{background:#b58863}#pzl .board button.sel{background:#facc15}#pzl .board button.to{box-shadow:inset 0 0 0 4px #16a34a}#pzl .board.xiangqi button{z-index:1;aspect-ratio:auto;width:100%;height:100%;background:transparent;border-radius:0;font-size:inherit}
#pzl .board i{font-style:normal}#pzl .chess i.w{color:#fff;text-shadow:0 0 2px #000,0 0 2px #000}#pzl .chess i.b{color:#111}#pzl .xiangqi i{width:86%;aspect-ratio:1;border-radius:50%;background:#fff7ed;border:2px solid currentColor;display:flex;align-items:center;justify-content:center;font-size:min(5.4vw,25px);font-weight:800;box-shadow:0 1px 3px #0006}#pzl .xiangqi i.w{color:#b91c1c}#pzl .xiangqi i.b{color:#111}
#pzlLog{height:45vh;overflow:auto;overflow-wrap:anywhere}#pzlLog p{color:#e2e8f0}#pzlLog p.mine b{color:#67e8f9}#pzl form{display:flex;gap:6px}#pzl input{flex:1;min-width:0;background:#142238;color:#fff;border:1px solid #475569;border-radius:10px;padding:8px}
#pzl .msg{padding:8px;margin:6px 0;border-radius:10px;background:#1e293b}#pzl .msg.mine{background:#164e63}#pzl .voice-msg{display:grid;gap:6px;margin-top:5px;font-size:12px}#pzl .voice-msg audio,#pzlVoicePreview audio{width:100%;max-width:100%}#pzlVoicePreview{margin-top:8px;padding:10px;border:1px solid #64748b;border-radius:10px;background:#172438}#pzlVoicePreview[hidden]{display:none}#pzlVoicePreview>div{display:flex;gap:8px;margin-top:8px}#pzlVoicePreview button{padding:7px 10px;border-radius:8px;background:#334155;color:#fff}#pzlVoicePreview button.go{background:#0e7490}#pzlVideos{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}#pzlVideos figure{margin:0;background:#000;border-radius:10px;overflow:hidden}#pzlVideos video{width:100%;aspect-ratio:4/3;object-fit:cover}#pzlVideos figcaption{padding:4px 8px;font-size:12px}#pzlCallBar{display:flex;gap:6px;flex-wrap:wrap}
#toastContainer{z-index:10050!important}`;
    document.head.appendChild(css);
    const el = document.createElement('div'); el.id = 'pzl';
    el.innerHTML = `<header class="row" style="padding-top:calc(8px + env(safe-area-inset-top,0px))"><b id="pzlTitle"></b><span><button type="button" data-do="hide">Thu nhỏ</button> <button type="button" data-do="leave" class="bad">Thoát phòng</button></span></header>
<div><p id="pzlHint"></p><button type="button" id="pzlStart" data-do="start" class="start"></button><div id="pzlInvite"></div></div>
<nav>${[['list', '📋 Điểm danh'], ['chess', '♞ Cờ vua'], ['xiangqi', '帥 Cờ tướng'], ['chat', '💬 Chat'], ['call', '📹 Mic/Video']].map(([k, l]) => `<button type="button" id="pzlTab-${k}" data-tab="${k}">${l}</button>`).join('')}</nav>
<main><section id="pzlPane-list">${RULES}<div id="pzlMembers"></div></section><section id="pzlPane-game" hidden></section><section id="pzlPane-chat" hidden><div id="pzlLog"></div><form id="pzlForm"><input id="pzlText" maxlength="500" placeholder="Nhắn cả phòng…" autocomplete="off"><button id="pzlRecord" type="button" class="go">🎙️ Ghi âm</button><button id="pzlSend" class="go">Gửi</button></form><div id="pzlVoicePreview" hidden class="voice-preview"><p>Nghe thử tin nhắn thoại • <span id="pzlVoiceDuration"></span></p><audio id="pzlVoiceAudio" controls></audio><div><button id="pzlVoiceSend" type="button" class="go">Gửi voice</button><button id="pzlVoiceCancel" type="button">Hủy</button></div></div></section>
<section id="pzlPane-call" hidden><div id="pzlCallBar"></div><div id="pzlVideos"></div><p>Cuộc gọi chung cả phòng, nên dùng cho tối đa khoảng 6 người.</p></section></main>`;
    document.body.appendChild(el);
    el.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b || !me) return;
      const d = b.dataset;
      if (d.tab) show(d.tab);
      else if (d.memberView) { memberView = d.memberView; renderPanel(); }
      else if (d.memberEdit) editMyTimeSlots();
      else if (d.ownerView) { ownerView = d.ownerView; renderOwner(); }
      else if (d.do === 'hide') el.hidden = true;
      else if (d.do === 'leave') leave();
      else if (d.do === 'start') setReady(!me.ready);
      else if (d.call === 'end') hangUp();
      else if (d.call === 'switch-video' || d.call === 'switch-audio') { switchCallMode(d.call === 'switch-video'); }
      else if (d.call) callUp(d.call === 'video');
      else if (d.track) { stream.getTracks().filter(t => t.kind === d.track).forEach(t => { t.enabled = !t.enabled; }); renderCall(); }
      else gameClick(b);
    });
    $('pzlForm').addEventListener('submit', async ev => {
      ev.preventDefault();
      const text = $('pzlText').value.trim(); if (!text || !me) return;
      if (sendingChat) return;
      sendingChat = true; $('pzlSend').disabled = true;
      if (!textClientId || textClientIdFor !== text) { textClientId = (crypto.randomUUID ? crypto.randomUUID() : 'chat_' + Date.now() + '_' + Math.random().toString(36).slice(2)); textClientIdFor = text; }
      try { if (await post('chat', { text, client_id: textClientId })) { $('pzlText').value = ''; textClientId = ''; textClientIdFor = ''; await pull(); } }
      catch (e) { toast('Chưa gửi được tin nhắn.', 'error'); fail(e); }
      finally { sendingChat = false; if ($('pzlSend')) $('pzlSend').disabled = imMuted(); }
    });
    $('pzlRecord').addEventListener('click', () => voiceRecorder ? stopVoiceRecording() : startVoiceRecording());
    $('pzlVoiceSend').addEventListener('click', uploadVoiceMessage);
    $('pzlVoiceCancel').addEventListener('click', () => { if (voicePreviewUrl) URL.revokeObjectURL(voicePreviewUrl); voicePreviewUrl = ''; voicePreview = null; voiceClientId = ''; if ($('pzlVoicePreview')) $('pzlVoicePreview').hidden = true; if ($('pzlVoiceAudio')) $('pzlVoiceAudio').removeAttribute('src'); });
    show('list'); renderCall(); renderChat();
  }

  /* ---------- Nút mở sảnh chờ: luôn hiện khi đã đăng nhập ---------- */
  const fab = document.createElement('button');
  fab.id = 'pzlFab'; fab.type = 'button'; fab.textContent = '⏳ Sảnh chờ'; fab.hidden = true;
  fab.style.cssText = 'position:fixed;right:12px;bottom:calc(180px + env(safe-area-inset-bottom,0px));z-index:9999;background:#65a30d;color:#fff;font-weight:700;font-size:14px;padding:12px 16px;border-radius:999px;box-shadow:0 4px 14px #0008';
  fab.onclick = async () => {
    if (session?.role === 'admin') {
      selectedRoomId = selectedRoomId || state.rooms[0]?.id;
      if (!selectedRoomId) return toast('Hãy tạo một phòng xé vé trước, khách vào phòng đó mới có sảnh chờ.', 'info');
      switchTab('roomDetail');
      return $('pzlOwner')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (!me) { blockedSession = ''; await join(); }
    if (me && $('pzl')) $('pzl').hidden = false;
    else alert(problem || 'Chưa vào được sảnh chờ. Hãy thoát ra và đăng nhập lại bằng mã sân, mã phòng.');
  };
  document.body.appendChild(fab);
  setInterval(() => { fab.hidden = !(session?.role === 'guest' || session?.role === 'admin') || !!($('pzl') && !$('pzl').hidden); }, 500);

  /* ---------- Nhịp ---------- */
  let n = 0, running = false;
  setInterval(async () => {
    n++;
    if (running || !sbClient || document.body.classList.contains('pz-no-lobby')) return;
    running = true;
    try {
      if (session?.role === 'guest') { if (!me || n % 3 === 0) await guestTick(); }
      else { if (me) drop(false); if (n % 3 === 0) await ownerTick(); }
    } catch (e) { fail(e); } finally { running = false; }
  }, 1500);
  setInterval(() => { if (me && sbClient) pull(); }, 1000);
  window.addEventListener('pagehide', hangUp);   // đóng trang: rời cuộc gọi, slot vẫn được giữ
})();
