export type TrafficLightPhase = "GREEN" | "YELLOW" | "RED";

export interface TrafficLight {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
  readonly greenSec: number;
  readonly yellowSec: number;
  readonly redSec: number;
  readonly phaseOffsetSec: number;
}

export interface TrafficLightState {
  readonly phase: TrafficLightPhase;
  readonly remainingSec: number;
  readonly cycleSec: number;
}

export const DEFAULT_GREEN_SEC = 24;
export const DEFAULT_YELLOW_SEC = 4;
export const DEFAULT_RED_SEC = 20;

// 6 major TP. Thu Duc intersections snapped accurately to road junctions along F-BUS corridors
export const THUDUC_TRAFFIC_LIGHTS: readonly TrafficLight[] = [
  {
    id: "TL-NTTD",
    name: "Ngã tư Thủ Đức",
    lat: 10.849504,
    lng: 106.771531,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 0,
  },
  {
    id: "TL-MKCNC",
    name: "Nút giao Khu CNC – Đường D1",
    lat: 10.855167,
    lng: 106.789879,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 12,
  },
  {
    id: "TL-SUOITIEN",
    name: "Nút giao Suối Tiên – Xa lộ Hà Nội",
    lat: 10.866454,
    lng: 106.801934,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 25,
  },
  {
    id: "TL-FPTU-D1",
    name: "Ngã tư Đường D1 – Cổng FPTU",
    lat: 10.841727,
    lng: 106.808498,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 32,
  },
  {
    id: "TL-VGP-NX",
    name: "Ngã tư Nguyễn Xiển – Vinhomes",
    lat: 10.844418,
    lng: 106.829617,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 40,
  },
  {
    id: "TL-LVV",
    name: "Ngã tư Lê Văn Việt – Khu CNC",
    lat: 10.845413,
    lng: 106.794497,
    greenSec: DEFAULT_GREEN_SEC,
    yellowSec: DEFAULT_YELLOW_SEC,
    redSec: DEFAULT_RED_SEC,
    phaseOffsetSec: 20,
  },
] as const;

/**
 * Pure deterministic traffic light phase resolver synced to simulatedEpochMs.
 * Cycle order: GREEN -> YELLOW -> RED, wrapping smoothly across any epoch timestamp.
 */
export function getTrafficLightPhase(
  light: Pick<TrafficLight, "greenSec" | "yellowSec" | "redSec" | "phaseOffsetSec">,
  simulatedEpochMs: number,
): TrafficLightState {
  const greenSec = Number.isFinite(light.greenSec) && light.greenSec > 0 ? light.greenSec : DEFAULT_GREEN_SEC;
  const yellowSec =
    Number.isFinite(light.yellowSec) && light.yellowSec > 0 ? light.yellowSec : DEFAULT_YELLOW_SEC;
  const redSec = Number.isFinite(light.redSec) && light.redSec > 0 ? light.redSec : DEFAULT_RED_SEC;
  const cycleSec = greenSec + yellowSec + redSec;

  const safeEpochMs = Number.isFinite(simulatedEpochMs) ? simulatedEpochMs : 0;
  const offsetSec = Number.isFinite(light.phaseOffsetSec) ? light.phaseOffsetSec : 0;
  const elapsedSec = safeEpochMs / 1000 + offsetSec;
  const cyclePos = ((elapsedSec % cycleSec) + cycleSec) % cycleSec;

  if (cyclePos < greenSec) {
    return {
      phase: "GREEN",
      remainingSec: Math.max(1, Math.ceil(greenSec - cyclePos)),
      cycleSec,
    };
  }

  const yellowEnd = greenSec + yellowSec;
  if (cyclePos < yellowEnd) {
    return {
      phase: "YELLOW",
      remainingSec: Math.max(1, Math.ceil(yellowEnd - cyclePos)),
      cycleSec,
    };
  }

  return {
    phase: "RED",
    remainingSec: Math.max(1, Math.ceil(cycleSec - cyclePos)),
    cycleSec,
  };
}

export function getTrafficLightPhaseLabelVi(phase: TrafficLightPhase): string {
  switch (phase) {
    case "GREEN":
      return "Đèn xanh";
    case "YELLOW":
      return "Đèn vàng";
    case "RED":
      return "Đèn đỏ";
  }
}
