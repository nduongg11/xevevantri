PEAKZONE - TU DONG GHEP TRAN TREN SUPABASE (KHONG CAN MAY CHU SAN MO)
====================================================================

MUC TIEU
- Khach diem danh/xac nhan san sang: du lieu nam trong public.pz_lobby_members.
- Supabase Edge Function doc hang cho, ap dung loai tran/gioi tinh/san trong va tao tran.
- Chu san co the tat may. Trang chu san khong con la tien trinh dieu phoi.
- Khoa lease theo co so + peakzone_sync_state revision de tranh hai Edge Function ghep trung.
- Khong xoa lich su tran, diem, doanh thu hay ho so nguoi choi.

CAC FILE
1) supabase/functions/quick-pz-auto-dispatch/index.ts
2) supabase/config.toml
3) database/30_peakzone_server_auto_dispatch.sql
4) database/31_peakzone_lobby_dedupe.sql

DIEU KIEN TRUOC KHI BAT
- Cac SQL lobby cu da duoc ap dung: SQL26 va SQL27 (va cac SQL guest-session/owner-auth ma website dang dung).
- Bang peakzone_state co cot court_code, data, revision va RPC peakzone_sync_state dang hoat dong.
- Edge Function duoc deploy thanh cong va da co secret PZ_DISPATCH_CRON_SECRET.
- Chi sau do moi chay SQL30 de chuyen quyen dieu phoi khoi trinh duyet chu san.

BUOC 1 - TAO EDGE FUNCTION
Trong Supabase Dashboard > Edge Functions > Create function:
- Ten: quick-pz-auto-dispatch
- Dan noi dung file supabase/functions/quick-pz-auto-dispatch/index.ts vao index.ts.
- Function config: verify_jwt = false (file supabase/config.toml da khai bao neu deploy bang CLI).
- Deploy function.

Neu dung Supabase CLI tai thu muc project:
  supabase functions deploy quick-pz-auto-dispatch --no-verify-jwt

BUOC 2 - TAO SECRET CHO FUNCTION
Supabase Dashboard > Project Settings > Edge Functions > Secrets:
- Them PZ_DISPATCH_CRON_SECRET = mot chuoi ngau nhien dai it nhat 32 ky tu.
- Khong dung mat khau dang nhap chu san.
- SUPABASE_URL va SUPABASE_SERVICE_ROLE_KEY la bien he thong cua Edge Functions; khong dua service_role key vao website hoac gui cho nguoi khac.

BUOC 3 - CHAY SQL30
Sau khi function da deploy va secret da duoc tao:
- Mo SQL Editor.
- Dan va Run toan bo database/30_peakzone_server_auto_dispatch.sql.
SQL30 tao khoa dieu phoi va bat settings.serverAutoDispatch. Tu luc nay trang chu san khong tu ghep nua; Edge Function se phu trach.

BUOC 4 - BAT LICH CHAY MOI PHUT
Trong SQL Editor, bat cac extension pg_cron, pg_net va Vault neu project chua bat. Sau do chay SQL sau.
Thay <CHUOI_BI_MAT_32_KY_TU> bang DUNG gia tri PZ_DISPATCH_CRON_SECRET da tao o Buoc 2.

  select vault.create_secret(
    'https://wufzdljxbwgcmslzimre.supabase.co/functions/v1/quick-pz-auto-dispatch',
    'pz_dispatch_url'
  );
  select vault.create_secret('<CHUOI_BI_MAT_32_KY_TU>', 'pz_dispatch_cron_secret');

  select cron.unschedule(jobid)
  from cron.job
  where jobname = 'pz-auto-dispatch-every-minute';

  select cron.schedule(
    'pz-auto-dispatch-every-minute',
    '* * * * *',
    $$
      select net.http_post(
        url := (select decrypted_secret from vault.decrypted_secrets where name = 'pz_dispatch_url' limit 1),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'pz_dispatch_cron_secret' limit 1)
        ),
        body := '{}'::jsonb
      );
    $$
  );

Neu vault.create_secret bao loi da ton tai ten secret, xoa secret cu trong Vault hoac dung ten khac va sua dong truy van tuong ung. Khong tao lich Cron trung lap.

BUOC 5 - KIEM TRA
- Cho 2 tai khoan khach vao CUNG phong, CUNG khung gio, bam BAT DAU XE VE.
- Doi toi da khoang 1-2 phut (Cron chay moi phut).
- Kiem tra tran moi trong bang dieu khien va dong bo tren cac may khach.
- Thu tat may/trinh duyet chu san, sau do cho du khach du dieu kien. Tran van phai duoc tao.
- Thu mo lai may chu san: trang phai doc duoc trang thai moi tu Supabase.

LUU Y QUAN TRONG
- Chua chay SQL30 neu Edge Function chua deploy va chua dat secret; neu khong, trinh duyet chu san se dung tu ghep trong khi backend chua san sang.
- Cron chay moi phut, do do thoi gian cho ghep thong thuong toi da xap xi 1 phut, chua tinh do tre mang.
- Nguoi choi phai online (heartbeat trong 60 giay), ready=true, du so nguoi hop le va co san trong.
- Kieu tran MS/WS/MD/WD/XD van kiem tra gioi tinh. Thieu gioi tinh hop le thi khong tu ghep.
- Neu peakzone_sync_state bao revision conflict, Edge Function bo qua luot do va thu lai o nhip Cron tiep theo; khong ghi de du lieu moi hon.
- Neu Edge Function hoac Cron gap loi, xem Edge Function Logs va Cron Logs truoc khi thao tac lai.
- SQL30 chi thay doi co cau hinh settings.serverAutoDispatch va tao bang khoa; khong sua/xoa cac tran cu.
