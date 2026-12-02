# GPS-Bus — Hệ Thống Bản Đồ Tuyến Buýt Chuẩn MultiGo & Giả Lập Telemetry TP. Thủ Đức

Ứng dụng độc lập kiêm trung tâm bản đồ giao thông công cộng thời gian thực (lấy cảm hứng từ **MultiGo / BusMap**) và bộ giả lập điều độ GPS thông minh tại **TP. Thủ Đức**, kết nối trực tiếp với hệ thống đặt chỗ **[F-BUS Shuttle Reservation](https://github.com/kiethk/fbus-shuttle-reservation)** và triển khai tối ưu trên **Vercel**.

---

## 1. Điểm Nổi Bật Của Hệ Thống

1. **Giao diện Bản đồ Xe Buýt chuẩn MultiGo (`/`):**
   - Bản đồ Vector **MapLibre GL JS + OpenFreeMap** 60fps hoàn toàn miễn phí, không cần API Key.
   - **Sidebar Tra cứu Tuyến & Tìm Lộ Trình:** Xem lộ trình bám sát mặt đường thật (OSRM GeoJSON), danh sách trạm dừng theo thứ tự, tìm tuyến đi giữa các điểm tại TP. Thủ Đức và dẫn link đặt chỗ sang F-BUS.
   - **Theo dõi Xe & Trạm Thời Gian Thực:** Xe buýt di chuyển nội suy mượt 60fps, xoay đầu xe theo góc `headingDeg`; bấm vào trạm xem danh sách xe sắp đến kèm khoảng cách và **ETA thực tế** (tự động cộng thêm độ trễ khi kẹt xe).
2. **Simulator Studio & Tự Động Kẹt Xe Giờ Cao Điểm TP. Thủ Đức:**
   - Chạy đồng thời nhiều xe (`"01"`, `"02"`, `"03"`...), hỗ trợ tua thời gian **`1x / 5x / 10x`** (tách biệt hệ số tua với vận tốc thực tế `speedKmh` bắn về Backend).
   - **Đồng hồ mô phỏng (`UTC+7`) + Vùng đỏ điểm nóng kẹt xe tự động:** Khi đồng hồ rơi vào khung cao điểm sáng (`07:00–08:30`) hoặc chiều (`16:30–18:30`), các nút giao trọng điểm (Ngã tư Thủ Đức, Cửa ngõ Vinhomes Grand Park, Xa lộ Hà Nội – Suối Tiên) tự động bật cảnh báo đỏ; xe đi vào vùng đỏ tự giảm tốc xuống `~8 km/h`.
   - Hỗ trợ nút cưỡng bức sự cố tức thì cho từng xe lúc thuyết trình: **Kẹt xe (`8 km/h`)**, **Sắp hết xăng (`10%`)**, **Đổ đầy bình (`100%`)** và **Auto-Loop cuối tuyến**.
3. **Giao tiếp Liên Server với F-BUS & Chia Sẻ Bản Đồ Nhúng (`/embed`):**
   - Kết nối Server-to-Server qua Next.js BFF Proxy (miễn nhiễm 100% lỗi CORS và bảo mật khóa `X-Telemetry-Key`):
     - `GET /api/telemetry/active-trips` (mỗi 30s hoặc bấm Refresh)
     - `POST /api/telemetry/ping` (mỗi 2s/xe, timeout cứng 3s, chống xếp hàng retry dồn)
   - Cung cấp route nhúng sạch **`/embed?tripId=<uuid>&vehicleCode=01`** đồng bộ xuyên thiết bị qua **Upstash Redis** (tự động fallback về `BroadcastChannel` khi chạy local) và phát sự kiện `window.postMessage` ra trang cha F-BUS.

---

## 2. Kiến Trúc Tổng Quan

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                         GPS-Bus (Vercel / Localhost)                       │
│                                                                            │
│  ┌──────────────────────────┐       ┌───────────────────────────────────┐  │
│  │ Giao diện MultiGo (/)    │◄─────►│ Web Worker Physics & Clock Engine │  │
│  │ + Simulator Studio Dock  │  60Hz │ (Turf.js + Rush-Hour Hotspots)    │  │
│  └────────────┬─────────────┘       └─────────────────┬─────────────────┘  │
│               │ BroadcastChannel (Local 0ms)          │ Mỗi 2s / 30s       │
│               ▼                                       ▼                    │
│  ┌──────────────────────────┐       ┌───────────────────────────────────┐  │
│  │ Trang nhúng (/embed)     │◄─────►│ Next.js Node.js API Route Proxy   │  │
│  │ (iframe + postMessage)   │ Poll  │ (/api/fbus/* & /api/fleet/state)  │  │
│  └──────────────────────────┘       └────────┬─────────────────┬────────┘  │
└──────────────────────────────────────────────┼─────────────────┼───────────┘
                                               │                 │
                       X-Telemetry-Key (REST)  │                 │ Snapshot JSON
                       GET /active-trips (30s) │                 │ (TTL 60s)
                       POST /ping (2s, TO 3s)  ▼                 ▼
                            ┌─────────────────────────┐   ┌──────────────┐
                            │ F-BUS Backend (Render)  │   │ Upstash Redis│
                            │ Spring Boot + Supabase  │   │ (Cross-device│
                            └─────────────────────────┘   │ /embed Sync) │
                                                          └──────────────┘
```

---

## 3. Tài Liệu Dự Án (`docs/`)

Trước khi phát triển tính năng, vui lòng đọc bộ tài liệu đặc tả chuẩn hóa:

1. [docs/ba/01-brief.md](docs/ba/01-brief.md) — Tóm tắt mục tiêu, vai trò, phạm vi MVP & quản trị rủi ro.
2. [docs/ba/02-flows.md](docs/ba/02-flows.md) — Luồng nghiệp vụ, State Machine vòng đời xe & Wireframe giao diện.
3. [docs/ba/03-spec.md](docs/ba/03-spec.md) — Đặc tả kỹ thuật: Mô hình dữ liệu, Công thức vật lý, API Contracts & User Stories.
4. [docs/ba/04-tasks.md](docs/ba/04-tasks.md) — Kế hoạch chia 12 Tasks (`T-01` → `T-12`) đồng bộ với GitHub Project #5.
5. [docs/superpowers/specs/2026-12-02-gps-bus-design.md](docs/superpowers/specs/2026-12-02-gps-bus-design.md) — Tài liệu Thiết kế Kiến trúc Hệ thống chi tiết.
6. [AGENTS.md](AGENTS.md) — Quy ước cấu trúc code, ràng buộc Vercel Serverless & đồng bộ GitHub Project #5.

---

## 4. Biến Môi Trường Dự Kiến (`.env.local`)

```env
# Kết nối Backend F-BUS Shuttle Reservation
FBUS_API_BASE_URL=https://fbus-shuttle-reservation.onrender.com
FBUS_TELEMETRY_KEY=your_secret_telemetry_key_here

# Liên kết điều hướng đặt chỗ trên giao diện F-BUS
NEXT_PUBLIC_FBUS_WEB_URL=https://fbus-shuttle-reservation.vercel.app

# (Tùy chọn) Upstash Redis để đồng bộ trang /embed xuyên nhiều máy tính/điện thoại trên Vercel
# Nếu để trống khi chạy local, hệ thống tự động dùng RAM + BroadcastChannel
UPSTASH_REDIS_REST_URL=
UPSTASH_REDIS_REST_TOKEN=
```

---

## 5. Quy Trình Làm Việc Với Git & GitHub Project #5

- **Board quản lý tiến độ:** [GitHub Project #5 — GPS-Bus](https://github.com/users/NguyenThanh111/projects/5)
- **Repository:** [NguyenThanh111/GPS-Bus](https://github.com/NguyenThanh111/GPS-Bus)
- **Quy tắc phân nhánh:**
  ```bash
  git checkout dev
  git pull origin dev
  git checkout -b feat/t01-nextjs-foundation
  ```
  Sau khi hoàn thành và pass `npm run lint && npm test && npm run build`, tạo Pull Request vào nhánh **`dev`** (nhánh `main` chỉ dùng để release lên Vercel phục vụ demo).
