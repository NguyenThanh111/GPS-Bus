# Kế Hoạch Chia Task & Đồng Bộ GitHub Project #5 — GPS-Bus (`docs/ba/04-tasks.md`)

> Nguồn: [01-brief.md](01-brief.md), [02-flows.md](02-flows.md), [03-spec.md](03-spec.md).
> Stack: **Next.js 15** (App Router, Node.js Runtime → Vercel) | **MapLibre GL JS + Turf.js** | **Web Worker Engine** | **Upstash Redis** (Cross-device `/embed` Sync).
> Quản lý tiến độ: **[GitHub Project #5 (`@NguyenThanh111's GPS-Bus`)](https://github.com/users/NguyenThanh111/projects/5)**.

---

## 1. Lộ Trình Cột Mốc (Milestone Plan)

| Giai đoạn | Mục tiêu cốt lõi | Kết quả kiểm chứng |
| :--- | :--- | :--- |
| **Chặng 1 — Nền tảng & Bộ máy Vật lý (`T-01` → `T-04`)** | Khởi tạo khung Next.js 15, đóng gói dữ liệu 6 trạm + đường OSRM Thủ Đức, hoàn thiện Web Worker chạy đa xe, tua `1x/5x/10x`, tự động kẹt xe giờ cao điểm & sự cố xăng. | Unit test bộ máy vật lý pass 100%; tách biệt chuẩn `timeScale` và `speedKmh`. |
| **Chặng 2 — Giao tiếp Liên Server & Đồng bộ State (`T-05` → `T-06`)** | Xây dựng BFF Proxy kết nối 2 API của `fbus-shuttle-reservation` (`active-trips` 30s, `ping` 2s timeout 3s chống dồn) và kho snapshot Upstash Redis + `BroadcastChannel`. | Test gọi Mock/Live mượt, không lỗi CORS, ngắt đúng 3s khi giả lập mạng treo. |
| **Chặng 3 — Giao diện MultiGo, Studio & `/embed` (`T-07` → `T-11`)** | Dựng bản đồ MapLibre 60fps, Popup ETA trạm, `TransitSidebar` 2 tab, `SimulatorDock` điều khiển trực quan và trang nhúng `/embed` cho F-BUS. | Giao diện đồng bộ màu Cam FPT `#f37021`, xe xoay hướng mượt, `/embed` chạy độc lập. |
| **Chặng 4 — Kiểm thử, CI/CD & Deploy Vercel (`T-12`)** | Hoàn tất bộ test tự động, cấu hình GitHub Actions CI (`lint + test + build`) và deploy Production lên Vercel trước giờ Code Freeze chiều 03/12/2026. | URL Vercel chạy ổn định cả `/` lẫn `/embed`, sẵn sàng kịch bản demo ngày 04/12/2026. |

---

## 2. Bảng Phân Rã 12 Tasks Chi Tiết (Ánh xạ 1-1 lên GitHub Issues & Project #5)

| Mã | User Story | Tên Issue trên GitHub | Priority | Size | Est (h) | Phụ thuộc | Tiêu chí hoàn thành (Done Criteria) |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| `T-01` | `US-01` | Khởi tạo Next.js 15, TypeScript, Tailwind v4 & Design Tokens F-BUS (`#f37021` + Liquid Glass) | `P0` | `S` | `2` | — | `npm run dev` & `npm run build` xanh; cấu hình sẵn biến màu Cam FPT, Navy, font Inter/Plus Jakarta Sans và `.env.local.example`. |
| `T-02` | `US-01`, `US-04` | Xây dựng dữ liệu 6 trạm chuẩn TP. Thủ Đức, 3 vùng Hotspot kẹt xe & đóng gói sẵn GeoJSON đường đi OSRM | `P0` | `S` | `2` | `T-01` | Có đủ 6 tọa độ trạm, 3 chuyến mẫu `TD-01..03`, 3 vùng Hotspot và file `thuduc-osrm-cache.json` bám sát đường thật Thủ Đức. |
| `T-03` | `US-04` | Bộ máy vật lý `Web Worker` + Turf.js (nội suy tọa độ, `headingDeg`, `currentStopOrder`, hao xăng & Auto-Loop) | `P0` | `M` | `4` | `T-02` | Chạy song song nhiều xe mượt mà; tính đúng góc `0..359°`, dừng trạm giữa `5s`, bến cuối `10s`, Auto-Loop và hao xăng `0.8%/km`. |
| `T-04` | `US-05`, `US-06` | Đồng hồ mô phỏng `UTC+7`, bộ tua `1x/5x/10x`, tự động kẹt xe giờ cao điểm Thủ Đức & nút cưỡng bức sự cố | `P0` | `M` | `3` | `T-03` | Tua `10x` không làm vọt `speedKmh`; nhảy giờ `07:15`/`17:30` tự kích hoạt vùng kẹt xe `~8 km/h`; nút *Kẹt xe / Hết xăng 10% / Đổ 100%* ăn ngay. |
| `T-05` | `US-07` | Tầng BFF API Proxy kết nối F-BUS (`GET /active-trips` 30s & `POST /ping` 2s, `X-Telemetry-Key`, timeout 3s chống dồn) | `P0` | `M` | `3` | `T-01`, `T-03` | Gọi Server-to-Server sang `fbus` không bị CORS; giữ khóa `inFlight` theo từng `vehicleCode`, hủy request quá 3s không xếp hàng dồn. |
| `T-06` | `US-08` | Đồng bộ trạng thái đoàn xe đa thiết bị qua Upstash Redis (`/api/fleet/state` + fallback `BroadcastChannel` local) | `P1` | `S` | `2` | `T-03` | Có Redis env thì đọc/ghi snapshot TTL 60s xuyên thiết bị; để trống env khi chạy local tự động chạy qua RAM + `BroadcastChannel` không lỗi. |
| `T-07` | `US-01` | Bản đồ nền `MapCanvas` (MapLibre GL JS + OpenFreeMap Sáng/Dark Radar), vẽ Polyline tuyến, trạm dừng & vùng đỏ Hotspot | `P0` | `M` | `4` | `T-02` | Render bản đồ Vector không cần API key; đổi mượt Light/Dark; nổi bật tuyến đang chọn, phân biệt 3 loại icon trạm và vùng phủ đỏ giờ cao điểm. |
| `T-08` | `US-02`, `US-04` | Render đoàn xe nội suy 60fps trên Map, xoay hướng mũi xe, chế độ *Follow Bus* & Popup ETA xe đến trạm | `P0` | `M` | `4` | `T-03`, `T-07` | Xe trượt êm không giật cục mỗi 2s; bấm trạm hiện danh sách xe sắp tới + ETA động tăng khi kẹt xe; bấm xe bật được camera bám theo. |
| `T-09` | `US-01`, `US-03` | `TransitSidebar` chuẩn MultiGo: Tab *Tra cứu tuyến* (timeline trạm) & Tab *Tìm lộ trình thông minh* (kèm link đặt chỗ F-BUS) | `P1` | `M` | `3` | `T-07`, `T-08` | Lọc/tìm tuyến mượt, bấm tuyến `flyTo` chuẩn; chọn điểm đi/đến gợi ý đúng tuyến có `stopOrder` hợp lệ và mở đúng link `/trips` của F-BUS. |
| `T-10` | `US-05`, `US-06`, `US-07` | Bảng điều khiển `SimulatorDock` thu gọn: quản lý đa xe (`01`, `02`, `03`...), gạt `Mock ↔ Live API` & bảng Telemetry Log | `P0` | `M` | `3` | `T-04`, `T-05` | Đóng/mở gọn gàng; chỉnh được URL/Key dev, gạt nóng `Mock ↔ Live`, điều khiển từng xe và xem log 20 gói `/ping` gần nhất kèm độ trễ `ms`. |
| `T-11` | `US-08` | Trang nhúng độc lập `/embed` (`?tripId=&vehicleCode=`) sạch gọn + phát `window.postMessage` sang F-BUS | `P0` | `S` | `2.5` | `T-06`, `T-08` | Nhúng qua `<iframe>` hiển thị bản đồ sạch + HUD tốc độ/xăng/ETA, lọc đúng `tripId`/`vehicleCode` và bắn `postMessage` mỗi 2s ra trang cha. |
| `T-12` | All | Kiểm thử tự động (Unit test Physics, RushHour, Anti-pileup), GitHub Actions CI & hướng dẫn Deploy Vercel | `P1` | `S` | `2` | `T-01`..`T-11` | Bộ unit test + `npm run lint` + `npm run build` tự động chạy xanh trên GitHub Actions khi push/PR vào `dev` và `main`. |

> **Tổng khối lượng ước tính:** `34.5 giờ` (8 tasks `P0`, 4 tasks `P1`).
