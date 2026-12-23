(function(){
  'use strict';
  const PZ_VAPID_PUBLIC_KEY='BGAPrzbZ_KNppibMxGsbp73Qs2TxiYDUfitY1qsFHJAIpBsIGogxh6BYFDtOUFCXRvGkDn7ZHhZ2ofR3yJphtFU';
  const PZ_PUSH_FUNCTION='pz-send-push';
  const $=id=>document.getElementById(id);
  const b64ToBytes=value=>{const pad='='.repeat((4-value.length%4)%4);const raw=atob((value+pad).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(raw,c=>c.charCodeAt(0));};
  const isGuest=()=>typeof session!=='undefined'&&session&&session.role==='guest';
  const isAdmin=()=>typeof session!=='undefined'&&session&&session.role==='admin';
  const courtCode=()=>typeof courtKey==='function'?courtKey():'PZ-HN01';
  const phone=()=>typeof session!=='undefined'&&session?String(session.phone||''):'';
  const ownerToken=()=>sessionStorage.getItem('pz_push_owner_session')||'';
  async function api(payload,auth=ownerToken()){
    const response=await fetch(SUPABASE_URL+'/functions/v1/'+PZ_PUSH_FUNCTION,{method:'POST',headers:{'Content-Type':'application/json','apikey':SUPABASE_KEY,'Authorization':'Bearer '+(auth||SUPABASE_KEY)},body:JSON.stringify({...payload,court_code:courtCode()})});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||result.message||('HTTP '+response.status));return result;
  }
  async function subscribeForRole(role){
    if(!['guest','admin'].includes(role))throw new Error('Không xác định được quyền thiết bị.');
    if(role==='guest'&&!isGuest())throw new Error('Chỉ phiên khách mới được đăng ký thiết bị khách.');
    if(role==='admin'&&(!isAdmin()||!ownerToken()))throw new Error('Cần phiên chủ sân đã xác minh để đăng ký thiết bị quản trị.');
    if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window))throw new Error('Thiết bị/trình duyệt chưa hỗ trợ thông báo đẩy.');
    if(!window.isSecureContext)throw new Error('Thông báo đẩy cần website HTTPS.');
    if(typeof sbClient==='undefined'||!sbClient)throw new Error('App chưa kết nối Supabase.');
    const permission=await Notification.requestPermission();
    if(permission!=='granted')throw new Error('Bạn chưa cấp quyền thông báo cho website.');
    const registration=await navigator.serviceWorker.register('/service-worker.js',{scope:'/'});
    await navigator.serviceWorker.ready;
    let sub=await registration.pushManager.getSubscription();
    if(!sub)sub=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64ToBytes(PZ_VAPID_PUBLIC_KEY)});
    const j=sub.toJSON();
    const payload={action:role==='admin'?'register_admin_subscription':'save_subscription',endpoint:j.endpoint,p256dh:j.keys&&j.keys.p256dh,auth:j.keys&&j.keys.auth,player_phone:role==='guest'?phone():''};
    const saved=await api(payload,role==='admin'?ownerToken():SUPABASE_KEY);
    if(!saved||!saved.ok)throw new Error('Máy chủ chưa xác nhận lưu đăng ký thông báo.');
    try{localStorage.setItem(role==='guest'?'pz_push_on':'pz_push_admin_on',role==='guest'?phone():'1');}catch(e){}
    return registration;
  }
  async function pzEnablePush(){
    try{
      await subscribeForRole('guest');
      $('pzGuestPushCard')?.classList.add('hidden');
      const status=$('pzPushGuestStatus');if(status)status.textContent='✅ Điện thoại này đã đăng ký nhận lời mời ra sân.';
      alert('Đã bật nhận thông báo từ sân!');
    }catch(e){console.error('[PeakZone Push guest]',e);alert('Chưa đăng ký được: '+(e.message||e));}
  }
  async function pzEnableAdminPush(){
    try{await subscribeForRole('admin');alert('Đã đăng ký thiết bị chủ sân nhận thông báo đơn gọi món.');}
    catch(e){console.error('[PeakZone Push admin]',e);alert('Chưa đăng ký được: '+(e.message||e));}
  }
  window.pzEnablePush=pzEnablePush;window.registerPushNotifications=pzEnablePush;window.pzEnableAdminPush=pzEnableAdminPush;
  window.pzNotifyOrderPersisted=async function(orderId){
    if(!orderId)return;
    const payload={action:'order_created',order_id:String(orderId)};
    for(let attempt=0;attempt<3;attempt++){
      try{await api(payload,SUPABASE_KEY);return;}
      catch(e){console.warn('[PeakZone Push order notification]',e);if(attempt<2)await new Promise(r=>setTimeout(r,[2500,7000][attempt]));}
    }
  };
  function injectGuest(){if(!isGuest())return;const home=$('guestHomeCard');if(!home||$('pzGuestPushCard'))return;let on=false;try{on=window.Notification?.permission==='granted'&&localStorage.getItem('pz_push_on')===String(phone());}catch(e){}if(on)return;const card=document.createElement('section');card.id='pzGuestPushCard';card.className='rounded-2xl border border-cyan-400/30 bg-slate-900/90 p-4 space-y-2';card.innerHTML='<div class="font-extrabold text-white">🔔 Nhận lời mời ra sân</div><p class="text-xs text-slate-300">Bật một lần để nhận lời mời chơi và thông báo từ chủ sân.</p><button type="button" onclick="pzEnablePush()" class="pz-btn-lime px-4 py-2 rounded-xl text-sm font-bold">BẬT THÔNG BÁO</button><p id="pzPushGuestStatus" class="text-xs text-slate-400">Bạn cần cho phép thông báo khi trình duyệt hỏi.</p><p class="text-[11px] text-slate-400">iPhone/iPad: thêm website vào Màn hình chính và mở từ biểu tượng app trước khi bật.</p>';home.insertBefore(card,home.firstChild);}
  async function pzCreatePushSession(email,pin){const r=await fetch(SUPABASE_URL+'/functions/v1/'+PZ_PUSH_FUNCTION,{method:'POST',headers:{'Content-Type':'application/json','apikey':SUPABASE_KEY,'Authorization':'Bearer '+SUPABASE_KEY},body:JSON.stringify({action:'issue_session',court_code:courtCode(),email,pin})});const d=await r.json().catch(()=>({}));if(!r.ok||!d.token)throw new Error(d.error||'Không xác minh được phiên chủ sân.');sessionStorage.setItem('pz_push_owner_session',d.token);return true;}
  window.pzCreatePushSession=pzCreatePushSession;
  // Used by owner-only features (e.g. guest session management). The Edge Function
  // verifies the signed token, expiry, court, email and current PIN hash.
  window.pzOwnerApi=async function(payload){if(!isAdmin()||!ownerToken())throw new Error('Phiên chủ sân chưa được xác minh. Vui lòng đăng nhập lại.');return api(payload,ownerToken());};
  // Remove the bearer token on logout; it must not survive the owner UI session.
  if(typeof logout==='function'){const baseLogout=logout;logout=function(){try{sessionStorage.removeItem('pz_push_owner_session');}catch(e){}return baseLogout.apply(this,arguments);};}
  async function pzSendBroadcast(){if(!isAdmin()){alert('Chỉ chủ sân mới được gửi.');return;}const title=($('pzPushTitle')?.value||'').trim(),body=($('pzPushBody')?.value||'').trim();if(!title||!body){alert('Nhập tiêu đề và nội dung.');return;}if(!ownerToken()){alert('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');return;}const btn=$('pzPushSendBtn');if(btn){btn.disabled=true;btn.textContent='ĐANG GỬI...';}try{const r=await api({action:'send',title,body,url:'/'});alert(`Đã xử lý: ${r.sent||0}/${r.total||0} thành công; lỗi ${r.failed||0}.`);if($('pzPushBody'))$('pzPushBody').value='';}catch(e){alert('Gửi chưa thành công: '+e.message);}finally{if(btn){btn.disabled=false;btn.textContent='📢 GỬI THÔNG BÁO NGAY';}}}
  window.pzSendBroadcast=pzSendBroadcast;
  async function loadSchedules(){const box=$('pzScheduleList');if(!box)return;box.innerHTML='<p class="text-xs text-slate-400">Đang tải lịch...</p>';try{const r=await api({action:'schedule_list'});if(!r.schedules?.length){box.innerHTML='<p class="text-xs text-slate-400">Chưa có lịch tự động.</p>';return;}box.innerHTML=r.schedules.map(s=>`<div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3"><div class="min-w-0"><div class="text-sm font-bold text-white">${escapeHtml(s.title)} · ${String(s.send_time).slice(0,5)}</div><div class="text-xs text-slate-400">${s.audience==='selected'?'Khách được chọn':'Tất cả khách đã bật thông báo'} · ${s.enabled?'Đang bật':'Đang tắt'}</div><div class="text-[11px] text-slate-500">${escapeHtml(s.body)}</div></div><div class="flex gap-2"><button class="px-3 py-1 rounded-lg border border-slate-600 text-xs text-white" onclick="pzToggleSchedule('${s.id}',${!s.enabled})">${s.enabled?'Tắt':'Bật'}</button><button class="px-3 py-1 rounded-lg border border-rose-700 text-xs text-rose-300" onclick="pzDeleteSchedule('${s.id}')">Xóa</button></div></div>`).join('');}catch(e){box.innerHTML='<p class="text-xs text-rose-300">'+escapeHtml(e.message)+'</p>';}}
  const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function saveSchedule(){const title=$('pzAutoTitle').value.trim(),body=$('pzAutoBody').value.trim(),time=$('pzAutoTime').value,audience=$('pzAutoAudience').value,phones=$('pzAutoPhones').value.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean);if(!title||!body||!time){alert('Vui lòng nhập tiêu đề, nội dung và giờ gửi.');return;}if(audience==='selected'&&!phones.length){alert('Nhập ít nhất một số điện thoại khách.');return;}const btn=$('pzAutoSave');btn.disabled=true;try{await api({action:'schedule_create',title,body,send_time:time,audience,selected_phones:phones,days_of_week:[0,1,2,3,4,5,6],url:'/'});$('pzAutoTitle').value='';$('pzAutoBody').value='';alert('Đã lưu lịch gửi tự động hằng ngày.');await loadSchedules();}catch(e){alert('Không lưu được lịch: '+e.message);}finally{btn.disabled=false;}}
  window.pzToggleSchedule=async(id,enabled)=>{try{await api({action:'schedule_toggle',schedule_id:id,enabled});await loadSchedules();}catch(e){alert(e.message);}};
  window.pzDeleteSchedule=async id=>{if(!confirm('Xóa lịch gửi tự động này?'))return;try{await api({action:'schedule_delete',schedule_id:id});await loadSchedules();}catch(e){alert(e.message);}};
  function injectAdmin(){if(!isAdmin())return;const tab=$('tab-settings'),old=$('pzPushAdminPanel');if(!tab||old?.dataset.v==='2')return;old?.remove();const panel=document.createElement('section');panel.id='pzPushAdminPanel';panel.dataset.v='2';panel.className='pz-card p-4 sm:p-5 space-y-4 max-w-3xl';panel.innerHTML=`<div><h3 class="font-display font-bold text-white">📢 Thông báo & lời mời ra sân</h3><p class="text-xs text-slate-400 mt-1">Gửi ngay hoặc cài lịch tự động. Chủ sân không phải nhập mã xác minh riêng khi gửi; hệ thống dùng phiên đăng nhập chủ sân.</p></div>
      <div class="rounded-xl border border-emerald-500/30 p-3 space-y-2"><div class="font-bold text-sm text-white">🔔 Thiết bị chủ sân</div><p class="text-xs text-slate-400">Đăng ký riêng thiết bị quản trị để nhận thông báo khi khách gọi món.</p><button type="button" onclick="pzEnableAdminPush()" class="pz-btn-lime px-4 py-2 rounded-lg text-xs font-bold">BẬT PUSH CHỦ SÂN</button></div><div class="rounded-xl border border-slate-700 p-3 space-y-2"><div class="font-bold text-sm text-white">Gửi thông báo ngay</div><label class="block text-xs text-slate-300">Tiêu đề<input id="pzPushTitle" maxlength="60" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white" value="🏸 Rủ bạn ra sân thôi!"></label><label class="block text-xs text-slate-300">Nội dung<textarea id="pzPushBody" maxlength="240" rows="2" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white">Hôm nay sân đang chờ bạn! Rủ đồng đội ra sân chơi Pickleball nhé.</textarea></label><button id="pzPushSendBtn" type="button" onclick="pzSendBroadcast()" class="pz-btn-lime px-4 py-2 rounded-lg text-xs font-bold">📢 GỬI THÔNG BÁO NGAY</button></div>
      <div class="rounded-xl border border-cyan-500/30 p-3 space-y-2"><div class="font-bold text-sm text-white">⏰ Lên lịch mời khách tự động</div><p class="text-xs text-slate-400">Hệ thống tự gửi theo giờ mỗi ngày, kể cả khi chủ sân không mở website.</p><label class="block text-xs text-slate-300">Tiêu đề<input id="pzAutoTitle" maxlength="60" value="🏸 Rủ bạn ra sân thôi!" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white"></label><label class="block text-xs text-slate-300">Nội dung<textarea id="pzAutoBody" maxlength="240" rows="2" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white">Sân đang có không khí rất vui! Bạn ra sân giao lưu Pickleball cùng mọi người nhé.</textarea></label><div class="grid grid-cols-1 sm:grid-cols-2 gap-2"><label class="block text-xs text-slate-300">Giờ gửi<input id="pzAutoTime" type="time" value="07:00" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white"></label><label class="block text-xs text-slate-300">Nhóm khách<select id="pzAutoAudience" onchange="document.getElementById('pzAutoPhonesWrap').classList.toggle('hidden',this.value!=='selected')" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white"><option value="all">Tất cả khách đã bật thông báo</option><option value="selected">Chọn khách theo số điện thoại</option></select></label></div><label id="pzAutoPhonesWrap" class="hidden block text-xs text-slate-300">Số điện thoại khách (mỗi dòng hoặc cách nhau bằng dấu phẩy)<textarea id="pzAutoPhones" rows="3" placeholder="0912345678" class="mt-1 w-full rounded-lg bg-slate-950 border border-slate-700 p-2 text-sm text-white"></textarea></label><button id="pzAutoSave" type="button" class="pz-btn-lime px-4 py-2 rounded-lg text-xs font-bold">＋ LƯU LỊCH TỰ ĐỘNG</button><p class="text-[11px] text-slate-500">Múi giờ: Việt Nam (Asia/Ho_Chi_Minh). Chỉ thiết bị đã bật nhận thông báo mới nhận được.</p></div><div class="space-y-2"><div class="font-bold text-sm text-white">Lịch gửi đã cài</div><div id="pzScheduleList" class="space-y-2"></div></div>`;
    tab.insertBefore(panel,tab.firstChild);$('pzAutoSave').addEventListener('click',saveSchedule);loadSchedules();}
  function refresh(){try{injectGuest();injectAdmin();}catch(e){console.warn('[Pickleball Vân Trì Push UI]',e);}}
  document.addEventListener('DOMContentLoaded',()=>{refresh();setTimeout(refresh,700);setTimeout(refresh,1800);});const observer=new MutationObserver(refresh);observer.observe(document.documentElement,{childList:true,subtree:true});
  if(typeof pzAfter==='function'){pzAfter('switchTab',()=>setTimeout(refresh,100));pzAfter('renderAll',()=>setTimeout(refresh,100));}
})();
