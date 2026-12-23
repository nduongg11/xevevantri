/* PEAKZONE 24 - 23:00 cutoff: guest view-only mode; owner unaffected. */
(function () {
  'use strict';
  const isGuest = () => window.session?.role === 'guest';
  const isReadOnly = () => isGuest() && (window.PZIsXeveReadOnly?.() || window.PZ_XEVE_READONLY === true);
  const deny = () => {
    try { window.toast?.('Đã qua 23:00. Phòng xé vé đã đóng; bạn chỉ có thể xem trang khách.', 'info'); } catch (_) {}
    return false;
  };
  const guarded = [
    'autoPairMatch', 'toggleAutoDispatch', 'openManualMatchModal', 'handleManualMatch',
    'finishMatch', 'cancelMatch', 'openTransferCourtModal', 'confirmTransferCourt',
    'guestPairMatch', 'pzStartXeveQueue', 'pzOpenBoardGame', 'pzAcceptGame'
  ];
  guarded.forEach(name => {
    const fn = window[name];
    if (typeof fn !== 'function' || fn.__pzNightGuard) return;
    const wrapped = function (...args) {
      if (isReadOnly()) return deny();
      return fn.apply(this, args);
    };
    wrapped.__pzNightGuard = true;
    window[name] = wrapped;
  });
  function showBanner() {
    if (!isReadOnly()) return;
    const home = document.getElementById('guestHomeCard');
    if (!home) return;
    let banner = document.getElementById('pzNightReadOnlyBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'pzNightReadOnlyBanner';
      banner.style.cssText = 'margin:10px 0;padding:13px 15px;border:1px solid #f59e0b;border-radius:13px;background:#422006;color:#fff7ed;font-weight:800;line-height:1.5';
      home.prepend(banner);
    }
    banner.textContent = '🌙 Phòng xé vé đã tự động đóng lúc 23:00. Trang khách vẫn cho phép xem thông tin, bảng xếp hạng và lịch sử; không thể vào hàng chờ hoặc tạo/điều phối trận.';
  }
  const render = window.renderGuestHomeCard;
  if (typeof render === 'function' && !render.__pzNightWrapped) {
    const wrapped = function (...args) { const out = render.apply(this, args); setTimeout(showBanner, 0); return out; };
    wrapped.__pzNightWrapped = true;
    window.renderGuestHomeCard = wrapped;
  }
  document.addEventListener('DOMContentLoaded', showBanner);
  setInterval(showBanner, 1200);
})();
