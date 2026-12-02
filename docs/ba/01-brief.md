# Bản Tóm Tắt Dự Án (Project Brief): Hệ Thống Bản Đồ Tuyến & Giả Lập Telemetry Xe Buýt (`GPS-Bus`)

## 1. Mục tiêu & Hạn chót (Goal & Deadline)

Xây dựng ứng dụng web độc lập **`GPS-Bus`** đóng vai trò kép:
1. **Nền tảng Bản đồ & Tra cứu Tuyến Xe Buýt thông minh kiểu MultiGo** gói gọn trong địa bàn **TP. Thủ Đức** (hiển thị tuyến đường bám sát mặt đường thật, chuỗi trạm dừng, vị trí xe buýt trượt mượt 60fps, khoảng cách & ETA xe đến trạm, tìm lộ trình giữa các trạm).
2. **Bộ máy Giả lập Điều độ & Telemetry Thời gian thực (`Simulator Studio`)** giao tiếp liên thông với hệ thống đặt chỗ **[F-BUS Shuttle Reservation](https://github.com/kiethk/fbus-shuttle-reservation)** qua 2 cổng REST API (`GET /api/telemetry/active-trips` và `POST /api/telemetry/ping`), đồng thời cung cấp giao diện bản đồ nhúng sạch (`/embed`) đồng bộ đa thiết bị trên **Vercel**.

- **Mốc đóng băng code (Code Freeze):** Chiều Thứ Năm, ngày **03/12/2026**.
- **Mốc demo / bảo vệ trước giảng viên:** Thứ Sáu, ngày **04/12/2026**.

---

## 2. Tác nhân & Hệ thống Tích hợp (Actors & Consumers)

| Tác nhân / Hệ thống | Mục tiêu sử dụng chính | Chế độ giao diện / Giao thức |
| :--- | :--- | :--- |
| **Hành khách / Sinh viên (`PASSENGER`)** | Xem bản đồ các tuyến xe buýt khu vực TP. Thủ Đức, bấm vào trạm xem xe nào sắp tới kèm ETA thực tế, tìm đường giữa 2 trạm và chuyển sang đặt chỗ trên F-BUS. | Trang chính `/` với `TransitSidebar` kiểu MultiGo (có thể thu gọn hoàn toàn thanh Simulator để trải nghiệm 100% như app hành khách). |
| **Người điều hành / Demo (`OPERATOR`)** | Chạy nhiều xe cùng lúc (`"01"`, `"02"`, `"03"`...), tua thời gian `1x / 5x / 10x`, nhảy nhanh tới khung giờ cao điểm Thủ Đức để trình diễn xe tự động kẹt xe, hoặc bấm nút sự cố cưỡng bức (*Kẹt xe*, *Sắp hết xăng*) trước mặt giảng viên. | Thanh `SimulatorDock` trên trang `/` + bảng theo dõi Telemetry Log trực tiếp. |
| **Backend F-BUS (`FBUS_BACKEND`)** | Cung cấp danh sách các chuyến đang chạy kèm danh sách trạm chuẩn từ Supabase PostgreSQL; nhận gói tin tọa độ, vận tốc `km/h`, mức xăng `%`, góc hướng mũi xe và thứ tự trạm mỗi 2 giây. | Giao tiếp HTTP Server-to-Server qua header bảo mật `X-Telemetry-Key` (`localhost:8080` hoặc `https://fbus-shuttle-reservation.onrender.com`). |
| **Frontend F-BUS (`FBUS_FRONTEND`)** | Hiển thị trực tiếp bản đồ xe chạy của một chuyến hoặc một xe cụ thể bên trong màn hình Sinh viên (`/trips`, `/my-tickets`) hoặc Điều phối viên (`/coordinator`) mà không phải viết lại logic MapLibre/OSRM. | Nhúng `<iframe src=".../embed?tripId=...">` (chế độ chỉ đọc, đồng bộ qua Upstash Redis / `BroadcastChannel`) + lắng nghe `window.postMessage`. |

---

## 3. Phạm vi triển khai — Trong phạm vi (In-Scope MVP)

1. **Bản đồ Giao thông TP. Thủ Đức chuẩn MultiGo (`MapCanvas` & `TransitSidebar`):**
   - Sử dụng **MapLibre GL JS** + **OpenFreeMap Vector Tiles** (giao diện Sáng mặc định đồng bộ màu Cam FPT `#f37021` & Navy `#0f172a` của F-BUS, kèm nút chuyển **Dark Radar** cho điều hành).
   - Vẽ đường đi bám sát mặt đường thực tế bằng dữ liệu hình học **OSRM GeoJSON**; phân biệt rõ 3 loại trạm (`PICKUP_POINT`, `METRO_STATION`, `CAMPUS`).
   - Chọn trạm bất kỳ để xem thẻ *"Xe đang tiến về trạm"*: mã xe, vận tốc hiện tại, khoảng cách còn lại và **ETA động** (tự tăng thời gian chờ khi tuyến phía trước có vùng kẹt xe).
   - Hỗ trợ tab **Tìm lộ trình** giữa các trạm trong TP. Thủ Đức kèm nút điều hướng sang trang đặt vé F-BUS.
2. **Bộ máy Vật lý Đa Xe & Nội suy 60fps (`Web Worker` + `@turf/turf`):**
   - Vận hành song song nhiều xe theo `vehicleCode` (`"01"`, `"02"`, `"03"`...).
   - Tách biệt hoàn toàn **Hệ số tua thời gian (`1x / 5x / 10x`)** và **Vận tốc xe báo cáo (`speedKmh`)**: khi tua `10x`, xe trôi nhanh gấp 10 lần trên bản đồ nhưng `speedKmh` gửi về Backend vẫn giữ mức thực tế (~`40 km/h` hoặc `8 km/h` khi kẹt xe).
   - Cập nhật chuẩn `currentStopOrder` (trạm kế tiếp xe đang hướng tới), dừng đón khách tại trạm giữa (`5s` mô phỏng), dừng bến cuối (`10s` mô phỏng) và mặc định bật **Auto-Loop** quay vòng đầu tuyến để thuyết trình liên tục không đứt mạch.
   - Mô phỏng tiêu hao nhiên liệu tự nhiên (`~0.8% / km`, tăng hao `x1.3` khi kẹt xe) kèm nút cưỡng bức **"Sắp hết xăng (`10%`)"** và **"Đổ đầy bình (`100%`)"**.
3. **Đồng hồ Mô phỏng & Tự động Kẹt xe Khung Giờ Cao Điểm TP. Thủ Đức:**
   - Đồng hồ nội bộ múi giờ `Asia/Ho_Chi_Minh` chạy theo hệ số tua `1x / 5x / 10x`, có nút nhảy tức thì tới **Cao điểm Sáng (`07:15`)** và **Cao điểm Chiều (`17:30`)**.
   - Trong khung cao điểm (`07:00–08:30` & `16:30–18:30`), tự động bật lớp phủ **Vùng đỏ điểm nóng kẹt xe (Traffic Hotspots)** tại các nút giao trọng điểm của Thủ Đức (*Ngã tư Thủ Đức*, *Cửa ngõ Vinhomes Grand Park*, *Xa lộ Hà Nội – Suối Tiên / Khu CNC*). Xe đi vào vùng đỏ tự động hạ `speedKmh` xuống `~8 km/h`; thoát vùng đỏ hoặc hết giờ cao điểm tự tăng tốc trở lại `~40 km/h`.
   - Vẫn giữ nút bấm tay cưỡng bức **Kẹt xe (`8 km/h`)** riêng cho từng xe theo yêu cầu demo đột xuất.
4. **Kết nối 2 API REST với Backend F-BUS (Chống CORS, Chống Nghẽn 3s) & Chế độ `Mock ↔ Live`:**
   - Cho phép chuyển đổi nóng trên UI giữa **`Mock Thủ Đức`** (chạy sẵn 6 trạm chuẩn khi chờ API thật) và **`Live Server`** (`localhost:8080` hoặc `onrender.com`, cấu hình `X-Telemetry-Key` qua `.env` hoặc nhập nhanh trong phiên dev).
   - Đồng bộ `GET /api/telemetry/active-trips` mỗi **30 giây** (hoặc nút Refresh tay).
   - Bắn `POST /api/telemetry/ping` mỗi **2 giây/xe** qua Next.js Node.js Proxy với `AbortSignal.timeout(3000)` và khóa `inFlight` chống xếp hàng retry dồn.
5. **Trang Bản đồ Nhúng `/embed` & Đồng bộ Đa Thiết Bị trên Vercel (Upstash Redis):**
   - Xuất trang `/embed?tripId=<uuid>&vehicleCode=<code/>` tối giản (ẩn toàn bộ thanh điều khiển giả lập), đồng bộ trạng thái đoàn xe xuyên thiết bị qua **Upstash Redis** (và `BroadcastChannel` 0ms trên cùng trình duyệt) kèm phát sự kiện `window.postMessage` cho ứng dụng cha.

---

## 4. Ngoài phạm vi — Cắt bỏ để giữ tiến độ (Out-of-Scope)

- **Không kết nối trực tiếp vào cơ sở dữ liệu Supabase PostgreSQL của F-BUS:** Mọi trao đổi dữ liệu trạm và telemetry với F-BUS chỉ đi qua 2 API REST chính thức của Backend Spring Boot.
- **Không tích hợp phần cứng hộp đen GPS/IoT vật lý** (giao thức MQTT, TCP GT06/Traccar).
- **Không xây dựng chức năng Đăng nhập, Mua thẻ tháng hay Đặt ghế PayOS bên trong `GPS-Bus`:** Các nghiệp vụ đặt vé thuộc thẩm quyền của `fbus-shuttle-reservation`.
- **Không định tuyến ngoài phạm vi khu vực TP. Thủ Đức / trục kết nối ĐHQG – Khu CNC – Vinhomes.**

---

## 5. Ràng buộc Kỹ thuật & Quản trị Rủi ro (Constraints & Risk Mitigation)

| Rủi ro thực tế khi Demo & Deploy | Giải pháp kiến trúc triệt để trong `GPS-Bus` |
| :--- | :--- |
| **1. Lỗi chặn CORS từ `SecurityConfig.java` của F-BUS** | Không gọi `fetch` trực tiếp từ trình duyệt sang Spring Boot; toàn bộ request đi qua Next.js Server-side Route Handlers (`/api/fbus/*`) gọi Server-to-Server. |
| **2. Giới hạn Vercel Serverless (300s timeout, ổ cứng `read-only`, không giữ tiến trình ngầm vĩnh viễn)** | Đặt vòng lặp mô phỏng trong **`Web Worker`** phía trình duyệt điều khiển; đóng gói sẵn đường đi OSRM vào `src/data/thuduc-osrm-cache.json` trong Git; dùng **Upstash Redis** (HTTP stateless) để chia sẻ trạng thái cho `/embed`. |
| **3. Trình duyệt Chrome bóp `setInterval` xuống 60s khi ẩn tab lúc chiếu song song 2 màn hình** | Vòng lặp tính toán nằm trong `Web Worker` tách rời main thread, kết hợp tính $\Delta t$ theo mốc thời gian thực (`performance.now()`) để không bị trôi hay khựng vị trí xe. |
| **4. Render Free Tier bị ngủ (Cold-start 30–50s) hoặc mạng hội trường lag làm dồn cục request 2s** | Áp cứng `AbortSignal.timeout(3000)` + cờ `inFlight` riêng từng xe (nếu request trước chưa xong thì bỏ qua nhịp kế tiếp, không retry dồn); xe trên bản đồ vẫn di chuyển mượt 60fps độc lập với độ trễ mạng. |
| **5. Server công cộng `router.project-osrm.org` quá tải (`429`) đúng giờ chấm điểm** | Ưu tiên đọc hình học mặt đường từ bộ cache đóng gói sẵn (`thuduc-osrm-cache.json`); tuyến động mới phát sinh tự lưu cache vào bộ nhớ và có chế độ nối đoạn mượt dự phòng nếu OSRM mất kết nối. |
