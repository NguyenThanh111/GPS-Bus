# Đặc Tả Kỹ Thuật Chi Tiết — GPS-Bus (`docs/ba/03-spec.md`)

> Nguồn: [01-brief.md](01-brief.md) & [02-flows.md](02-flows.md).
> Múi giờ chuẩn cho đồng hồ mô phỏng & khung giờ cao điểm: **`Asia/Ho_Chi_Minh` (`UTC+7`)**.

---

## Phần A — Mô Hình Dữ Liệu & Dữ Liệu Chuẩn TP. Thủ Đức

### A.1. TypeScript Interfaces Cốt Lõi (`src/types/telemetry.ts`)

```ts
export type StopKind = "PICKUP_POINT" | "METRO_STATION" | "CAMPUS";

export interface TripStop {
  stopOrder: number;
  locationId: string;
  name: string;
  kind: StopKind;
  lat: number;
  lng: number;
  distanceFromStartKm: number;
}

export interface ActiveTrip {
  tripId: string;
  routeCode: string;
  routeName: string;
  vehicleCode: string;
  avgSpeedKmh: number;
  fuelCostPerKm: number;
  fuelLevelPct: number;
  departureTime: string; // ISO 8601 UTC
  stops: TripStop[];
}

export interface TelemetryPingPayload {
  tripId: string;
  vehicleCode: string;
  lat: number;
  lng: number;
  speedKmh: number;
  fuelLevelPct: number;
  currentStopOrder: number;
  headingDeg: number; // Integer 0..359
}

export type VehicleRunStatus = "IDLE" | "RUNNING" | "PAUSED" | "DWELLING" | "COMPLETED";

export interface VehicleSimState extends TelemetryPingPayload {
  routeCode: string;
  routeName: string;
  status: VehicleRunStatus;
  progressKm: number;
  totalDistanceKm: number;
  manualTrafficJam: boolean;
  inRushHourHotspotId: string | null;
  lowFuelWarning: boolean; // true khi fuelLevelPct <= 15
  etaToNextStopSec: number | null;
  updatedAtMs: number;
}

export interface TrafficHotspot {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  congestedSpeedKmh: number;
}

export interface FleetSnapshot {
  simulatedTimeIso: string;
  timeScale: 1 | 5 | 10;
  isRushHour: boolean;
  dataSourceMode: "MOCK" | "LIVE";
  vehicles: VehicleSimState[];
  updatedAtIso: string;
}
```

### A.2. Danh Mục 6 Tọa Độ Trạm Chuẩn TP. Thủ Đức (`src/data/thuduc-stops.ts`)

| Mã nội bộ | Tên trạm (`name`) | Phân loại (`kind`) | Vĩ độ (`lat`) | Kinh độ (`lng`) |
| :--- | :--- | :--- | :---: | :---: |
| `LOC-VGP` | Vinhomes Grand Park | `PICKUP_POINT` | `10.8428` | `106.8396` |
| `LOC-KTXA` | KTX Khu A ĐHQG | `PICKUP_POINT` | `10.8783` | `106.8069` |
| `LOC-NTTD` | Ngã tư Thủ Đức | `PICKUP_POINT` | `10.8495` | `106.7717` |
| `LOC-MST` | Ga Metro Suối Tiên | `METRO_STATION` | `10.8669` | `106.8027` |
| `LOC-MKCNC` | Ga Metro Khu CNC | `METRO_STATION` | `10.8550` | `106.7897` |
| `LOC-FPTU` | FPTU Campus (Khu CNC) | `CAMPUS` | `10.8411` | `106.8099` |

### A.3. Danh Mục 3 Chuyến Mock Mặc Định (`MOCK_ACTIVE_TRIPS`)

1. **`TD-01` (`vehicleCode: "01"` — `avgSpeedKmh: 40.0`, `fuelLevelPct: 95.0`):**
   - `1` Vinhomes Grand Park → `2` Ga Metro Suối Tiên → `3` FPTU Campus (Khu CNC).
2. **`TD-02` (`vehicleCode: "02"` — `avgSpeedKmh: 38.0`, `fuelLevelPct: 86.0`):**
   - `1` KTX Khu A ĐHQG → `2` Ga Metro Suối Tiên → `3` Ga Metro Khu CNC → `4` FPTU Campus (Khu CNC).
3. **`TD-03` (`vehicleCode: "03"` — `avgSpeedKmh: 42.0`, `fuelLevelPct: 78.0`):**
   - `1` Ngã tư Thủ Đức → `2` Ga Metro Khu CNC → `3` FPTU Campus (Khu CNC).

### A.4. Danh Mục 3 Điểm Nóng Kẹt Xe Giờ Cao Điểm (`THUDUC_HOTSPOTS`)

- **Khung giờ cao điểm tự động kích hoạt (`UTC+7`):**
  - Cao điểm Sáng: **`07:00` – `08:30`**
  - Cao điểm Chiều: **`16:30` – `18:30`**
- **Tọa độ vùng điểm nóng:**
  1. `HS-NTTD` — **Nút giao Ngã tư Thủ Đức:** `(10.8495, 106.7717)`, bán kính `650m`, vận tốc kẹt `7.5 km/h`.
  2. `HS-XLHN-ST` — **Cửa ngõ Xa lộ Hà Nội – Suối Tiên / Khu CNC:** `(10.8620, 106.7980)`, bán kính `700m`, vận tốc kẹt `8.0 km/h`.
  3. `HS-VGP-NX` — **Đường Nguyễn Xiển – Cửa ngõ Vinhomes Grand Park:** `(10.8435, 106.8315)`, bán kính `600m`, vận tốc kẹt `8.5 km/h`.

---

## Phần B — Công Thức Vật Lý, Tiêu Hao Xăng & ETA Động

1. **Bước nhảy quãng đường tách biệt với `speedKmh` báo cáo:**
   - Gọi $\Delta t_{\text{real}}$ (giây) là khoảng thời gian thực giữa 2 tick Worker (`~0.05s` ở 20Hz), `timeScale` $\in \{1, 5, 10\}$:
     $$\Delta t_{\text{sim}} = \Delta t_{\text{real}} \times \text{timeScale}$$
     $$\Delta d_{\text{km}} = \frac{\text{effectiveSpeedKmh}}{3600} \times \Delta t_{\text{sim}}$$
   - Tọa độ `(lat, lng)` lấy từ `turf.along(routeLineString, progressKm, { units: "kilometers" })`.
   - Góc hướng mũi xe `headingDeg`: tính bằng `turf.bearing(p1, p2)` giữa vị trí hiện tại và điểm phía trước `15m` trên polyline, chuẩn hóa về số nguyên `[0, 359]` theo công thức `(Math.round(bearing) + 360) % 360`.
2. **Tiêu hao nhiên liệu (`fuelLevelPct`):**
   - Hệ số kẹt xe $k_{\text{jam}} = 1.3$ khi `effectiveSpeedKmh <= 12`, ngược lại $k_{\text{jam}} = 1.0$.
   - Mức giảm mỗi bước: $\Delta \text{fuel} = \Delta d_{\text{km}} \times 0.8 \times k_{\text{jam}}$, giới hạn trong đoạn `[0.0, 100.0]`, làm tròn 1 chữ số thập phân khi gửi `/ping`.
3. **Tính ETA thực tế đến trạm bất kỳ có `stopOrder >= currentStopOrder`:**
   - Chia phần polyline từ `progressKm` đến `targetStop.distanceFromStartKm` thành các đoạn nhỏ `100m`.
   - Mỗi đoạn nằm trong vùng Hotspot đang kích hoạt (hoặc khi xe đang bật `manualTrafficJam`) được tính với vận tốc `8.0 km/h`; các đoạn thông thoáng tính với `trip.avgSpeedKmh`, cộng thêm `5s` cho mỗi trạm dừng trung gian ở giữa.

---

## Phần C — Hợp Đồng API (API Contracts) & User Stories

### C.1. API Kết Nối Giữa `GPS-Bus` (Next.js BFF Proxy) và `F-BUS Backend`

| Endpoint nội bộ `GPS-Bus` | Đích gọi sang `F-BUS Backend` | Chu kỳ & Quy tắc bảo vệ |
| :--- | :--- | :--- |
| `GET /api/fbus/active-trips` | `GET {FBUS_BASE_URL}/api/telemetry/active-trips` | Kẹp header `X-Telemetry-Key`. Timeout `5000ms`. Trả danh sách `trips[]` chuẩn hóa. |
| `POST /api/fbus/ping` | `POST {FBUS_BASE_URL}/api/telemetry/ping` | Kẹp header `X-Telemetry-Key`. **`AbortSignal.timeout(3000)`**, trả `200 { forwarded: true, latencyMs }` hoặc `504/502 { forwarded: false, error }` mà không làm sập Worker. |
| `GET / POST /api/fleet/state` | Upstash Redis (`gps-bus:fleet:snapshot`, `EX 60`) hoặc RAM local | `POST` ghi snapshot đoàn xe mỗi 2s; `GET` cho trang `/embed` đọc xuyên thiết bị (`Cache-Control: no-store`). |

### C.2. Hợp Đồng Nhúng `/embed` & `window.postMessage`

- **URL:** `/embed?tripId=<uuid>&vehicleCode=<string>&theme=light|dark&follow=true|false` (tất cả query đều không bắt buộc; nếu truyền `tripId` hoặc `vehicleCode` thì bản đồ chỉ lọc và zoom vào chuyến/xe đó).
- **Sự kiện `postMessage` gửi lên cửa sổ cha (`window.parent.postMessage` mỗi 2s):**
  ```json
  {
    "source": "gps-bus-embed",
    "type": "GPS_BUS_TELEMETRY_UPDATE",
    "timestamp": "2026-12-03T07:15:02.000Z",
    "vehicles": [
      {
        "tripId": "uuid",
        "vehicleCode": "01",
        "lat": 10.845,
        "lng": 106.825,
        "speedKmh": 42.0,
        "fuelLevelPct": 88.5,
        "currentStopOrder": 2,
        "headingDeg": 270,
        "etaToNextStopSec": 195
      }
    ]
  }
  ```

---

### C.3. Đặc Tả User Stories & Acceptance Criteria

#### US-01: Hiển thị Bản đồ Giao thông TP. Thủ Đức & Tra cứu Tuyến kiểu MultiGo | `P0`
- **AC-1:** Mở `/` hiển thị bản đồ Vector TP. Thủ Đức mượt mà không cần API Key, hỗ trợ chuyển đổi giao diện Sáng (F-BUS Orange `#f37021`) và Dark Radar.
- **AC-2:** Chọn một tuyến trong `TransitSidebar` tự zoom bao quát lộ trình, vẽ Polyline bám sát đường thật (không cắt ngang tòa nhà) và hiển thị đúng thứ tự các trạm dừng.

#### US-02: Xem Xe Sắp Đến Trạm & ETA Động Theo Thời Gian Thực | `P0`
- **AC-1:** Bấm vào một trạm trên bản đồ mở popup liệt kê các xe đang hướng tới trạm đó kèm mã xe, khoảng cách còn lại, vận tốc và số phút ETA.
- **AC-2:** Khi xe đi vào vùng kẹt xe hoặc bật nút "Kẹt xe", số phút ETA tại các trạm phía trước tự động tăng tương ứng.

#### US-03: Tìm Lộ Trình Thông Minh Giữa Các Trạm & Dẫn Link Đặt Chỗ F-BUS | `P1`
- **AC-1:** Chọn *Điểm đón* và *Điểm đến* hợp lệ trả về danh sách các tuyến đi qua đúng chiều `stopOrder` tăng dần kèm thời gian di chuyển dự kiến.
- **AC-2:** Nút *"Đặt chỗ trên F-BUS"* mở đúng đường dẫn trang `/trips` của `fbus-shuttle-reservation`.

#### US-04: Mô Phỏng Đa Xe Bám Đường Thật & Nội Suy 60fps | `P0`
- **AC-1:** Chạy đồng thời tối thiểu 3 xe (`"01"`, `"02"`, `"03"`) trượt mượt 60fps trên bản đồ, icon xe xoay đúng góc hướng di chuyển `headingDeg` (`0–359°`).
- **AC-2:** Khi rời trạm 1 đi trạm 2, `currentStopOrder` mang giá trị `2`; chạm trạm giữa dừng `5s` mô phỏng; chạm bến cuối dừng `10s` và tự quay vòng nếu bật `Auto-Loop`.

#### US-05: Tua Thời Gian (`1x/5x/10x`) & Tự Động Kẹt Xe Giờ Cao Điểm Thủ Đức | `P0`
- **AC-1:** Chuyển sang `5x` hoặc `10x` làm xe và đồng hồ mô phỏng trôi nhanh gấp 5–10 lần, nhưng giá trị `speedKmh` trong gói tin `/ping` vẫn giữ vận tốc thực tế (~`40 km/h`, không vọt lên `200–400 km/h`).
- **AC-2:** Khi đồng hồ mô phỏng rơi vào `07:00–08:30` hoặc `16:30–18:30` (hoặc bấm nút nhảy nhanh `07:15` / `17:30`), bản đồ hiển thị 3 vùng đỏ Hotspot Thủ Đức; xe đi vào vùng đỏ tự động hạ `speedKmh` xuống `~8 km/h` và tự hồi về `~40 km/h` khi thoát vùng đỏ.

#### US-06: Cưỡng Bức Sự Cố Từng Xe (*Kẹt Xe*, *Sắp Hết Xăng*, *Đổ Đầy 100%*) | `P0`
- **AC-1:** Bấm nút *"Kẹt xe"* trên thẻ của xe bất kỳ làm riêng xe đó hạ `speedKmh` về `~8 km/h` ngay lập tức (các xe khác không bị ảnh hưởng).
- **AC-2:** Bấm nút *"Sắp hết xăng"* hạ ngay `fuelLevelPct` của xe đó xuống `10.0%` và hiện cảnh báo nhiên liệu thấp; bấm *"Đổ đầy 100%"* khôi phục về `100.0%`.

#### US-07: Đồng Bộ `active-trips` (30s) & Bắn `ping` (2s) Chống Nghẽn Sang F-BUS | `P0`
- **AC-1:** Chuyển sang chế độ `LIVE` gọi thành công `GET /api/telemetry/active-trips` qua BFF Proxy kèm `X-Telemetry-Key` mỗi 30s (hoặc khi bấm Refresh) mà không gặp lỗi CORS trên trình duyệt.
- **AC-2:** Mỗi xe đang chạy bắn `POST /api/telemetry/ping` đúng chu kỳ 2s thời gian thực với đầy đủ 8 trường chuẩn; nếu Backend phản hồi quá `3s`, request tự hủy và không xếp hàng gây dồn cục ở các chu kỳ tiếp theo.

#### US-08: Chia Sẻ Bản Đồ Nhúng `/embed` Đồng Bộ Đa Thiết Bị Qua Upstash Redis | `P0`
- **AC-1:** Mở `/embed?vehicleCode=01` ẩn hoàn toàn bảng điều khiển `SimulatorDock`, chỉ hiển thị bản đồ sạch + thẻ HUD gọn của xe `"01"` và phát sự kiện `window.postMessage` ra khung cha.
- **AC-2:** Khi cấu hình Upstash Redis trên Vercel, mở `/embed` trên một trình duyệt/thiết bị thứ hai vẫn nhìn thấy đoàn xe di chuyển khớp với bảng điều khiển trong độ trễ `<= 2.5s`; khi chạy local không cấu hình Redis, vẫn đồng bộ bình thường qua RAM + `BroadcastChannel`.

---

## Phần D — Ma Trận Đối Chiếu Phạm Vi vs. User Stories

| Hạng mục In-Scope (`01-brief.md`) | User Story đáp ứng | Mức ưu tiên |
| :--- | :--- | :---: |
| 1. Bản đồ MultiGo TP. Thủ Đức, ETA trạm & Tìm đường | `US-01`, `US-02`, `US-03` | `P0` / `P1` |
| 2. Bộ máy vật lý đa xe 60fps, `currentStopOrder`, xăng & Auto-Loop | `US-04`, `US-06` | `P0` |
| 3. Đồng hồ mô phỏng, tua `1x/5x/10x` & Kẹt xe tự động giờ cao điểm | `US-05` | `P0` |
| 4. Kết nối 2 API REST F-BUS (`active-trips` 30s, `ping` 2s chống nghẽn) | `US-07` | `P0` |
| 5. Trang nhúng `/embed` + Upstash Redis + `postMessage` | `US-08` | `P0` |
