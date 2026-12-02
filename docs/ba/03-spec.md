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
  distanceFromStartKm: number; // Cumulative Haversine along routeLineString.coordinates (0.00m drift)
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
  nextStopName: string | null;
  status: VehicleRunStatus;
  remainingDwellSec: number; // 0 khi không ở trạng thái DWELLING (dùng cộng ETA trên UI & /embed)
  progressKm: number;
  totalDistanceKm: number;
  manualTrafficJam: boolean;
  inRushHourHotspotId: string | null;
  lowFuelWarning: boolean; // true khi fuelLevelPct < 15.0 (khớp F-BUS lowFuelAlert)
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

export interface FleetSnapshotRoute {
  tripId: string;
  routeCode: string;
  routeName: string;
  stops: TripStop[];
}

export interface FleetSnapshot {
  writerId?: string;
  simulatedTimeIso: string;
  timeScale: 1 | 5 | 10;
  isRushHour: boolean;
  dataSourceMode: "MOCK" | "LIVE";
  routes: FleetSnapshotRoute[];
  vehicles: VehicleSimState[];
  updatedAtIso: string;
}
```

### A.2. Danh Mục 7 Tọa Độ Trạm Chuẩn TP. Thủ Đức (`src/data/thuduc-stops.ts`)

| Mã nội bộ | Tên trạm (`name`) | Phân loại (`kind`) | Vĩ độ (`lat`) | Kinh độ (`lng`) |
| :--- | :--- | :--- | :---: | :---: |
| `LOC-VGP` | Vinhomes Grand Park | `PICKUP_POINT` | `10.8428` | `106.8396` |
| `LOC-KTXA` | KTX Khu A ĐHQG | `PICKUP_POINT` | `10.8783` | `106.8069` |
| `LOC-KTXB` | KTX Khu B ĐHQG | `PICKUP_POINT` | `10.8821` | `106.7826` |
| `LOC-NTTD` | Ngã tư Thủ Đức | `PICKUP_POINT` | `10.8495` | `106.7717` |
| `LOC-MST` | Ga Metro Suối Tiên | `METRO_STATION` | `10.8669` | `106.8027` |
| `LOC-MKCNC` | Ga Metro Khu CNC | `METRO_STATION` | `10.8550` | `106.7897` |
| `LOC-FPTU` | FPTU Campus (Khu CNC) | `CAMPUS` | `10.8411` | `106.8099` |

- **Từ điển bí danh trạm (`STATION_ALIASES`):** Chuẩn hóa không phân biệt hoa thường / dấu tiếng Việt các tên trạm từ Backend F-BUS (ví dụ `"KTX Khu B"`, `"Vinhomes"`, `"FPT University"`, `"Nga tu Thu Duc"`, `"Metro Suoi Tien"`...) về đúng mã chuẩn `LOC-*` để khớp chính xác tuyến pre-baked trong `thuduc-osrm-cache.json`.

### A.3. Danh Mục 3 Chuyến Mock Mặc Định & 29 Tuyến Pre-Baked (`thuduc-osrm-cache.json`)

1. **`TD-01` (`vehicleCode: "01"` — `avgSpeedKmh: 40.0`, `fuelLevelPct: 95.0`):**
   - `1` Vinhomes Grand Park → `2` Ga Metro Suối Tiên → `3` FPTU Campus (Khu CNC).
2. **`TD-02` (`vehicleCode: "02"` — `avgSpeedKmh: 38.0`, `fuelLevelPct: 86.0`):**
   - `1` KTX Khu A ĐHQG → `2` Ga Metro Suối Tiên → `3` Ga Metro Khu CNC → `4` FPTU Campus (Khu CNC).
3. **`TD-03` (`vehicleCode: "03"` — `avgSpeedKmh: 42.0`, `fuelLevelPct: 78.0`):**
   - `1` Ngã tư Thủ Đức → `2` Ga Metro Khu CNC → `3` FPTU Campus (Khu CNC).
4. **3 tuyến chiều về Mock (`TD-01-OUT`..`TD-03-OUT`) + 4 cặp 2 trạm + toàn bộ 20 tuyến F-BUS `FB-01-IN/OUT`..`FB-09-IN/OUT`, `FB-01E-IN/OUT` & `LEGACY` (tổng **29 tuyến** pre-bake sẵn trong `thuduc-osrm-cache.json` để cả chế độ `MOCK` lẫn `LIVE` đạt `0ms` offline hit).**

### A.4. Danh Mục 3 Điểm Nóng Kẹt Xe Giờ Cao Điểm (`THUDUC_HOTSPOTS`) & Bản Đồ Vector

- **Khung giờ cao điểm nửa mở (`UTC+7`, toán phút nguyên thuần độc lập `TZ=UTC`):**
  - Tính phút trong ngày theo công thức `minutesUtc7 = ((Math.floor(epochMs / 60000) + 420) % 1440 + 1440) % 1440`.
  - Cao điểm Sáng: **`[07:00, 08:30)`** (`420 <= minutesUtc7 < 510`).
  - Cao điểm Chiều: **`[16:30, 18:30)`** (`990 <= minutesUtc7 < 1110`).
- **Tọa độ vùng điểm nóng (vẽ bằng đa giác 64 đỉnh chuẩn mét `turf.circle(..., { steps: 64, units: "meters" })`):**
  1. `HS-NTTD` — **Nút giao Ngã tư Thủ Đức:** `(10.8495, 106.7717)`, bán kính `650m`, vận tốc kẹt `7.5 km/h`.
  2. `HS-XLHN-ST` — **Cửa ngõ Xa lộ Hà Nội – Suối Tiên / Khu CNC:** `(10.8620, 106.7980)`, bán kính `700m`, vận tốc kẹt `8.0 km/h`.
  3. `HS-VGP-NX` — **Đường Nguyễn Xiển – Cửa ngõ Vinhomes Grand Park:** `(10.8435, 106.8315)`, bán kính `600m`, vận tốc kẹt `8.5 km/h`.
- **Cấu hình MapLibre + OpenFreeMap (bắt buộc):**
  - Chỉ sử dụng style **`positron`** (Sáng) và **`dark`** (Dark Radar) từ `tiles.openfreemap.org/styles/{positron|dark}` (**KHÔNG** dùng `dark-matter` vì trả `404`).
  - Mọi MapLibre `symbol` layer bắt buộc khai báo `"text-font": ["Noto Sans Bold"]`.
  - Mọi custom sources/layers (tuyến đường, trạm, hotspot) phải được khôi phục trong sự kiện `map.on("style.load", ...)` mỗi khi đổi Light/Dark.

---

## Phần B — Công Thức Vật Lý, Tiêu Hao Xăng, ETA Động & Nội Suy 60fps

1. **Bước nhảy quãng đường, 1D Arc-Length Crossing & `headingDeg`:**
   - Gọi $\Delta t_{\text{real}} = \min(\Delta t, 0.25)$ (giây) đo từ `performance.now()` (tách khỏi nhảy giờ hệ thống và kẹp tối đa `0.25s` tránh nhảy vọt khi chuyển tab), `timeScale` $\in \{1, 5, 10\}$:
     $$\Delta t_{\text{sim}} = \Delta t_{\text{real}} \times \text{timeScale}$$
     $$\Delta d_{\text{km}} = \frac{\text{effectiveSpeedKmh}}{3600} \times \Delta t_{\text{sim}}$$
   - Vận tốc mục tiêu `effectiveSpeedKmh` áp dụng **bước nhảy tức thì theo ưu tiên** (`0` → `manualTrafficJam: 8.0` → `hotspot` → `avgSpeedKmh`), đồng thời kẹp vận tốc kẹt xe / điểm nóng **`<= 11.5 km/h`** (đảm bảo luôn `< 12.0 km/h` để khớp tuyệt đối cờ `trafficJamAlert` của F-BUS).
   - Toàn bộ `stop.distanceFromStartKm` và `totalDistanceKm` được tính bằng tổng Haversine tích lũy dọc theo `routeLineString.coordinates` (đảm bảo `0.00m` sai số trượt).
   - **Phát hiện chạm trạm (1D Arc-Length Crossing):** kích hoạt `DWELLING` khi `prevProgressKm < stop.distanceFromStartKm && nextProgressKm >= stop.distanceFromStartKm` (thay cho bán kính 2D `<= 30m`), neo xe tại đúng `stop.distanceFromStartKm`.
   - Tọa độ `(lat, lng)` lấy từ `turf.along(routeLineString, progressKm, { units: "kilometers" })`.
   - **Góc hướng mũi xe `headingDeg`:** tính bằng `turf.bearing(p1, p2)` giữa vị trí hiện tại và điểm phía trước `15m` trên polyline; khi cách bến cuối `< 15m` (cận `totalDistanceKm`), tự động chuyển sang **nhìn lùi `15m`** (`turf.bearing(pBack15m, pCurrent)`). Chuẩn hóa về số nguyên `[0, 359]` bằng công thức **`((Math.round(bearing) % 360) + 360) % 360`**.
2. **Tiêu hao nhiên liệu (`fuelLevelPct`) & Quy tắc Cạn Xăng `0%`:**
   - Lưu trữ nội bộ dạng `float64` (tránh sai số làm tròn tích lũy ở tick 20Hz); **chỉ làm tròn 1 chữ số thập phân** tại biên đầu ra `/ping` và UI bằng công thức `fuel <= 0 ? 0 : Math.max(0.1, Number(fuel.toFixed(1)))` (đảm bảo `0.0%` chỉ xuất hiện khi xe thực sự cạn xăng và dừng hẳn, tránh hiện giả `"Hết xăng (0%)"` khi `0 < fuel < 0.05`).
   - Hệ số kẹt xe $k_{\text{jam}} = 1.3$ khi `effectiveSpeedKmh < 12.0`, ngược lại $k_{\text{jam}} = 1.0$; cờ `lowFuelWarning` bật nghiêm ngặt khi `fuelLevelPct < 15.0` (khớp `lowFuelAlert` trên F-BUS).
   - **Chuẩn hóa `fuelCostPerKm` (Handoff F-BUS):** F-BUS trả `fuelCostPerKm` theo đơn vị VNĐ/km (`2200`–`4200`). Hàm `resolveFuelBurnPctPerKm(v)` giữ nguyên nếu `0 < v <= 20` (Mock `0.8%/km`), còn nếu `v > 20` quy đổi về `clamp((v / 4200) * 0.8, 0.2, 2.5)` `%/km` (giữ nguyên giá trị thô trên `ActiveTrip` để hiển thị). Mức giảm mỗi bước: $\Delta \text{fuel} = \Delta d_{\text{km}} \times \text{burnPctPerKm} \times k_{\text{jam}}$, kẹp trong `[0.0, 100.0]`.
   - **Cạn xăng (`fuelLevelPct <= 0`):** giữ xe dừng hẳn (`speedKmh = 0`), hiển thị nhãn đỏ **`"Hết xăng (0%)"`** kèm nút 1 chạm **`"Đổ đầy 100%"`** (không tự đổ xăng dù `Auto-Loop = ON`, kể cả nếu vừa chạm bến cuối); bấm **`"Chạy lại từ đầu"`** khôi phục mức xăng mặc định ban đầu của chuyến.
3. **Tính ETA thực tế đến trạm bất kỳ có `stopOrder >= currentStopOrder`:**
   - Chia phần polyline từ `progressKm` đến `targetStop.distanceFromStartKm` thành các đoạn nhỏ `100m`.
   - Mỗi đoạn nằm trong vùng Hotspot đang kích hoạt (hoặc khi xe đang bật `manualTrafficJam`) được tính với vận tốc `8.0 km/h`; các đoạn thông thoáng tính với `trip.avgSpeedKmh`, cộng thêm `5s` cho mỗi trạm dừng trung gian ở giữa và **cộng thêm `remainingDwellSec`** nếu xe đang ở trạng thái `DWELLING`.
4. **Quy tắc Nội suy 60fps & MapLibre Marker:**
   - Nội suy `headingDeg` theo góc ngắn nhất (shortest-angle lerp qua mốc `359° ↔ 0°`).
   - Khi Auto-Loop reset (`nextProgressKm < prevProgressKm`), nhảy tức thì (instant snap) trong 1 khung hình thay vì trượt ngược.
   - **Cấm** gắn CSS `transform` / `transition-transform` lên DOM node ngoài của `maplibregl.Marker`; chỉ xoay `<svg>` mũi tên bên trong và giữ nhãn pill `vehicleCode` nằm ngang (`0deg`).
   - Chỉ hủy chế độ `Follow Bus` khi sự kiện kéo/zoom bản đồ xuất phát từ người dùng (`Boolean(e.originalEvent) === true`).

---

## Phần C — Hợp Đồng API (API Contracts) & User Stories

### C.1. API Kết Nối Giữa `GPS-Bus` (Next.js BFF Proxy) và `F-BUS Backend`

| Endpoint nội bộ `GPS-Bus` | Đích gọi sang `F-BUS Backend` | Chu kỳ & Quy tắc bảo vệ |
| :--- | :--- | :--- |
| `GET /api/fbus/active-trips` | `GET {FBUS_BASE_URL}/api/telemetry/active-trips` | Kẹp header `X-Telemetry-Key` (không bao giờ đính kèm `FBUS_TELEMETRY_KEY` server nếu override `baseUrl` khác mặc định). Timeout `5000ms`. Áp dụng **SSRF `baseUrl` allowlist** (`new URL()`, cấm userinfo `@`, chỉ cho phép `FBUS_API_BASE_URL` cấu hình, `https://*.onrender.com`, `https://*.vercel.app`, và `http://localhost:*`/`127.0.0.1:*` khi `NODE_ENV !== "production"`). Chuẩn hóa linh hoạt `{ trips }` / `{ data }` / `[...]`, `tripId ?? id`, không yêu cầu `generatedAt` hay `estimatedOffsetMins`; khử trùng theo `vehicleCode` (tối đa 1 chuyến chính gần `now` nhất/xe, ưu tiên `FB-*` hơn `LEGACY` khi hòa) và trả `{ trips, allTrips, fetchedAtIso }`. Khi `5xx`/timeout giữ nguyên đoàn xe hiện tại; làm mới `30s` bảo toàn trạng thái động; dùng **`modeEpoch`** chống ghi đè khi gạt `Mock ↔ Live`. |
| `POST /api/fbus/ping` | `POST {FBUS_BASE_URL}/api/telemetry/ping` | Kẹp header `X-Telemetry-Key` (không rò rỉ key server sang custom `baseUrl`), áp dụng SSRF `baseUrl` allowlist (`new URL()`), validate đủ 8 trường (cho phép `0.0`), **`AbortSignal.timeout(3000)`**, khóa **`inFlight[tripId]`**, đọc `await res.text()` trước `JSON.parse` để xử lý an toàn `200`/`202`/`204` body rỗng. Tự tạm dừng bắn ping sau **5 lần liên tiếp `401/403`** cho đến khi cập nhật key. |
| `GET / POST /api/fleet/state` | Upstash Redis (`gps-bus:fleet:snapshot`, `EX 60`) hoặc RAM local (`globalThis.__gpsBusFleetSnapshot`) | Mọi thao tác Upstash bọc trong **`try/catch` với timeout `1500ms`** tự động fallback RAM (không bao giờ trả `500`). Hỗ trợ **`writerId` lease (`6s` active window)** — trả `409 { activeWriter: true }` cho passive writer cạnh tranh trừ khi lease hết hạn, trùng `writerId`, nâng cấp snapshot toàn bộ đứng yên (`all-idle`), hoặc truyền `forceTakeover: true` + **heartbeat `45s`** khi đoàn xe đứng yên. `GET` trả `Cache-Control: no-store`. |

### C.2. Hợp Đồng Nhúng `/embed` & `window.postMessage`

- **URL:** `/embed?tripId=<uuid>&vehicleCode=<encoded>&theme=light|dark&follow=true|false` (mọi query đều không bắt buộc; luôn mã hóa `encodeURIComponent(vehicleCode)` khi tạo link).
- **Ràng buộc Next.js & Iframe:**
  - Bọc component dùng `useSearchParams()` trong `<Suspense>` (kèm skeleton fallback) để `next build` đạt chuẩn App Router.
  - Cấu hình header `Content-Security-Policy: frame-ancestors 'self' http://localhost:3000 https://fbus-shuttle-reservation.vercel.app https://*.vercel.app` trong `next.config.ts` cho `/embed` (và **không** đặt `X-Frame-Options: DENY/SAMEORIGIN` trên `/embed`) để `fbus-shuttle-reservation` và `localhost` nhúng iframe an toàn.
  - Trang `/embed` **luôn polling `GET /api/fleet/state` mỗi `2s`** (do Chrome PSL Storage/BroadcastChannel Partitioning cô lập iframe cross-site trên `*.vercel.app`), dùng `BroadcastChannel("gps-bus-fleet")` làm kênh tăng tốc bổ sung khi cùng origin.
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
- **AC-1:** Mở `/` hiển thị bản đồ Vector TP. Thủ Đức dùng OpenFreeMap style `positron` (Sáng) và `dark` (Dark Radar, không dùng `dark-matter`), mọi symbol layer dùng `"text-font": ["Noto Sans Bold"]`, giữ nguyên custom layers sau `style.load`, tuân thủ `DESIGN.md` (`Plus Jakarta Sans` + `Public Sans` + `JetBrains Mono`, 0% emoji).
- **AC-2:** Chọn một tuyến trong `TransitSidebar` tự zoom bao quát lộ trình với `fitBounds` padding động theo trạng thái mở/đóng panel, vẽ Polyline bám sát đường thật (7 tuyến pre-baked offline) và hiển thị đúng thứ tự các trạm dừng.

#### US-02: Xem Xe Sắp Đến Trạm & ETA Động Theo Thời Gian Thực | `P0`
- **AC-1:** Bấm vào một trạm trên bản đồ mở popup hợp nhất `StopEtaPopup` liệt kê các xe đang hướng tới trạm đó kèm mã xe, khoảng cách còn lại, vận tốc, số phút ETA (đã cộng `remainingDwellSec` khi `DWELLING`) và 2 nút nhanh `[Đi từ đây]` / `[Đến đây]`.
- **AC-2:** Khi xe đi vào vùng kẹt xe hoặc bật nút "Kẹt xe", số phút ETA tại các trạm phía trước tự động tăng tương ứng.

#### US-03: Tìm Lộ Trình Thông Minh Giữa Các Trạm & Dẫn Link Đặt Chỗ F-BUS | `P1`
- **AC-1:** Chọn *Điểm đón* và *Điểm đến* (từ dropdown hoặc nút `[Đi từ đây]` / `[Đến đây]` trong `StopEtaPopup`) trả về danh sách các tuyến đi qua đúng chiều `stopOrder` tăng dần kèm thời gian di chuyển dự kiến.
- **AC-2:** Nút *"Đặt chỗ trên F-BUS"* mở đúng đường dẫn trang `/trips` của `fbus-shuttle-reservation`.

#### US-04: Mô Phỏng Đa Xe Bám Đường Thật & Nội Suy 60fps | `P0`
- **AC-1:** Chạy đồng thời tối thiểu 3 xe (`"01"`, `"02"`, `"03"`) trượt mượt 60fps trên bản đồ, nội suy góc ngắn nhất `headingDeg` (`0–359°`, look-behind `15m` ở cuối tuyến), chỉ xoay SVG trong marker và giữ pill `vehicleCode` nằm ngang.
- **AC-2:** Phát hiện chạm trạm bằng 1D Arc-Length Crossing (`0.00m` drift); khi rời trạm 1 đi trạm 2, `currentStopOrder` mang giá trị `2`; chạm trạm giữa dừng `5s` mô phỏng; chạm bến cuối dừng `10s` và tự quay vòng kèm instant snap nếu bật `Auto-Loop` và còn xăng (`fuelLevelPct > 0`).

#### US-05: Tua Thời Gian (`1x/5x/10x`) & Tự Động Kẹt Xe Giờ Cao Điểm Thủ Đức | `P0`
- **AC-1:** Chuyển sang `5x` hoặc `10x` làm xe và đồng hồ mô phỏng trôi nhanh gấp 5–10 lần (`dtRealSec = Math.min(dt, 0.25)`), nhưng giá trị `speedKmh` trong gói tin `/ping` vẫn giữ vận tốc thực tế (~`40 km/h`, không vọt lên `200–400 km/h`).
- **AC-2:** Khi đồng hồ mô phỏng rơi vào `[07:00, 08:30)` hoặc `[16:30, 18:30)` `UTC+7` (hoặc bấm nút nhảy nhanh `07:15` / `17:30`), bản đồ hiển thị 3 đa giác 64 đỉnh Hotspot Thủ Đức; xe đi vào vùng đỏ lập tức hạ bước `speedKmh` xuống `~8 km/h` và hồi ngay về `~40 km/h` khi thoát vùng đỏ.

#### US-06: Cưỡng Bức Sự Cố Từng Xe (*Kẹt Xe*, *Sắp Hết Xăng*, *Cạn Xăng 0%*, *Đổ Đầy 100%*) | `P0`
- **AC-1:** Bấm nút *"Kẹt xe"* trên thẻ của xe bất kỳ làm riêng xe đó hạ `speedKmh` về `~8 km/h` ngay lập tức (các xe khác không bị ảnh hưởng).
- **AC-2:** Bấm nút *"Sắp hết xăng"* hạ ngay `fuelLevelPct` xuống `10.0%` và hiện cảnh báo nhiên liệu thấp; nếu xe cạn về `0%`, xe dừng hẳn với nhãn đỏ `"Hết xăng (0%)"` + nút 1 chạm `"Đổ đầy 100%"` (kể cả khi `Auto-Loop = ON`); bấm *"Đổ đầy 100%"* khôi phục `100.0%`, còn bấm *"Chạy lại từ đầu"* khôi phục xăng mặc định của chuyến.

#### US-07: Đồng Bộ `active-trips` (30s) & Bắn `ping` (2s) Chống Nghẽn Sang F-BUS | `P0`
- **AC-1:** Chuyển sang chế độ `LIVE` gọi thành công `GET /api/telemetry/active-trips` qua BFF Proxy kèm `X-Telemetry-Key` và SSRF allowlist mỗi 30s (bảo toàn toàn bộ trạng thái động xe đang chạy, giữ nguyên đoàn xe khi `5xx`/timeout, chặn ghi đè bằng `modeEpoch`).
- **AC-2:** Mỗi xe đang chạy bắn `POST /api/telemetry/ping` đúng chu kỳ 2s thời gian thực với đầy đủ 8 trường chuẩn, khóa `inFlight[tripId]`, xử lý an toàn `204`, hủy sau `3s` không xếp hàng dồn, và tự tạm dừng sau 5 lần liên tiếp `401/403`.

#### US-08: Chia Sẻ Bản Đồ Nhúng `/embed` Đồng Bộ Đa Thiết Bị Qua Upstash Redis | `P0`
- **AC-1:** Mở `/embed?vehicleCode=01` (bọc `<Suspense>`, hỗ trợ `CSP frame-ancestors`) ẩn hoàn toàn `SimulatorDock`, chỉ hiển thị bản đồ sạch + thẻ HUD gọn của xe `"01"` và phát sự kiện `window.postMessage` ra khung cha.
- **AC-2:** `/embed` luôn polling `GET /api/fleet/state` mỗi `2s` (đảm bảo chạy xuyên cross-site iframe Chrome PSL trên `*.vercel.app`), kết hợp `writerId` lease + `45s` idle heartbeat và `try/catch` timeout `1500ms` fallback RAM khi không có hoặc gián đoạn Upstash Redis.

---

## Phần D — Ma Trận Đối Chiếu Phạm Vi vs. User Stories

| Hạng mục In-Scope (`01-brief.md`) | User Story đáp ứng | Mức ưu tiên |
| :--- | :--- | :---: |
| 1. Bản đồ MultiGo TP. Thủ Đức, ETA trạm & Tìm đường | `US-01`, `US-02`, `US-03` | `P0` / `P1` |
| 2. Bộ máy vật lý đa xe 60fps, `currentStopOrder`, xăng & Auto-Loop | `US-04`, `US-06` | `P0` |
| 3. Đồng hồ mô phỏng, tua `1x/5x/10x` & Kẹt xe tự động giờ cao điểm | `US-05` | `P0` |
| 4. Kết nối 2 API REST F-BUS (`active-trips` 30s, `ping` 2s chống nghẽn) | `US-07` | `P0` |
| 5. Trang nhúng `/embed` + Upstash Redis + `postMessage` | `US-08` | `P0` |
