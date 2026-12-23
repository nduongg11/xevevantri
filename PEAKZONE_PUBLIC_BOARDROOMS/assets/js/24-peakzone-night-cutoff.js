/* PEAKZONE 24 - after 21:00 switch from xé vé to social-lounge mode.
   Keep the guest session, lobby, chat, voice, mic/video and board games available. */
(function () {
  'use strict';
  const isGuest = () => window.session?.role === 'guest';
  const social = () => {
    try {
      const p = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
      const h = Number(p.find(x=>x.type==='hour')?.value || 0);
      return h >= 21;
    } catch (_) { return new Date().getHours() >= 21; }
  };
  window.PZIsXeveSocialMode = social;
  const deny = () => {
    try { window.toast?.('Đã qua 21:00. Sảnh giao lưu vẫn mở, nhưng không nhận xé vé hoặc ghép trận mới.', 'info'); } catch (_) {}
    return false;
  };
  const guarded = ['autoPairMatch','toggleAutoDispatch','openManualMatchModal','handleManualMatch','guestPairMatch','pzStartXeveQueue'];
  guarded.forEach(name => {
    const original = window[name];
    if (typeof original !== 'function' || original.__pzSocialGuard) return;
    const wrapped = function (...args) { if (social()) return deny(); return original.apply(this,args); };
    wrapped.__pzSocialGuard = true; window[name] = wrapped;
  });
  function showBanner() {
    const existing = document.getElementById('pzNightReadOnlyBanner');
    if (!isGuest() || !social()) { existing?.remove(); return; }
    const home = document.getElementById('guestHomeCard'); if (!home) return;
    let banner = document.getElementById('pzNightReadOnlyBanner');
    if (!banner) { banner=document.createElement('div'); banner.id='pzNightReadOnlyBanner'; banner.style.cssText='margin:10px 0;padding:13px 15px;border:1px solid #4f83c8;border-radius:13px;background:#eaf3ff;color:#173d70;font-weight:800;line-height:1.5'; home.prepend(banner); }
    banner.textContent='🌙 Trà đá Vân Trì đã mở. Bạn vẫn có thể chat, gửi ảnh, gửi tin thoại, gọi mic/video và chơi cờ. Điểm danh, xé vé và ghép trận sân mới đã dừng.';
  }
  const render = window.renderGuestHomeCard;
  if (typeof render === 'function' && !render.__pzSocialWrapped) {
    const wrapped = function (...args) { const out=render.apply(this,args); setTimeout(showBanner,0); return out; };
    wrapped.__pzSocialWrapped=true; window.renderGuestHomeCard=wrapped;
  }
  document.addEventListener('DOMContentLoaded',showBanner);
  setInterval(showBanner,1500);
})();
