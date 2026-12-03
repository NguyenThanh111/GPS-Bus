# Luồng Nghiệp Vụ, State Machine & Wireframe: GPS-Bus (`docs/ba/02-flows.md`)

> Tài liệu chuẩn hóa từ [01-brief.md](01-brief.md). Tất cả quy tắc khung giờ giao thông và hiển thị sử dụng múi giờ **`Asia/Ho_Chi_Minh` (`UTC+7`)**.

---

## 1. Luồng Nghiệp Vụ Chính (Core Flows)

### Flow 1: Khởi động Hệ thống & Đồng bộ Danh sách Chuyến (`Mock ↔ Live API`)
1. **Người dùng / Người điều hành** mở trang chính `/`.
2. **System** kiểm tra chế độ nguồn dữ liệu hiện tại (`dataSourceMode`) và tăng bộ đếm **`modeEpoch`** mỗi khi gạt `Mock ↔ Live` (mọi phản hồi bất đồng bộ cũ có `epoch !== modeEpoch` đều bị hủy bỏ để tránh ghi đè trạng thái khi người dùng gạt nhanh):
   - **Chế độ `MOCK` (Mặc định khi chưa cấu hình API thật):** Nạp ngay bộ 3 chuyến mẫu TP. Thủ Đức (`TD-01`, `TD-02`, `TD-03` ứng với xe `"01"`, `"02"`, `"03"`) cùng hình học mặt đường đóng gói sẵn trong `thuduc-osrm-cache.json` (`0ms` độ trễ mạng; tổng cộng đóng gói sẵn **7 tuyến**: 3 tuyến Mock + 4 cặp tuyến thẳng 2 trạm của F-BUS).
   - **Chế độ `LIVE` (Kết nối Backend F-BUS):** Gọi Next.js Proxy `GET /api/fbus/active-trips` → Proxy gắn header `X-Telemetry-Key` gọi sang Backend F-BUS (`GET /api/telemetry/active-trips`) → chuẩn hóa phòng thủ (`id ?? tripId`) lấy danh sách `trips[]` và `stops[]` thật từ Supabase PostgreSQL.
3. Với mỗi chuyến chưa có đường đi trong cache, **System** truy vấn OSRM (`overview=full&geometries=geojson`) theo chuỗi tọa độ các trạm để lấy đường gấp khúc bám mặt đường thật (nếu OSRM lỗi/timeout quá 2.5s thì tự động nối nội suy mượt qua các trạm). Khoảng cách tích lũy `distanceFromStartKm` của từng trạm và `totalDistanceKm` được tính bằng tổng Haversine dọc theo `routeLineString.coordinates` (`0.00m` sai số trượt).
4. Trong chế độ `LIVE`, bộ hẹn giờ tự động gọi lại `GET /api/fbus/active-trips` mỗi **30 giây** (hoặc ngay khi bấm nút **Làm mới chuyến**):
   - Chuyến mới xuất hiện → khởi tạo thêm xe tương ứng ở trạm đầu (`stopOrder = 1`).
   - Chuyến đang chạy (`tripId` trùng khớp) → **bảo toàn toàn bộ trạng thái động của Worker** gồm `progressKm`, `status`, `remainingDwellSec`, `currentStopOrder`, `fuelLevelPct`, `manualTrafficJam` (không bị reset hay giật lùi khi làm mới danh sách).
   - Chuyến đã đóng/hủy (không còn trong `active-trips` khi HTTP `200 OK`) → ngừng bắn ping và ẩn khỏi danh sách đang chạy.
   - Nếu `active-trips` trả lỗi **`5xx` / timeout / lỗi mạng** → **giữ nguyên đoàn xe hiện tại** (không xóa trắng bản đồ) và hiện cảnh báo trạng thái nhẹ trong `SimulatorDock`.

---

### Flow 2: Tra cứu Tuyến, Xem Trạm & ETA Thực Tế Chuẩn MultiGo (`PASSENGER`)
1. **Hành khách** chọn tab **Tra cứu tuyến** trên `TransitSidebar` bên trái → xem danh sách các tuyến đang hoạt động (`TD-01`, `TD-02`, `TD-03`...), số xe đang chạy trên tuyến và tình trạng thông thoáng / kẹt xe.
2. **Hành khách** bấm vào một tuyến (ví dụ `TD-01: Vinhomes Grand Park – FPTU Campus`):
   - Bản đồ thực hiện chuyển cảnh mượt (`flyTo` / `fitBounds`) bao trọn toàn bộ lộ trình tuyến.
   - Đường Polyline của tuyến sáng nổi bật màu Cam FPT (`#f37021`), hiển thị mũi tên hướng di chuyển và các điểm trạm dừng theo thứ tự `stopOrder` (`1 → 2 → 3`).
   - Sidebar mở chi tiết lộ trình dạng timeline dọc, đánh dấu trực quan xe `"01"` đang nằm ở chặng nào.
3. **Hành khách** bấm trực tiếp vào một **Trạm dừng** trên bản đồ (ví dụ *Ga Metro Suối Tiên*):
   - Bản đồ mở Popup hợp nhất **`StopEtaPopup`** ngay trên trạm (tương tự tính năng *"Xem thời gian thực xe đến trạm"* của MultiGo).
   - Liệt kê các xe đang tiến về trạm đó theo khoảng cách gần nhất: `Mã xe ("Xe 01")`, `Vận tốc hiện tại (km/h)`, `Khoảng cách còn lại (km/m)` và **`ETA dự kiến (phút)`** (đã tính cộng thêm `remainingDwellSec` nếu xe đang `DWELLING` và độ trễ nếu chặng đường phía trước đi ngang vùng đỏ kẹt xe đang kích hoạt).
   - Kèm sẵn 2 nút tác vụ nhanh **`[Đi từ đây]`** và **`[Đến đây]`** để điền trực tiếp trạm vào tab **Tìm lộ trình** (thống nhất duy nhất một hành vi click trạm, không xung đột chế độ).
4. **Hành khách** bấm vào một **Icon Xe Buýt** trên bản đồ:
   - Mở thẻ trạng thái xe (`Mã xe`, `Tuyến`, `Tốc độ km/h`, `% Xăng`, `Hướng mũi xe °`, `Trạm kế tiếp`) kèm nút bật/tắt **Bám theo xe (`Follow Bus`)** để camera tự trượt theo xe. Chế độ `Follow Bus` chỉ tự hủy khi người dùng chủ động kéo/zoom bản đồ (`Boolean(e.originalEvent) === true`), không bị hủy bởi lệnh `easeTo`/`flyTo` tự động.

---

### Flow 3: Tìm Lộ Trình Thông Minh & Chuyển Sang Đặt Chỗ F-BUS (`PASSENGER`)
1. **Hành khách** chuyển sang tab **Tìm lộ trình** trên `TransitSidebar` → chọn **Điểm đón** và **Điểm đến** từ danh sách trạm TP. Thủ Đức (hoặc bấm trực tiếp nút **`[Đi từ đây]`** / **`[Đến đây]`** ngay trong `StopEtaPopup` trên bản đồ).
2. **System** lọc toàn bộ các tuyến có đi qua *Điểm đón* với `originStop.stopOrder < destStop.stopOrder`, tính quãng đường chặng và thời gian hành trình dự kiến theo khung giờ hiện tại trên đồng hồ mô phỏng (có cảnh báo nếu lộ trình đi qua vùng điểm nóng giờ cao điểm).
3. **Hành khách** xem danh sách gợi ý lộ trình tối ưu và bấm nút **"Đặt chỗ chuyến này trên F-BUS"** → mở tab chuyển sang giao diện đặt vé `fbus-shuttle-reservation` (`/trips`).

---

### Flow 4: Tua Thời Gian (`1x/5x/10x`) & Tự Động Kẹt Xe Giờ Cao Điểm Thủ Đức (`OPERATOR`)
1. **Người điều hành** mở rộng bảng `SimulatorDock` → bấm **"Chạy tất cả xe"** (hoặc bật từng xe `"01"`, `"02"`, `"03"`).
2. **Web Worker** chạy vòng lặp tính toán vị trí 20Hz dùng `dtRealSec = Math.min(dt, 0.25)` từ `performance.now()` (tách biệt với đồng hồ hệ thống, đẩy lên UI nội suy 60fps) và đẩy đồng hồ mô phỏng TP. Thủ Đức tiến lên theo hệ số tua đang chọn (`1x`, `5x`, hoặc `10x`).
3. **Người điều hành** bấm nút tua **`10x`** hoặc bấm nút nhảy nhanh **"Cao điểm Sáng (07:15)"** / **"Cao điểm Chiều (17:30)"**:
   - Đồng hồ lập tức bước vào khung giờ cao điểm nửa mở **`[07:00, 08:30)`** hoặc **`[16:30, 18:30)`** (tính bằng toán số nguyên thuần `UTC+7`, độc lập hoàn toàn với `TZ=UTC` của máy chủ/trình duyệt).
   - Trên bản đồ tự động xuất hiện các **vùng phủ màu đỏ bán trong suốt (`Traffic Hotspots`)** (đa giác 64 đỉnh chuẩn mét) tại *Ngã tư Thủ Đức*, *Cửa ngõ Vinhomes Grand Park* và *Xa lộ Hà Nội – Suối Tiên*.
   - Bất kỳ xe nào đang di chuyển lọt vào bán kính vùng đỏ sẽ **hạ bước tức thì vận tốc mục tiêu xuống `hotspot.congestedSpeedKmh` (`~8.0 km/h`)**, gắn nhãn cảnh báo `Đang qua điểm kẹt xe`, mức tiêu hao xăng tăng `x1.3` và ETA tới các trạm phía sau tự động cộng thêm số phút trễ.
   - Khi xe đi thoát khỏi vùng đỏ (hoặc đồng hồ trôi tới `08:30` / `18:30`), xe lập tức khôi phục vận tốc mục tiêu về `avgSpeedKmh` (`~40 km/h`).

---

### Flow 5: Cưỡng Bức Sự Cố Từng Xe, Cạn Xăng 0% & Tự Động Quay Vòng Cuối Tuyến (`OPERATOR`)
1. Khi thuyết trình, giảng viên yêu cầu kiểm tra tức thì một xe cụ thể (ví dụ `Xe 02`) mà không cần đợi tới vùng đỏ:
   - Bấm nút **"Kẹt xe"** trên thẻ `Xe 02` → bật cờ `manualTrafficJam = true` → vận tốc mục tiêu hạ ngay tức thì về `8.0 km/h` (bấm lần nữa để gỡ sự cố).
   - Bấm nút **"Sắp hết xăng"** trên thẻ `Xe 02` → `fuelLevelPct` hạ tức thì về **`10.0%`**, bật cảnh báo đỏ trên cả thẻ điều khiển, icon xe trên bản đồ và gói tin `/ping` gửi sang Backend F-BUS.
   - Bấm nút **"Đổ đầy 100%"** → `fuelLevelPct` hồi về `100.0%` (nếu xe đang dừng vì cạn xăng `0%`, xe tiếp tục vận hành ngay).
2. **Phát hiện chạm trạm bằng cắt cung 1D (1D Arc-Length Crossing):** Khi xe đi qua ngưỡng trạm tiếp theo theo điều kiện **`prevProgressKm < stop.distanceFromStartKm && nextProgressKm >= stop.distanceFromStartKm`** (thay cho bán kính 2D `<= 30m` dễ trượt khi tua `10x`) → khóa vị trí tại đúng `stop.distanceFromStartKm`, chuyển sang trạng thái `DWELLING` dừng đón trả **`5 giây`** (giờ mô phỏng, `speedKmh = 0`), tăng `currentStopOrder` lên trạm tiếp theo rồi chạy tiếp.
3. **Quy tắc Cạn Xăng (`0%`) — Kể cả khi `Auto-Loop = ON`:**
   - Nhiên liệu nội bộ tính bằng `float64` (chỉ làm tròn 1 chữ số thập phân ở đầu ra UI & `/ping`).
   - Khi `fuelLevelPct <= 0`: **giữ nguyên xe dừng hẳn (`speedKmh = 0`)**, gắn nhãn đỏ **`"Hết xăng (0%)"`** kèm nút thao tác 1 chạm **`"Đổ đầy 100%"`** ngay trên thẻ xe (không tự động đổ xăng hay chạy tiếp dù `Auto-Loop = ON`).
   - Khi bấm **`"Chạy lại từ đầu"`**, hệ thống khôi phục lại mức nhiên liệu mặc định ban đầu của chuyến và đưa xe về trạm 1.
4. Khi xe chạm trạm cuối cùng (ví dụ `FPTU Campus`):
   - Dừng trả khách **`10 giây`** (giờ mô phỏng).
   - Nếu công tắc **`Auto-Loop`** đang bật (mặc định `ON`) và xe còn xăng (`fuelLevelPct > 0`): đặt lại xe về trạm đầu (`stopOrder = 1`, `progressKm = 0`, `currentStopOrder = 2`) để đoàn xe tiếp tục vận hành xuyên suốt buổi bảo vệ. Trên bản đồ 60fps, khi `nextProgressKm < prevProgressKm`, marker nhảy tức thì (instant snap) về trạm 1 trong 1 khung hình thay vì trượt ngược băng qua thành phố.
   - Nếu `Auto-Loop = ON` nhưng xe vừa cạn xăng tại bến cuối (`fuelLevelPct <= 0`): thoát `DWELLING` và giữ xe dừng tại bến cuối (`speedKmh = 0`, nhãn đỏ `"Hết xăng (0%)"` + nút `"Đổ đầy 100%"`); khi bấm `"Đổ đầy 100%"` xe lập tức quay vòng về trạm 1 (instant snap) và chạy tiếp, hoặc bấm `"Chạy lại từ đầu"` để khôi phục xăng mặc định và quay về trạm 1.
   - Nếu `Auto-Loop` tắt (`OFF`): xe chuyển sang `COMPLETED`, dừng tại bến cuối và ngừng bắn `/ping` cho tới khi bấm **Chạy lại từ đầu**.

---

### Flow 6: Bắn Telemetry 2s (Chống Nghẽn 3s) & Đồng Bộ Bản Đồ Nhúng `/embed`
1. Cứ mỗi **2 giây thời gian thực** (không nhân với hệ số tua `5x/10x`, đảm bảo Backend không bị spam 5–10 request/giây khi tua nhanh):
   - Với từng xe đang ở trạng thái `RUNNING` hoặc `DWELLING`:
     - Nếu chế độ là `LIVE` và **`inFlight[tripId] === false`**: đặt `inFlight[tripId] = true`, gửi `POST /api/fbus/ping` → Next.js Proxy gắn `X-Telemetry-Key` gọi sang Backend F-BUS với `AbortSignal.timeout(3000)` (xử lý an toàn cả body rỗng `204`). Khi nhận phản hồi (hoặc quá 3s tự hủy), mở lại `inFlight[tripId] = false` và ghi kết quả vào `TelemetryLogPanel`. Nếu gặp **5 lần liên tiếp `401/403`**, tự động tạm dừng bắn ping và hiện cảnh báo cập nhật key.
   - Đồng thời, gửi bản chụp toàn đoàn xe (`FleetSnapshot` kèm `writerId` và danh sách `routes[]`) lên `POST /api/fleet/state` (lưu Upstash Redis `TTL = 60s` có `try/catch` timeout `1500ms` fallback RAM + heartbeat **45s** khi rảnh để giữ lease `writerId`) và phát qua `BroadcastChannel("gps-bus-fleet")`.
2. Khi giao diện **F-BUS Shuttle Reservation** nhúng `<iframe src="https://gps-bus.vercel.app/embed?tripId=...">`:
   - Trang `/embed` **luôn polling `GET /api/fleet/state` mỗi `2 giây`** (bắt buộc do cơ chế Chrome PSL Storage/BroadcastChannel Partitioning cô lập iframe cross-site trên `*.vercel.app`), kết hợp lắng nghe `BroadcastChannel("gps-bus-fleet")` như lớp tăng tốc tức thì khi cùng origin; sau đó nội suy vị trí mượt 60fps trên bản đồ sạch và bắn sự kiện `window.postMessage` ra khung cửa sổ cha.

---

## 2. Sơ Đồ Trạng Thái Xe Buýt (Vehicle State Machine)

```mermaid
stateDiagram-v2
    [*] --> IDLE: "Nạp chuyến từ Mock / GET active-trips"
    IDLE --> RUNNING: "Bấm Chạy xe / Chạy tất cả (currentStopOrder = 2)"
    RUNNING --> PAUSED: "Bấm Tạm dừng"
    PAUSED --> RUNNING: "Bấm Tiếp tục"
    RUNNING --> RUNNING: "fuelLevelPct <= 0 -> Dừng (speedKmh = 0, nhãn 'Hết xăng (0%)', đợi 'Đổ đầy 100%')"
    RUNNING --> DWELLING: "Cắt cung 1D: prevProgressKm < stop.distanceFromStartKm && nextProgressKm >= stop.distanceFromStartKm (speedKmh = 0)"
    DWELLING --> RUNNING: "Trạm giữa: hết 5s dừng -> currentStopOrder + 1"
    DWELLING --> COMPLETED: "Trạm cuối: hết 10s dừng & Auto-Loop = OFF"
    DWELLING --> RUNNING: "Trạm cuối: hết 10s dừng, Auto-Loop = ON & fuel > 0 (Reset trạm 1, instant snap)"
    DWELLING --> RUNNING: "Trạm cuối: hết 10s dừng, Auto-Loop = ON & fuel <= 0 -> Dừng (speedKmh = 0, 'Hết xăng (0%)', chờ 'Đổ đầy 100%' để reset trạm 1)"
    COMPLETED --> RUNNING: "Bấm Chạy lại từ đầu (khôi phục xăng mặc định)"
```

### Quy tắc Ưu tiên Tính Vận tốc Mục Tiêu Tức Thì (`effectiveSpeedKmh`)
Áp dụng **bước chuyển tức thì theo mức ưu tiên** (không trễ quán tính kéo dài gây sai lệch test/demo):
1. Nếu xe đang `IDLE`, `PAUSED`, `COMPLETED`, `DWELLING`, hoặc hết sạch xăng (`fuelLevelPct <= 0`): **`speedKmh = 0.0`** (nếu `fuelLevelPct <= 0` hiển thị nhãn đỏ `"Hết xăng (0%)"` + nút `"Đổ đầy 100%"`).
2. Ngược lại, nếu bật cưỡng bức tay **"Kẹt xe"** (`manualTrafficJam = true`): **`speedKmh = 8.0 ± 0.8 km/h`**.
3. Ngược lại, nếu Đồng hồ mô phỏng đang trong **Khung giờ cao điểm Thủ Đức** (`[07:00, 08:30)` hoặc `[16:30, 18:30)` tính theo phút nguyên `UTC+7`) **VÀ** tọa độ xe nằm trong bán kính một **Traffic Hotspot**: **`speedKmh = hotspot.congestedSpeedKmh` (`~8.0 ± 1.2 km/h`)**.
4. Ngược lại (đường thông thoáng): **`speedKmh = trip.avgSpeedKmh ± 2.5 km/h`** (dao động hình sin tự nhiên để số liệu telemetry sống động như GPS thật).

---

## 3. Wireframe Bố Cục Giao Diện

> **Quy tắc giao diện (`DESIGN.md`):** 0% emoji trên DOM thực tế — toàn bộ biểu tượng dùng `lucide-react` hoặc SVG tối giản; các ký hiệu dạng `[Icon]` bên dưới chỉ là vị trí đặt icon.

### 3.1. Màn hình chính `/` (MultiGo Transit Map + Collapsible Simulator Studio)

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│ [Logo] GPS-Bus Thủ Đức  [Clock] 07:18 (Cao điểm Sáng) | [1x][5x][10x] | [Theme] [LIVE] │
├──────────────────────────────┬─────────────────────────────────────────────────────────┤
│ [Tra cứu tuyến] [Tìm đường]  │                                                         │
│ ──────────────────────────── │               BẢN ĐỒ VECTOR MAPLIBRE 60FPS              │
│ [Search] Tìm tuyến/trạm...   │                                                         │
│                              │        [Vinhomes] ===(Xe 01 41km/h)==> (Vùng kẹt xe)    │
│ > TD-01 • Xe 01   [Đang chạy]│                                          [Suối Tiên]    │
│   Vinhomes -> FPTU Campus    │                                               |         │
│   |- 1. Vinhomes (0.0 km)    │                                               v         │
│   |- 2. Metro Suối Tiên (~4p)│                                       [FPTU Campus]     │
│   `- 3. FPTU Campus (8.6 km) │                                                         │
│                              ├─────────────────────────────────────────────────────────┤
│ > TD-02 • Xe 02     [Kẹt xe] │ SIMULATOR STUDIO [Thu gọn]    [Chạy tất cả] [Auto-Loop] │
│   KTX Khu A -> FPTU Campus   │ [Nhảy 07:15] [Nhảy 17:30]     [Nguồn: Mock | Live]      │
│                              │ ┌─────────────────────────┐ ┌─────────────────────────┐ │
│ > TD-03 • Xe 03 [Hết xăng 0%]│ │ Xe 01 (TD-01) • 41 km/h │ │ Xe 03 (TD-03) • 0 km/h  │ │
│   Ngã tư TĐ -> FPTU Campus   │ │ Xăng: 88.5% • Trạm #2   │ │ Hết xăng (0%) • Trạm #2 │ │
│                              │ │ [Kẹt xe] [Sắp hết xăng] │ │ [Kẹt xe] [Đổ đầy 100%]  │ │
│                              │ └─────────────────────────┘ └─────────────────────────┘ │
└──────────────────────────────┴─────────────────────────────────────────────────────────┘
```

### 3.2. Màn hình nhúng `/embed?tripId=...&vehicleCode=01` (Chỉ đọc cho F-BUS)

```text
┌──────────────────────────────────────────────────────────────────────┐
│ ┌──────────────────────────────────────┐                             │
│ │ [Bus] Xe 01 • Tuyến TD-01     [LIVE] │                             │
│ │ Tốc độ: 42.0 km/h | Xăng: 88.5%     │    BẢN ĐỒ SẠCH MAPLIBRE     │
│ │ Sắp tới: Ga Metro Suối Tiên (~3 phút)│   (Không hiện thanh điều độ)│
│ └──────────────────────────────────────┘                             │
│                    [Vinhomes] =====[01]====> [Metro Suối Tiên] -> [FPTU]
│                                                          [Bám theo xe]
└──────────────────────────────────────────────────────────────────────┘
```
