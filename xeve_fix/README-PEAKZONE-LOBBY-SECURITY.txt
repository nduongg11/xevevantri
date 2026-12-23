PEAKZONE - PATCH QUYỀN CHỦ SÂN + SẢNH CHỜ (BẢN RÀ SOÁT)

THAY ĐỔI
- Khách không còn chức năng tự tạo phòng; chỉ chủ sân được tạo phòng.
- Khách chỉ vào phòng đã tồn tại, đang mở, đúng mã sân/phòng.
- Phiên khách được gắn với số điện thoại chuẩn hóa và hết hạn sau 180 phút.
- RPC sảnh chờ kiểm tra session/token ở máy chủ; pz_lobby_list yêu cầu token khách hoặc token chủ sân.
- Khách chỉ nhìn thấy số điện thoại của chính mình trong danh sách sảnh; chủ sân đã xác thực mới xem được số điện thoại đầy đủ.
- Chủ sân có thể khóa/mở chat-video; các thao tác kiểm tra lại phiên chủ sân và dấu vân tay PIN hiện tại.
- Token chủ sân hết hiệu lực nếu email/PIN cấu hình thay đổi hoặc sau 8 giờ.

THỨ TỰ SQL
Điều kiện: SQL22 và SQL23 đã được chạy trước đó trong dự án hiện tại.
1. database/21_owner_room_creation_guard.sql
   Tạo đăng nhập chủ sân, khóa quyền tạo phòng trái phép và RPC khóa/mở chat-video.
2. database/25_guest_session_phone_binding.sql
   Gắn phiên khách mới với số điện thoại đã nhập.
3. database/26_peakzone_lobby_rpc.sql
   Tạo các RPC và bảng sảnh chờ, chat, tín hiệu RTC.

LƯU Ý QUAN TRỌNG
- Chưa chạy database/24_guest_sessions_lockdown.sql. Không chạy SQL24 trong đợt này.
- Không chạy lại SQL22/SQL23 nếu chúng đã được áp dụng thành công.
- Sau khi áp dụng SQL25, khách đang có phiên cũ với phone_hash NULL phải đăng nhập lại để tạo phiên mới; không cần xóa dữ liệu cũ.
- SQL21/25/26 là migration mới, cần chạy trên Supabase và kiểm tra thực tế trước khi coi là triển khai thành công. Gói này chưa được xác thực bằng PostgreSQL server trực tiếp.
- Sao lưu database trước khi chạy migration. Nếu chạy lỗi, dừng tại migration bị lỗi và gửi nguyên văn thông báo lỗi; không tự chạy tiếp file sau.

KIỂM TRA SAU KHI CÀI SQL VÀ DEPLOY FRONTEND
1. Chủ sân đăng nhập, tạo một phòng mới; kiểm tra phòng được đồng bộ.
2. Khách đăng nhập vào phòng có sẵn; kiểm tra vào sảnh và hiện trong danh sách chủ sân.
3. Khách thử tự tạo phòng: giao diện phải từ chối/không còn lựa chọn tạo phòng.
4. Khách bật sẵn sàng; chủ sân thấy trạng thái và hàng chờ cập nhật.
5. Thử chat và tín hiệu video; chủ sân khóa/mở chat-video cho một khách.
6. Đăng xuất/đổi phiên; token cũ không được đọc hoặc ghi sảnh.
7. Chỉ sau khi toàn bộ kiểm tra trên đạt mới xem xét SQL24 ở một đợt riêng.

KHÔNG CHIA SẺ PIN, TOKEN, HASH, SERVICE_ROLE_KEY HOẶC THÔNG TIN BÍ MẬT SUPABASE.


SQL31 (database/31_peakzone_lobby_dedupe.sql): chạy sau SQL26 và SQL27 để đóng bản ghi đang hoạt động bị trùng số điện thoại trong cùng phòng, đồng thời ngăn tạo trùng mới. Không xóa lịch sử.
