# Luồng Nghiệp Vụ, State Machine & Wireframe: GPS-Bus (`docs/ba/02-flows.md`)

> Tài liệu chuẩn hóa từ [01-brief.md](01-brief.md). Tất cả quy tắc khung giờ giao thông và hiển thị sử dụng múi giờ **`Asia/Ho_Chi_Minh` (`UTC+7`)**.

---

## 1. Luồng Nghiệp Vụ Chính (Core Flows)

### Flow 1: Khởi động Hệ thống & Đồng bộ Danh sách Chuyến (`Mock ↔ Live API`)
1. **Người dùng / Người điều hành** mở trang chính `/`.
2. **System** kiểm tra chế độ nguồn dữ liệu hiện tại (`dataSourceMode`):
   - **Chế độ `MOCK` (Mặc định khi chưa cấu hình API thật):** Nạp ngay bộ 3 chuyến mẫu TP. Thủ Đức (`TD-01`, `TD-02`, `TD-03` ứng với xe `"01"`, `"02"`, `"03"`) cùng hình học mặt đường đóng gói sẵn trong `thuduc-osrm-cache.json` (`0ms` độ trễ mạng).
   - **Chế độ `LIVE` (Kết nối Backend F-BUS):** Gọi Next.js Proxy `GET /api/fbus/active-trips` → Proxy gắn header `X-Telemetry-Key` gọi sang Backend F-BUS (`GET /api/telemetry/active-trips`) → lấy danh sách `trips[]` và `stops[]` thật từ Supabase PostgreSQL.
3. Với mỗi chuyến chưa có đường đi trong cache, **System** truy vấn OSRM (`overview=full&geometries=geojson`) theo chuỗi tọa độ các trạm để lấy đường gấp khúc bám mặt đường thật (nếu OSRM lỗi/timeout quá 2.5s thì tự động nối nội suy mượt qua các trạm).
4. Trong chế độ `LIVE`, bộ hẹn giờ tự động gọi lại `GET /api/fbus/active-trips` mỗi **30 giây** (hoặc ngay khi bấm nút **Làm mới chuyến**):
   - Chuyến mới xuất hiện → khởi tạo thêm xe tương ứng ở trạm đầu (`stopOrder = 1`).
   - Chuyến đang chạy tiếp tục giữ nguyên tiến độ `progressKm` hiện tại (không bị giật lùi về vạch xuất phát khi làm mới danh sách).
   - Chuyến đã đóng/hủy (không còn trong `active-trips`) → ngừng bắn ping và ẩn khỏi danh sách đang chạy.

---

### Flow 2: Tra cứu Tuyến, Xem Trạm & ETA Thực Tế Chuẩn MultiGo (`PASSENGER`)
1. **Hành khách** chọn tab **Tra cứu tuyến** trên `TransitSidebar` bên trái → xem danh sách các tuyến đang hoạt động (`TD-01`, `TD-02`, `TD-03`...), số xe đang chạy trên tuyến và tình trạng thông thoáng / kẹt xe.
2. **Hành khách** bấm vào một tuyến (ví dụ `TD-01: Vinhomes Grand Park – FPTU Campus`):
   - Bản đồ thực hiện chuyển cảnh mượt (`flyTo` / `fitBounds`) bao trọn toàn bộ lộ trình tuyến.
   - Đường Polyline của tuyến sáng nổi bật màu Cam FPT (`#f37021`), hiển thị mũi tên hướng di chuyển và các điểm trạm dừng theo thứ tự `stopOrder` (`1 → 2 → 3`).
   - Sidebar mở chi tiết lộ trình dạng timeline dọc, đánh dấu trực quan xe `"01"` đang nằm ở chặng nào.
3. **Hành khách** bấm trực tiếp vào một **Trạm dừng** trên bản đồ (ví dụ *Ga Metro Suối Tiên*):
   - Bản đồ mở Popup **`StopEtaPopup`** ngay trên trạm (tương tự tính năng *"Xem thời gian thực xe đến trạm"* của MultiGo).
   - Liệt kê các xe đang tiến về trạm đó theo khoảng cách gần nhất: `Mã xe ("Xe 01")`, `Vận tốc hiện tại (km/h)`, `Khoảng cách còn lại (km/m)` và **`ETA dự kiến (phút)`** (đã tính cộng thêm độ trễ nếu chặng đường phía trước đi ngang vùng đỏ kẹt xe đang kích hoạt).
4. **Hành khách** bấm vào một **Icon Xe Buýt** trên bản đồ:
   - Mở thẻ trạng thái xe (`Mã xe`, `Tuyến`, `Tốc độ km/h`, `% Xăng`, `Hướng mũi xe °`, `Trạm kế tiếp`) kèm nút bật/tắt **Bám theo xe (`Follow Bus`)** để camera tự trượt theo xe.

---

### Flow 3: Tìm Lộ Trình Thông Minh & Chuyển Sang Đặt Chỗ F-BUS (`PASSENGER`)
1. **Hành khách** chuyển sang tab **Tìm lộ trình** trên `TransitSidebar` → chọn **Điểm đón** và **Điểm đến** từ danh sách trạm TP. Thủ Đức (hoặc click chọn trên bản đồ).
2. **System** lọc toàn bộ các tuyến có đi qua *Điểm đón* với `originStop.stopOrder < destStop.stopOrder`, tính quãng đường chặng và thời gian hành trình dự kiến theo khung giờ hiện tại trên đồng hồ mô phỏng (có cảnh báo nếu lộ trình đi qua vùng điểm nóng giờ cao điểm).
3. **Hành khách** xem danh sách gợi ý lộ trình tối ưu và bấm nút **"Đặt chỗ chuyến này trên F-BUS"** → mở tab chuyển sang giao diện đặt vé `fbus-shuttle-reservation` (`/trips`).

---

### Flow 4: Tua Thời Gian (`1x/5x/10x`) & Tự Động Kẹt Xe Giờ Cao Điểm Thủ Đức (`OPERATOR`)
1. **Người điều hành** mở rộng bảng `SimulatorDock` → bấm **"Chạy tất cả xe"** (hoặc bật từng xe `"01"`, `"02"`, `"03"`).
2. **Web Worker** chạy vòng lặp tính toán vị trí 20Hz (đẩy lên UI nội suy 60fps) và đẩy đồng hồ mô phỏng TP. Thủ Đức tiến lên theo hệ số tua đang chọn (`1x`, `5x`, hoặc `10x`).
3. **Người điều hành** bấm nút tua **`10x`** hoặc bấm nút nhảy nhanh **"Cao điểm Sáng (07:15)"** / **"Cao điểm Chiều (17:30)"**:
   - Đồng hồ lập tức bước vào khung giờ cao điểm (`07:00–08:30` hoặc `16:30–18:30`).
   - Trên bản đồ tự động xuất hiện các **vùng phủ màu đỏ bán trong suốt (`Traffic Hotspots`)** tại *Ngã tư Thủ Đức*, *Cửa ngõ Vinhomes Grand Park* và *Xa lộ Hà Nội – Suối Tiên*.
   - Bất kỳ xe nào đang di chuyển lọt vào bán kính vùng đỏ sẽ **tự động giảm mượt `speedKmh` xuống `~8.0 km/h`**, gắn nhãn cảnh báo `Đang qua điểm kẹt xe`, mức tiêu hao xăng tăng `x1.3` và ETA tới các trạm phía sau tự động cộng thêm số phút trễ.
   - Khi xe đi thoát khỏi vùng đỏ (hoặc đồng hồ trôi qua `08:30` / `18:30`), xe tự động tăng tốc mượt trở lại `avgSpeedKmh` (`~40 km/h`).

---

### Flow 5: Cưỡng Bức Sự Cố Từng Xe & Tự Động Quay Vòng Cuối Tuyến (`OPERATOR`)
1. Khi thuyết trình, giảng viên yêu cầu kiểm tra tức thì một xe cụ thể (ví dụ `Xe 02`) mà không cần đợi tới vùng đỏ:
   - Bấm nút **"Kẹt xe"** trên thẻ `Xe 02` → bật cờ `manualTrafficJam = true` → `speedKmh` hạ ngay về `8.0 km/h` (bấm lần nữa để gỡ sự cố).
   - Bấm nút **"Sắp hết xăng"** trên thẻ `Xe 02` → `fuelLevelPct` hạ tức thì về **`10.0%`**, bật cảnh báo đỏ trên cả thẻ điều khiển, icon xe trên bản đồ và gói tin `/ping` gửi sang Backend F-BUS.
   - Bấm nút **"Đổ đầy 100%"** → `fuelLevelPct` hồi về `100.0%`.
2. Khi xe tiến vào bán kính `30m` của trạm trung gian → chuyển sang trạng thái `DWELLING` dừng đón trả `5 giây` (giờ mô phỏng, `speedKmh = 0`), tăng `currentStopOrder` lên trạm tiếp theo rồi chạy tiếp.
3. Khi xe chạm trạm cuối cùng (ví dụ `FPTU Campus`):
   - Dừng trả khách `10 giây` (giờ mô phỏng).
   - Nếu công tắc **`Auto-Loop`** đang bật (mặc định `ON`): đặt lại xe về trạm đầu (`stopOrder = 1`, `currentStopOrder = 2`) để đoàn xe tiếp tục vận hành xuyên suốt buổi bảo vệ.
   - Nếu `Auto-Loop` tắt (`OFF`): xe chuyển sang `COMPLETED`, dừng tại bến cuối và ngừng bắn `/ping` cho tới khi bấm **Chạy lại**.

---

### Flow 6: Bắn Telemetry 2s (Chống Nghẽn 3s) & Đồng Bộ Bản Đồ Nhúng `/embed`
1. Cứ mỗi **2 giây thời gian thực** (không nhân với hệ số tua `5x/10x`, đảm bảo Backend không bị spam 5–10 request/giây khi tua nhanh):
   - Với từng xe đang ở trạng thái `RUNNING` hoặc `DWELLING`:
     - Nếu chế độ là `LIVE` và `inFlightPing[vehicleCode] === false`: đặt `inFlightPing = true`, gửi `POST /api/fbus/ping` → Next.js Proxy gắn `X-Telemetry-Key` gọi sang Backend F-BUS với `AbortSignal.timeout(3000)`. Khi nhận phản hồi (hoặc quá 3s tự hủy), mở lại `inFlightPing = false` và ghi kết quả vào `TelemetryLogPanel`.
   - Đồng thời, gửi bản chụp toàn đoàn xe (`FleetSnapshot`) lên `/api/fleet/state` (lưu Upstash Redis với `TTL = 60s`) và phát qua `BroadcastChannel("gps-bus-fleet")`.
2. Khi giao diện **F-BUS Shuttle Reservation** nhúng `<iframe src="https://gps-bus.vercel.app/embed?tripId=...">`:
   - Trang `/embed` nhận dữ liệu tức thì qua `BroadcastChannel` (nếu mở cùng trình duyệt demo) và polling nhẹ `/api/fleet/state` mỗi `2 giây` từ Upstash Redis (nếu mở trên máy tính/điện thoại khác), sau đó nội suy vị trí mượt 60fps trên bản đồ sạch và bắn sự kiện `window.postMessage` ra khung cửa sổ cha.

---

## 2. Sơ Đồ Trạng Thái Xe Buýt (Vehicle State Machine)

```mermaid
stateDiagram-v2
    [*] --> IDLE: "Nạp chuyến từ Mock / GET active-trips"
    IDLE --> RUNNING: "Bấm Chạy xe / Chạy tất cả (currentStopOrder = 2)"
    RUNNING --> PAUSED: "Bấm Tạm dừng"
    PAUSED --> RUNNING: "Bấm Tiếp tục"
    RUNNING --> DWELLING: "Cách trạm kế tiếp <= 30m (speedKmh = 0)"
    DWELLING --> RUNNING: "Trạm giữa: hết 5s dừng -> currentStopOrder + 1"
    DWELLING --> COMPLETED: "Trạm cuối: hết 10s dừng & Auto-Loop = OFF"
    DWELLING --> RUNNING: "Trạm cuối: hết 10s dừng & Auto-Loop = ON (Reset về trạm 1)"
    COMPLETED --> RUNNING: "Bấm Chạy lại từ đầu"
```

### Quy tắc Ưu tiên Tính Vận tốc (`effectiveSpeedKmh`)
1. Nếu xe đang `IDLE`, `PAUSED`, `COMPLETED`, hoặc `DWELLING` hoặc hết sạch xăng (`fuelLevelPct <= 0`): `speedKmh = 0.0`.
2. Ngược lại, nếu bật cưỡng bức tay **"Kẹt xe"** (`manualTrafficJam = true`): `speedKmh = 8.0 ± 0.8 km/h`.
3. Ngược lại, nếu Đồng hồ mô phỏng đang trong **Khung giờ cao điểm Thủ Đức** (`07:00–08:30` hoặc `16:30–18:30`) **VÀ** tọa độ xe nằm trong bán kính một **Traffic Hotspot**: `speedKmh = hotspot.congestedSpeedKmh` (`~8.0 ± 1.2 km/h`).
4. Ngược lại (đường thông thoáng): `speedKmh = trip.avgSpeedKmh ± 2.5 km/h` (dao động hình sin tự nhiên để số liệu telemetry sống động như GPS thật).

---

## 3. Wireframe Bố Cục Giao Diện

### 3.1. Màn hình chính `/` (MultiGo Transit Map + Collapsible Simulator Studio)

```text
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ [🚌 GPS-Bus Thủ Đức]  🕒 07:18 (Cao điểm Sáng 🔴) | [1x] [5x] [10x] | [☀️/🌙] [🟢 LIVE] │
├──────────────────────────────┬───────────────────────────────────────────────────────┤
│ [Tra cứu tuyến] [Tìm đường]  │                                                       │
│ ──────────────────────────── │              BẢN ĐỒ VECTOR MAPLIBRE 60FPS             │
│ 🔍 Tìm tuyến hoặc trạm...    │                                                       │
│                              │        [Vinhomes] ━━━(Xe 01 41km/h)━━► 🔴[Suối Tiên]  │
│ ▶ TD-01 • Xe 01    [Đang chạy]│                                         (Vùng kẹt xe) │
│   Vinhomes ➔ FPTU Campus     │                                              │        │
│   ├─ 1. Vinhomes (0.0 km)    │                                              ▼        │
│   ├─ 2. Metro Suối Tiên (~4p)│                                       🏫 [FPTU Campus]│
│   └─ 3. FPTU Campus (8.6 km) │                                                       │
│                              ├───────────────────────────────────────────────────────┤
│ ▷ TD-02 • Xe 02   [Kẹt xe 🔴]│ 🎛️ SIMULATOR STUDIO [Thu gọn ▼]  [▶ Chạy tất cả] [🔁 Loop]│
│   KTX Khu A ➔ FPTU Campus    │ [🌅 Nhảy 07:15] [🌆 Nhảy 17:30] [Nguồn: Mock | Live ⚙] │
│                              │ ┌────────────────────────┐ ┌────────────────────────┐ │
│ ▷ TD-03 • Xe 03   [Xăng 10%⚠️]│ │ Xe 01 (TD-01) • 41km/h │ │ Xe 02 (TD-02) • 8km/h  │ │
│   Ngã tư TĐ ➔ FPTU Campus    │ │ ⛽ 88.5%  Trạm kế: #2  │ │ ⛽ 10.0% ⚠️ Trạm kế: #2│ │
│                              │ │ [🚦Kẹt xe] [⛽Hết xăng]│ │ [🚦Bỏ kẹt] [⛽Đổ 100%] │ │
│                              │ └────────────────────────┘ └────────────────────────┘ │
└──────────────────────────────┴───────────────────────────────────────────────────────┘
```

### 3.2. Màn hình nhúng `/embed?tripId=...&vehicleCode=01` (Chỉ đọc cho F-BUS)

```text
┌──────────────────────────────────────────────────────────────────────┐
│ ┌──────────────────────────────────────┐                             │
│ │ 🚌 Xe 01 • Tuyến TD-01      [LIVE ●] │                             │
│ │ Tốc độ: 42.0 km/h | Xăng: 88.5%     │    BẢN ĐỒ SẠCH MAPLIBRE     │
│ │ Sắp tới: Ga Metro Suối Tiên (~3 phút)│   (Không hiện thanh điều độ)│
│ └──────────────────────────────────────┘                             │
│                    [Vinhomes] ━━━━━🚌━━━━► [Metro Suối Tiên] ➔ [FPTU]│
│                                                           [🎯 Bám xe]│
└──────────────────────────────────────────────────────────────────────┘
```
