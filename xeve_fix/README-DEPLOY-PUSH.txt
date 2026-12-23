PEAKZONE - PUSH NOTIFICATION + LỜI MỜI RA SÂN TỰ ĐỘNG

TÍNH NĂNG BỔ SUNG
- Chủ sân gửi thông báo ngay mà không cần nhập thêm mã xác minh ở màn hình gửi. Phiên gửi được cấp khi chủ sân đăng nhập và tự hết hạn sau 8 giờ; đổi PIN sẽ vô hiệu hóa phiên cũ.
- Chủ sân tạo nhiều lịch mời khách ra sân theo giờ hằng ngày, bật/tắt/xóa lịch.
- Chọn tất cả thiết bị đã đăng ký nhận Push hoặc chỉ định khách theo số điện thoại.
- Lịch chạy phía Supabase, không phụ thuộc việc chủ sân có mở website hay không.
- Múi giờ Asia/Ho_Chi_Minh; chống gửi lặp cùng lịch trong cùng một ngày.

CẤU HÌNH EDGE FUNCTION
Giữ các secrets đang có:
1. VAPID_PUBLIC_KEY
2. VAPID_PRIVATE_KEY
3. PUSH_SESSION_SECRET
Thêm secret mới:
4. PZ_PUSH_CRON_SECRET = chuỗi ngẫu nhiên dài tối thiểu 32 bytes.
Không chia sẻ VAPID_PRIVATE_KEY, PUSH_SESSION_SECRET, PZ_PUSH_CRON_SECRET hoặc SERVICE_ROLE_KEY.

CÀI DATABASE
1. Mở Supabase > SQL Editor.
2. Chạy toàn bộ file supabase/pz_push_schedules.sql.

CÀI CRON (chạy mỗi phút)
1. Supabase > SQL Editor, bật extension pg_cron và pg_net nếu dự án chưa bật:
   create extension if not exists pg_cron;
   create extension if not exists pg_net;
2. Trong Supabase Vault, tạo 3 secrets với tên chính xác:
   - peakzone_project_url = https://YOUR_PROJECT_REF.supabase.co
   - peakzone_anon_key = anon/publishable key của dự án
   - peakzone_push_cron_secret = đúng giá trị PZ_PUSH_CRON_SECRET đã đặt trong Edge Function secrets
3. Chạy SQL dưới đây (nếu cần thay lịch, unschedule job cũ trước):

select cron.schedule(
  'peakzone-push-scheduler-every-minute',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'peakzone_project_url') || '/functions/v1/pz-send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'peakzone_anon_key'),
      'x-pz-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'peakzone_push_cron_secret')
    ),
    body := '{"action":"dispatch_scheduled"}'::jsonb
  );
  $$
);

DEPLOY
- Deploy thư mục supabase/functions/pz-send-push với đúng tên function pz-send-push.
- Tắt Verify JWT cho function pz-send-push vì function tự xác minh phiên chủ sân; endpoint cron được bảo vệ bằng PZ_PUSH_CRON_SECRET.
- Upload toàn bộ nội dung web trong ZIP lên Netlify, giữ nguyên cấu trúc thư mục assets/ và service-worker.js.
- Chạy SQL schema và cấu hình cron như trên trước khi bật lịch tự động.

LƯU Ý VỀ NHÓM KHÁCH
- “Tất cả” nghĩa là toàn bộ thiết bị đã bật Push cho đúng mã sân.
- “Chọn khách” đối chiếu số điện thoại của subscription. Khách cần bật Push và đăng ký đúng số điện thoại mới nhận được.
- Bản này chưa tự phân loại “khách mới/khách thường xuyên”, vì dữ liệu subscription hiện tại chỉ lưu số điện thoại thiết bị; không tự suy đoán lịch sử tần suất chơi.
- Push phụ thuộc quyền thông báo của trình duyệt/điện thoại và kết nối mạng. Đây không phải SMS.

KIỂM TRA SAU DEPLOY
1. Đăng nhập chủ sân, mở Thiết lập > Thông báo & lời mời ra sân.
2. Tạo lịch thử ở thời điểm sau hiện tại 2-3 phút, chọn “Tất cả khách đã bật thông báo”.
3. Đảm bảo ít nhất một điện thoại khách đã bật Push.
4. Sau thời điểm gửi, xem lịch sử/last_sent_count trong bảng pz_push_schedules và kiểm tra điện thoại.
5. Tắt hoặc xóa lịch thử.

Bo sung: tu dong ghep tran PeakZone khong can may chu san mo
Xem README-PEAKZONE-SERVER-AUTO-DISPATCH.txt, Edge Function pz-auto-dispatch va database/30_peakzone_server_auto_dispatch.sql.
Chi chay SQL30 sau khi Edge Function da deploy va co secret.
