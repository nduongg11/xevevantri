import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': 'https://xevevantri.netlify.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-pz-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});
const enc = new TextEncoder();
const PUSH_HOSTS = /(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
const notifiedOrders = new Set<string>(); // chống lặp trong cùng một phiên chạy của function

async function saveSubscription(db: any, courtCode: string, input: any, role: 'guest' | 'admin', phone: string) {
  const endpoint = String(input.endpoint || ''), p256dh = String(input.p256dh || ''), auth = String(input.auth || '');
  let host = '';
  try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch (_) { /* endpoint sai */ }
  if (!PUSH_HOSTS.test(host) || !p256dh || !auth || endpoint.length > 1000 || p256dh.length > 200 || auth.length > 100) {
    return json({ error: 'Đăng ký thiết bị không hợp lệ.' }, 400);
  }
  const { data: old, error: findError } = await db.from('pz_push_subscriptions').select('id,role').eq('endpoint', endpoint).limit(1);
  if (findError) return json({ error: `Không đọc được danh sách thiết bị: ${findError.message}` }, 500);
  const existing = old?.[0];
  // Khách đăng ký lại trên máy chủ sân không được làm mất dấu chủ sân.
  const row = { court_code: courtCode, endpoint, p256dh, auth, player_phone: phone, role: existing?.role === 'admin' ? 'admin' : role, updated_at: new Date().toISOString() };
  const { error } = existing
    ? await db.from('pz_push_subscriptions').update(row).eq('id', existing.id)
    : await db.from('pz_push_subscriptions').insert(row);
  if (error) return json({ error: `Không lưu được thiết bị: ${error.message}` }, 500);
  return json({ ok: true });
}

async function pushTo(db: any, subs: any[], message: Record<string, string>) {
  let sent = 0, failed = 0, removed = 0;
  await Promise.all(subs.map(async (sub: any) => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(message));
      sent++;
    } catch (err) {
      failed++;
      const code = Number((err as { statusCode?: number })?.statusCode || 0);
      if (code === 404 || code === 410) {
        const { error } = await db.from('pz_push_subscriptions').delete().eq('id', sub.id);
        if (!error) removed++;
      }
    }
  }));
  return { sent, failed, removed };
}
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));
const toHex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');

async function pinHash(pin: string) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('peakzone:' + pin))));
}
async function signToken(payload: Record<string, unknown>, secret: string) {
  const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const data = `${header}.${body}`;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
  return `${data}.${b64url(sig)}`;
}
async function verifyToken(token: string, secret: string) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const data = `${parts[0]}.${parts[1]}`;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify('HMAC', key, fromB64url(parts[2]), enc.encode(data));
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
  if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000) || payload.role !== 'admin') return null;
  return payload;
}

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY');
    const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY');
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const sessionSecret = Deno.env.get('PUSH_SESSION_SECRET');
    if (!vapidPrivateKey || !vapidPublicKey || !supabaseUrl || !serviceRoleKey || !sessionSecret) {
      return json({ error: 'Thiếu cấu hình Edge Function. Cần VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY và PUSH_SESSION_SECRET; đồng thời kiểm tra cấu hình Supabase.' }, 500);
    }

    const input = await req.json();
    const action = String(input.action || 'send');
    const courtCode = String(input.court_code || '').trim().toUpperCase();
    const db = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });


    if (action === 'dispatch_scheduled') {
      const cronSecret = Deno.env.get('PZ_PUSH_CRON_SECRET') || '';
      if (!cronSecret || req.headers.get('x-pz-cron-secret') !== cronSecret) return json({ error: 'Không được phép chạy lịch.' }, 401);
      const now = new Date();
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
      const part = (k: string) => parts.find(p => p.type === k)?.value || '';
      const today = `${part('year')}-${part('month')}-${part('day')}`;
      const hhmm = `${part('hour')}:${part('minute')}`;
      const weekdayName = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Ho_Chi_Minh', weekday: 'short' }).format(now);
      const weekday = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(weekdayName);
      const { data: schedules, error: schedulesError } = await db.from('pz_push_schedules').select('*').eq('enabled', true).eq('send_time', hhmm + ':00');
      if (schedulesError) return json({ error: schedulesError.message }, 500);
      let processed = 0, sentTotal = 0;
      for (const schedule of (schedules || []).filter((x: any) => x.last_sent_date !== today && (x.days_of_week || [0,1,2,3,4,5,6]).includes(weekday))) {
        const { data: subs, error: subError } = await db.from('pz_push_subscriptions').select('id,endpoint,p256dh,auth,player_phone').eq('court_code', schedule.court_code);
        if (subError) continue;
        const selected = new Set((schedule.selected_phones || []).map((v: string) => String(v).replace(/\D/g, '')));
        const targets = (subs || []).filter((sub: any) => schedule.audience !== 'selected' || selected.has(String(sub.player_phone || '').replace(/\D/g, '')));
        webpush.setVapidDetails('https://xevevantri.netlify.app', vapidPublicKey, vapidPrivateKey);
        let sent = 0;
        await Promise.all(targets.map(async (sub: any) => {
          try { await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify({ title: schedule.title, body: schedule.body, url: schedule.url || '/' })); sent++; }
          catch (err) { const code = Number((err as any)?.statusCode || 0); if (code === 404 || code === 410) await db.from('pz_push_subscriptions').delete().eq('id', sub.id); }
        }));
        await db.from('pz_push_schedules').update({ last_sent_date: today, last_sent_at: now.toISOString(), last_sent_count: sent }).eq('id', schedule.id);
        processed++; sentTotal += sent;
      }
      return json({ ok: true, date: today, time: hhmm, processed, sent: sentTotal });
    }

    if (!courtCode) return json({ error: 'Thiếu court_code.' }, 400);
    const { data: stateRow, error: stateError } = await db.from('peakzone_state').select('data').eq('court_code', courtCode).maybeSingle();
    if (stateError || !stateRow?.data) return json({ error: 'Không xác minh được cấu hình chủ sân trên máy chủ.' }, 403);
    const settings = (stateRow.data as Record<string, any>)?.settings || {};
    const { data: secret, error: secretError } = await db.from('pz_owner_secrets').select('email,version').eq('court_code', courtCode).maybeSingle();
    if (secretError || !secret) return json({ error: 'Chưa thiết lập tài khoản chủ sân trên máy chủ.' }, 403);
    const adminEmail = String(secret.email);

    if (action === 'issue_session') {
      const email = String(input.email || '').trim().toLowerCase();
      const pin = String(input.pin || '');
      if (!email || !pin || email !== adminEmail) return json({ error: 'Email hoặc PIN chủ sân không đúng.' }, 401);
      const { data: auth, error: authError } = await db.rpc('pz_owner_auth', { p_court: courtCode, p_email: email, p_code: pin });
      if (authError || auth?.status !== 'ok') return json({ error: 'Email hoặc PIN chủ sân không đúng.' }, 401);
      const token = await signToken({
        role: 'admin', court_code: courtCode, email,
        pin_hash: String(secret.version),
        exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60,
      }, sessionSecret);
      return json({ ok: true, token, expires_in: 28800 });
    }


    // Khách đăng ký nhận thông báo (không cần phiên chủ sân).
    if (action === 'save_subscription') {
      return await saveSubscription(db, courtCode, input, 'guest', String(input.player_phone || '').replace(/\D/g, '').slice(0, 12));
    }

    // Báo đơn mới cho chủ sân: chỉ nhận mã đơn có thật, mới tạo; nội dung do máy chủ tự dựng.
    if (action === 'order_created') {
      const orderId = String(input.order_id || '');
      const order = (Array.isArray(settings.orders) ? settings.orders : []).find((o: any) => String(o.id) === orderId);
      if (!orderId || !order) return json({ error: 'Không tìm thấy đơn.' }, 404);
      const key = `${courtCode}:${orderId}`;
      if (Date.now() - Number(order.ts || 0) > 10 * 60 * 1000 || notifiedOrders.has(key)) return json({ ok: true, skipped: true });
      const { data: owners, error: ownersError } = await db.from('pz_push_subscriptions').select('id,endpoint,p256dh,auth').eq('court_code', courtCode).eq('role', 'admin');
      if (ownersError) return json({ error: ownersError.message }, 500);
      notifiedOrders.add(key);
      webpush.setVapidDetails('https://xevevantri.netlify.app', vapidPublicKey, vapidPrivateKey);
      const result = await pushTo(db, owners || [], {
        title: '🥤 Đơn gọi món mới',
        body: `${String(order.who || 'Khách').slice(0, 60)}: ${Number(order.qty) || 1} x ${String(order.name || '').slice(0, 80)}`,
        url: '/',
      });
      return json({ ok: true, ...result });
    }

    const auth = req.headers.get('authorization') || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const claims = token ? await verifyToken(token, sessionSecret) : null;
    if (!claims || claims.court_code !== courtCode || claims.email !== adminEmail) {
      return json({ error: 'Phiên chủ sân không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.' }, 401);
    }
    if (claims.pin_hash !== String(secret.version)) return json({ error: 'PIN chủ sân đã thay đổi. Vui lòng đăng nhập lại.' }, 401);

    // Owner-only guest session management. This uses the same signed owner token
    // issued after email + PIN verification; never trust a client-supplied court alone.
    if (action === 'guest_sessions_list') {
      const { data, error } = await db
        .from('guest_sessions')
        .select('id, room_code, status, created_at, expires_at')
        .eq('court_code', courtCode)
        .eq('status', 'active')
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false });
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, sessions: data || [] });
    }

    if (action === 'guest_session_revoke') {
      const sessionId = String(input.session_id || '').trim();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
        return json({ error: 'Mã phiên khách không hợp lệ.' }, 400);
      }
      const { data, error } = await db
        .from('guest_sessions')
        .update({ status: 'revoked', revoked_by: 'admin' })
        .eq('id', sessionId)
        .eq('court_code', courtCode)
        .eq('status', 'active')
        .select('id')
        .maybeSingle();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, revoked: !!data });
    }

    if (action === 'schedule_list') {
      const { data, error } = await db.from('pz_push_schedules').select('id,title,body,send_time,audience,enabled,selected_phones,last_sent_at,last_sent_count').eq('court_code', courtCode).eq('owner_email', adminEmail).order('send_time');
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, schedules: data || [] });
    }
    if (action === 'schedule_create') {
      const title = String(input.title || '').trim().slice(0, 60), body = String(input.body || '').trim().slice(0, 240);
      const sendTime = String(input.send_time || '');
      const audience = input.audience === 'selected' ? 'selected' : 'all';
      const selectedPhones = Array.isArray(input.selected_phones) ? [...new Set(input.selected_phones.map((v: unknown) => String(v).replace(/\D/g, '')).filter((v: string) => v.length >= 9 && v.length <= 12))] : [];
      if (!title || !body || !/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)) return json({ error: 'Tiêu đề, nội dung hoặc giờ gửi không hợp lệ.' }, 400);
      if (audience === 'selected' && !selectedPhones.length) return json({ error: 'Cần chọn ít nhất một số điện thoại.' }, 400);
      const days = Array.isArray(input.days_of_week) ? input.days_of_week.filter((v: unknown) => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 6) : [0,1,2,3,4,5,6];
      const { data, error } = await db.from('pz_push_schedules').insert({ court_code: courtCode, owner_email: adminEmail, title, body, send_time: sendTime + ':00', audience, selected_phones: selectedPhones, days_of_week: days.length ? days : [0,1,2,3,4,5,6], url: '/', enabled: true }).select('id').single();
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, id: data.id });
    }
    if (action === 'schedule_toggle' || action === 'schedule_delete') {
      const id = String(input.schedule_id || '');
      if (!id) return json({ error: 'Thiếu mã lịch.' }, 400);
      const query = db.from('pz_push_schedules').update(action === 'schedule_toggle' ? { enabled: !!input.enabled } : { enabled: false }).eq('id', id).eq('court_code', courtCode).eq('owner_email', adminEmail);
      const { error } = await query;
      if (error) return json({ error: error.message }, 500);
      if (action === 'schedule_delete') { const { error: delError } = await db.from('pz_push_schedules').delete().eq('id', id).eq('court_code', courtCode).eq('owner_email', adminEmail); if (delError) return json({ error: delError.message }, 500); }
      return json({ ok: true });
    }

    if (action === 'register_admin_subscription') return await saveSubscription(db, courtCode, input, 'admin', '');
    if (action !== 'send') return json({ error: 'Lệnh không được hỗ trợ.' }, 400);

    const title = String(input.title || '').trim().slice(0, 60);
    const body = String(input.body || '').trim().slice(0, 240);
    const url = String(input.url || '/');
    if (!title || !body) return json({ error: 'Thiếu title hoặc body.' }, 400);
    if (!url.startsWith('/') || url.startsWith('//')) return json({ error: 'URL thông báo không hợp lệ.' }, 400);

    const { data: subscriptions, error } = await db
      .from('pz_push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .eq('court_code', courtCode);
    if (error) return json({ error: `Không đọc được danh sách thiết bị: ${error.message}` }, 500);

    webpush.setVapidDetails('https://xevevantri.netlify.app', vapidPublicKey, vapidPrivateKey);
    const { sent, failed, removed } = await pushTo(db, subscriptions || [], { title, body, url });
    return json({ ok: true, total: (subscriptions || []).length, sent, failed, removed });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
}

const ALLOWED_ORIGINS = ['https://xevevantri.netlify.app', 'https://xeve-vantri.netlify.app'];
Deno.serve(async (req) => {
  const res = await handle(req);
  const origin = req.headers.get('origin') || '';
  if (ALLOWED_ORIGINS.includes(origin)) res.headers.set('Access-Control-Allow-Origin', origin);
  res.headers.set('Vary', 'Origin');
  return res;
});
