"use client";

import * as maplibregl from "maplibre-gl";
import { useCallback, useEffect, useRef } from "react";
import * as THREE from "three";
import { THUDUC_MAP_CENTER, useMapContext, type MapTheme } from "@/components/map/MapCanvas";
import {
  useInterpolatedVehicles,
  type InterpolatedVehicle,
  type VehicleMotionChannel,
} from "@/hooks/useInterpolatedVehicles";
import { isVehicleOutOfFuel } from "@/lib/routePlanner";
import type { VehicleSimState } from "@/types/telemetry";
import type { RouteGeometry } from "@/types/transit";

export const BUS_3D_LAYER_ID = "gps-bus-3d-vehicles";

// Realistic 45-seat university shuttle dimensions (meters)
const BUS_LENGTH_M = 11.2;
const BUS_WIDTH_M = 2.55;
const BUS_BODY_BASE_Y = 0.46;
const BUS_ROOF_Y = 3.15;
const BUS_BODY_HEIGHT_M = BUS_ROOF_Y - BUS_BODY_BASE_Y;
const BUS_BRAKE_SPEED_THRESHOLD_KMH = 0.5;

export interface Bus3DLayerProps {
  enabled: boolean;
  vehicles: readonly VehicleSimState[];
  routeGeometries?: ReadonlyMap<string, RouteGeometry>;
  selectedTripId?: string | null;
  followedTripId?: string | null;
  motionChannel?: VehicleMotionChannel;
}

interface BusPoseSnapshot {
  tripId: string;
  vehicleCode: string;
  lat: number;
  lng: number;
  headingDeg: number;
  speedKmh: number;
  fuelLevelPct: number;
}

interface SharedBusResources {
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
  textures: THREE.Texture[];
  bodyGeo: THREE.BoxGeometry;
  lowerSkirtGeo: THREE.BoxGeometry;
  roofStripeGeo: THREE.BoxGeometry;
  sidePanelGeo: THREE.PlaneGeometry;
  windshieldGeo: THREE.BoxGeometry;
  frontFaceGeo: THREE.PlaneGeometry;
  rearFaceGeo: THREE.PlaneGeometry;
  rearWindowGeo: THREE.BoxGeometry;
  ledBarGeo: THREE.BoxGeometry;
  bumperGeo: THREE.BoxGeometry;
  acPodGeo: THREE.BoxGeometry;
  acGrillGeo: THREE.BoxGeometry;
  roofBadgeGeo: THREE.PlaneGeometry;
  wheelTireGeo: THREE.CylinderGeometry;
  wheelRimGeo: THREE.CylinderGeometry;
  mirrorArmGeo: THREE.BoxGeometry;
  mirrorHeadGeo: THREE.BoxGeometry;
  headlightGeo: THREE.BoxGeometry;
  taillightGeo: THREE.BoxGeometry;
  brakeBarGeo: THREE.BoxGeometry;
  shadowGeo: THREE.PlaneGeometry;
  statusRingGeo: THREE.RingGeometry;
  whiteBodyMat: THREE.MeshLambertMaterial;
  orangeTrimMat: THREE.MeshLambertMaterial;
  glassMat: THREE.MeshLambertMaterial;
  darkAccentMat: THREE.MeshLambertMaterial;
  acPodMat: THREE.MeshLambertMaterial;
  tireMat: THREE.MeshLambertMaterial;
  rimMat: THREE.MeshLambertMaterial;
  sideBrandingLeftMat: THREE.MeshLambertMaterial;
  sideBrandingRightMat: THREE.MeshLambertMaterial;
  frontBrandingMat: THREE.MeshLambertMaterial;
  rearBrandingMat: THREE.MeshLambertMaterial;
  headlightMat: THREE.MeshLambertMaterial;
  taillightRunningMat: THREE.MeshLambertMaterial;
  taillightBrakingMat: THREE.MeshLambertMaterial;
  shadowMat: THREE.MeshBasicMaterial;
  selectedRingMat: THREE.MeshBasicMaterial;
  outOfFuelRingMat: THREE.MeshBasicMaterial;
  roofBadgeMatByCode: Map<string, THREE.MeshLambertMaterial>;
}

interface BusMeshInstance {
  group: THREE.Group;
  vehicleCode: string;
  roofBadgeMesh: THREE.Mesh;
  leftTailMesh: THREE.Mesh;
  rightTailMesh: THREE.Mesh;
  brakeBarMesh: THREE.Mesh;
  statusRingMesh: THREE.Mesh;
  lastBraking: boolean | null;
  lastRingMode: "none" | "selected" | "outOfFuel";
}

function drawFptTriColorLogo(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  blockW: number,
  blockH: number,
  gap: number,
  skewX: number,
): void {
  const items: ReadonlyArray<{ color: string; letter: string }> = [
    { color: "#005aab", letter: "F" },
    { color: "#f37021", letter: "P" },
    { color: "#00a651", letter: "T" },
  ];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const bx = x + i * (blockW + gap);

    ctx.fillStyle = item.color;
    ctx.beginPath();
    ctx.moveTo(bx + skewX, y);
    ctx.lineTo(bx + blockW + skewX, y);
    ctx.lineTo(bx + blockW, y + blockH);
    ctx.lineTo(bx, y + blockH);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.font = `800 ${Math.round(blockH * 0.72)}px "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(item.letter, bx + blockW * 0.5 + skewX * 0.45, y + blockH * 0.54);
  }
}

function createSideBrandingTexture(frontOnRight: boolean): THREE.CanvasTexture {
  const width = 512;
  const height = 128;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.scale(0.5, 0.5);
    const drawW = 1024;
    const drawH = 256;
    // Authentic Pearl-White FPT University coach hull
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, drawW, drawH);

    // Subtle FPT Orange roof-edge accent stripe
    ctx.fillStyle = "#f37021";
    ctx.fillRect(0, 0, drawW, 7);

    // Panoramic dark tinted coach windows (with diagonal front-door drop silhouette oriented toward bus nose)
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    if (!frontOnRight) {
      ctx.moveTo(24, 16);
      ctx.lineTo(drawW - 28, 16);
      ctx.lineTo(drawW - 28, 102);
      ctx.lineTo(138, 102);
      ctx.lineTo(106, 128);
      ctx.lineTo(24, 128);
    } else {
      ctx.moveTo(28, 16);
      ctx.lineTo(drawW - 24, 16);
      ctx.lineTo(drawW - 24, 128);
      ctx.lineTo(drawW - 106, 128);
      ctx.lineTo(drawW - 138, 102);
      ctx.lineTo(28, 102);
    }
    ctx.closePath();
    ctx.fill();

    // Subtle sky-blue glass sheen across panoramic windows
    const glassGrad = ctx.createLinearGradient(0, 16, 0, 110);
    glassGrad.addColorStop(0, "rgba(148, 163, 184, 0.30)");
    glassGrad.addColorStop(0.5, "rgba(15, 23, 42, 0.05)");
    glassGrad.addColorStop(1, "rgba(15, 23, 42, 0.24)");
    ctx.fillStyle = glassGrad;
    ctx.fillRect(24, 16, drawW - 52, 86);

    // Sleek dark vertical window mullions
    ctx.fillStyle = "#1e293b";
    const paneCount = 6;
    const winStart = frontOnRight ? 28 : 142;
    const spanW = (drawW - 170) / paneCount;
    for (let i = 1; i < paneCount; i += 1) {
      ctx.fillRect(winStart + i * spanW - 4, 16, 8, 86);
    }

    // Crisp white slanted pillar separating front cab door from passenger windows
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    if (!frontOnRight) {
      ctx.moveTo(118, 16);
      ctx.lineTo(142, 16);
      ctx.lineTo(170, 106);
      ctx.lineTo(144, 106);
    } else {
      ctx.moveTo(drawW - 142, 16);
      ctx.lineTo(drawW - 118, 16);
      ctx.lineTo(drawW - 144, 106);
      ctx.lineTo(drawW - 170, 106);
    }
    ctx.closePath();
    ctx.fill();

    // SIGNATURE FPT UNIVERSITY VIBRANT ORANGE SIDE BANNER (matching real F-BUS photos)
    const bannerX = frontOnRight ? 152 : 188;
    const bannerY = 108;
    const bannerW = 684;
    const bannerH = 68;
    const bannerGrad = ctx.createLinearGradient(bannerX, bannerY, bannerX + bannerW, bannerY + bannerH);
    bannerGrad.addColorStop(0, "#dc2626");
    bannerGrad.addColorStop(0.28, "#f37021");
    bannerGrad.addColorStop(0.62, "#f97316");
    bannerGrad.addColorStop(1, "#ea580c");
    ctx.fillStyle = bannerGrad;
    ctx.fillRect(bannerX, bannerY, bannerW, bannerH);

    // Subtle warm dynamic wave highlight inside orange banner (as on the real coach decal)
    ctx.fillStyle = "rgba(254, 215, 170, 0.22)";
    ctx.beginPath();
    ctx.moveTo(bannerX + 90, bannerY + bannerH);
    ctx.quadraticCurveTo(bannerX + 260, bannerY + 8, bannerX + 430, bannerY + 34);
    ctx.quadraticCurveTo(bannerX + 560, bannerY + 52, bannerX + bannerW, bannerY + 12);
    ctx.lineTo(bannerX + bannerW, bannerY + bannerH);
    ctx.closePath();
    ctx.fill();

    // Crisp white emblem pill holding the authentic tri-color FPT logo inside the banner left
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(bannerX + 14, bannerY + 11, 130, 46, 8);
    ctx.fill();
    drawFptTriColorLogo(ctx, bannerX + 22, bannerY + 16, 32, 36, 6, 8);

    // Bold crisp ALL-CAPS white "FPT UNIVERSITY" lettering across the orange banner
    ctx.fillStyle = "#ffffff";
    ctx.font = '800 48px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("FPT UNIVERSITY", bannerX + 162, bannerY + 33);

    // Subtle crisp micro-tagline under FPT UNIVERSITY
    ctx.fillStyle = "rgba(255, 255, 255, 0.88)";
    ctx.font = '700 13px "Public Sans", system-ui, sans-serif';
    ctx.fillText("F-BUS  •  READY FOR GLOBAL CAREER", bannerX + 166, bannerY + 58);

    // Clean white lower luggage bay seam lines (authentic coach compartment doors)
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 182);
    ctx.lineTo(drawW, 182);
    for (const seamX of [315, 455, 595, 735]) {
      ctx.moveTo(seamX, 182);
      ctx.lineTo(seamX, 248);
    }
    ctx.stroke();

    // Small luggage latches along lower white doors
    ctx.fillStyle = "#64748b";
    for (const latchX of [380, 520, 660]) {
      ctx.fillRect(latchX, 232, 16, 7);
    }

    // Rear metallic engine air-intake vent grille (strictly at rear end, matching both photos)
    const ventX = frontOnRight ? 34 : drawW - 96;
    ctx.fillStyle = "#475569";
    ctx.fillRect(ventX, 188, 62, 46);
    ctx.fillStyle = "#cbd5e1";
    for (let vy = 193; vy < 232; vy += 7) {
      ctx.fillRect(ventX + 4, vy, 54, 2);
    }

    // Sleek dark slate lower rocker sill
    ctx.fillStyle = "#334155";
    ctx.fillRect(0, 248, drawW, 8);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  return texture;
}

function createFrontBrandingTexture(): THREE.CanvasTexture {
  const width = 256;
  const height = 128;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Clean Pearl-White coach front fascia
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, width, height);

    // Sleek dark trapezoid front grille (matching real Hyundai Universe front in photo 1)
    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.moveTo(46, 10);
    ctx.lineTo(210, 10);
    ctx.lineTo(192, 74);
    ctx.lineTo(64, 74);
    ctx.closePath();
    ctx.fill();

    // Tri-color FPT emblem centered on a crisp white front badge
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(76, 22, 104, 38, 7);
    ctx.fill();
    drawFptTriColorLogo(ctx, 84, 27, 25, 28, 5, 6);

    // Subtle FPT Orange accent stripe across lower white front bumper
    ctx.fillStyle = "#f37021";
    ctx.fillRect(32, 92, 192, 12);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  return texture;
}

function createRearBrandingTexture(): THREE.CanvasTexture {
  const width = 256;
  const height = 160;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    // Clean Pearl-White coach rear engine hatch
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, width, height);

    // Subtle vertical rear panel seams
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 2;
    ctx.strokeRect(14, 10, width - 28, height - 20);

    // Vibrant FPT Orange rear band (high visibility for chase camera view)
    const bandGrad = ctx.createLinearGradient(16, 22, width - 16, 68);
    bandGrad.addColorStop(0, "#dc2626");
    bandGrad.addColorStop(0.35, "#f37021");
    bandGrad.addColorStop(1, "#ea580c");
    ctx.fillStyle = bandGrad;
    ctx.fillRect(16, 20, width - 32, 44);

    // Tri-color FPT emblem pill on left + crisp white F-BUS wordmark
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(24, 27, 74, 30, 6);
    ctx.fill();
    drawFptTriColorLogo(ctx, 29, 31, 18, 22, 4, 4);

    ctx.fillStyle = "#ffffff";
    ctx.font = '800 26px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("F-BUS", 110, 43);

    // Subtle dark engine vent louvers below orange band
    ctx.fillStyle = "#475569";
    ctx.fillRect(36, 76, width - 72, 18);
    ctx.fillStyle = "#cbd5e1";
    for (let vy = 80; vy <= 90; vy += 5) {
      ctx.fillRect(42, vy, width - 84, 2);
    }

    // Crisp license plate frame centered above rear bumper
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#0f172a";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(74, 108, 108, 34, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#0f172a";
    ctx.font = '800 17px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("51B-FBUS", width * 0.5, 126);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  return texture;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const width = 128;
  const height = 256;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    const grad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.5,
      10,
      width * 0.5,
      height * 0.5,
      height * 0.48,
    );
    grad.addColorStop(0, "rgba(15, 23, 42, 0.55)");
    grad.addColorStop(0.65, "rgba(15, 23, 42, 0.28)");
    grad.addColorStop(1, "rgba(15, 23, 42, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function createRoofBadgeMaterial(
  vehicleCode: string,
  resources: SharedBusResources,
): THREE.MeshLambertMaterial {
  const cached = resources.roofBadgeMatByCode.get(vehicleCode);
  if (cached) return cached;

  const width = 256;
  const height = 160;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(6, 6, width - 12, height - 12, 22);
    ctx.fill();

    ctx.lineWidth = 10;
    ctx.strokeStyle = "#f37021";
    ctx.beginPath();
    ctx.roundRect(10, 10, width - 20, height - 20, 20);
    ctx.stroke();

    ctx.fillStyle = "#f37021";
    ctx.font = '700 24px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("FPTU F-BUS", width * 0.5, 42);

    ctx.fillStyle = "#0f172a";
    const compactCode = vehicleCode.length > 6 ? vehicleCode.slice(0, 6) : vehicleCode;
    const fontSize = compactCode.length > 3 ? 46 : 64;
    ctx.font = `800 ${fontSize}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.fillText(compactCode, width * 0.5, 104);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 1;
  texture.needsUpdate = true;

  const material = new THREE.MeshLambertMaterial({
    map: texture,
  });

  resources.textures.push(texture);
  resources.materials.push(material);
  resources.roofBadgeMatByCode.set(vehicleCode, material);
  return material;
}

function createSharedBusResources(): SharedBusResources {
  const sideBrandingLeftTex = createSideBrandingTexture(false);
  const sideBrandingRightTex = createSideBrandingTexture(true);
  const frontBrandingTex = createFrontBrandingTexture();
  const rearBrandingTex = createRearBrandingTexture();
  const shadowTex = createContactShadowTexture();

  const bodyGeo = new THREE.BoxGeometry(BUS_WIDTH_M, BUS_BODY_HEIGHT_M, BUS_LENGTH_M);
  const lowerSkirtGeo = new THREE.BoxGeometry(BUS_WIDTH_M + 0.04, 0.58, BUS_LENGTH_M + 0.04);
  const roofStripeGeo = new THREE.BoxGeometry(0.32, 0.09, BUS_LENGTH_M - 0.3);
  const sidePanelGeo = new THREE.PlaneGeometry(BUS_LENGTH_M - 0.25, BUS_BODY_HEIGHT_M - 0.04);
  const windshieldGeo = new THREE.BoxGeometry(BUS_WIDTH_M - 0.22, 1.18, 0.14);
  const frontFaceGeo = new THREE.PlaneGeometry(BUS_WIDTH_M - 0.14, 1.12);
  const rearFaceGeo = new THREE.PlaneGeometry(BUS_WIDTH_M - 0.18, 1.16);
  const rearWindowGeo = new THREE.BoxGeometry(BUS_WIDTH_M - 0.36, 0.92, 0.1);
  const ledBarGeo = new THREE.BoxGeometry(BUS_WIDTH_M - 0.45, 0.24, 0.1);
  const bumperGeo = new THREE.BoxGeometry(BUS_WIDTH_M + 0.06, 0.34, 0.18);
  const acPodGeo = new THREE.BoxGeometry(1.55, 0.32, 3.3);
  const acGrillGeo = new THREE.BoxGeometry(1.22, 0.05, 2.75);
  const roofBadgeGeo = new THREE.PlaneGeometry(1.85, 1.15);
  const wheelTireGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.32, 10);
  wheelTireGeo.rotateZ(Math.PI / 2);
  const wheelRimGeo = new THREE.CylinderGeometry(0.26, 0.26, 0.34, 8);
  wheelRimGeo.rotateZ(Math.PI / 2);
  const mirrorArmGeo = new THREE.BoxGeometry(0.26, 0.06, 0.06);
  const mirrorHeadGeo = new THREE.BoxGeometry(0.12, 0.38, 0.2);
  const headlightGeo = new THREE.BoxGeometry(0.42, 0.18, 0.08);
  const taillightGeo = new THREE.BoxGeometry(0.42, 0.22, 0.08);
  const brakeBarGeo = new THREE.BoxGeometry(1.4, 0.1, 0.08);
  const shadowGeo = new THREE.PlaneGeometry(BUS_WIDTH_M * 1.4, BUS_LENGTH_M * 1.14);
  shadowGeo.rotateX(-Math.PI / 2);
  const statusRingGeo = new THREE.RingGeometry(BUS_LENGTH_M * 0.56, BUS_LENGTH_M * 0.64, 24);
  statusRingGeo.rotateX(-Math.PI / 2);

  const whiteBodyMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
  const orangeTrimMat = new THREE.MeshLambertMaterial({ color: 0xf37021 });
  const glassMat = new THREE.MeshLambertMaterial({ color: 0x0f172a });
  const darkAccentMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const acPodMat = new THREE.MeshLambertMaterial({ color: 0xe2e8f0 });
  const tireMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const rimMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const sideBrandingLeftMat = new THREE.MeshLambertMaterial({ map: sideBrandingLeftTex });
  const sideBrandingRightMat = new THREE.MeshLambertMaterial({ map: sideBrandingRightTex });
  const frontBrandingMat = new THREE.MeshLambertMaterial({ map: frontBrandingTex });
  const rearBrandingMat = new THREE.MeshLambertMaterial({ map: rearBrandingTex });
  const headlightMat = new THREE.MeshLambertMaterial({
    color: 0xfef9c3,
    emissive: 0xfef08a,
    emissiveIntensity: 0.9,
  });
  const taillightRunningMat = new THREE.MeshLambertMaterial({
    color: 0x991b1b,
    emissive: 0x7f1d1d,
    emissiveIntensity: 0.35,
  });
  const taillightBrakingMat = new THREE.MeshLambertMaterial({
    color: 0xef4444,
    emissive: 0xdc2626,
    emissiveIntensity: 1.6,
  });
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  const selectedRingMat = new THREE.MeshBasicMaterial({
    color: 0xf37021,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const outOfFuelRingMat = new THREE.MeshBasicMaterial({
    color: 0xdc2626,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
    depthWrite: false,
  });

  return {
    geometries: [
      bodyGeo,
      lowerSkirtGeo,
      roofStripeGeo,
      sidePanelGeo,
      windshieldGeo,
      frontFaceGeo,
      rearFaceGeo,
      rearWindowGeo,
      ledBarGeo,
      bumperGeo,
      acPodGeo,
      acGrillGeo,
      roofBadgeGeo,
      wheelTireGeo,
      wheelRimGeo,
      mirrorArmGeo,
      mirrorHeadGeo,
      headlightGeo,
      taillightGeo,
      brakeBarGeo,
      shadowGeo,
      statusRingGeo,
    ],
    materials: [
      whiteBodyMat,
      orangeTrimMat,
      glassMat,
      darkAccentMat,
      acPodMat,
      tireMat,
      rimMat,
      sideBrandingLeftMat,
      sideBrandingRightMat,
      frontBrandingMat,
      rearBrandingMat,
      headlightMat,
      taillightRunningMat,
      taillightBrakingMat,
      shadowMat,
      selectedRingMat,
      outOfFuelRingMat,
    ],
    textures: [
      sideBrandingLeftTex,
      sideBrandingRightTex,
      frontBrandingTex,
      rearBrandingTex,
      shadowTex,
    ],
    bodyGeo,
    lowerSkirtGeo,
    roofStripeGeo,
    sidePanelGeo,
    windshieldGeo,
    frontFaceGeo,
    rearFaceGeo,
    rearWindowGeo,
    ledBarGeo,
    bumperGeo,
    acPodGeo,
    acGrillGeo,
    roofBadgeGeo,
    wheelTireGeo,
    wheelRimGeo,
    mirrorArmGeo,
    mirrorHeadGeo,
    headlightGeo,
    taillightGeo,
    brakeBarGeo,
    shadowGeo,
    statusRingGeo,
    whiteBodyMat,
    orangeTrimMat,
    glassMat,
    darkAccentMat,
    acPodMat,
    tireMat,
    rimMat,
    sideBrandingLeftMat,
    sideBrandingRightMat,
    frontBrandingMat,
    rearBrandingMat,
    headlightMat,
    taillightRunningMat,
    taillightBrakingMat,
    shadowMat,
    selectedRingMat,
    outOfFuelRingMat,
    roofBadgeMatByCode: new Map(),
  };
}

function buildBusMeshInstance(
  vehicleCode: string,
  res: SharedBusResources,
): BusMeshInstance {
  const group = new THREE.Group();
  const bodyCenterY = BUS_BODY_BASE_Y + BUS_BODY_HEIGHT_M * 0.5;
  const halfW = BUS_WIDTH_M * 0.5;
  const halfL = BUS_LENGTH_M * 0.5;

  // Soft ground contact shadow
  const shadowMesh = new THREE.Mesh(res.shadowGeo, res.shadowMat);
  shadowMesh.position.y = 0.03;
  group.add(shadowMesh);

  // Selection / out-of-fuel status ring (toggled dynamically)
  const statusRingMesh = new THREE.Mesh(res.statusRingGeo, res.selectedRingMat);
  statusRingMesh.position.y = 0.06;
  statusRingMesh.visible = false;
  group.add(statusRingMesh);

  // Main Pearl-White body shell (matching real FPT University white coach)
  const bodyMesh = new THREE.Mesh(res.bodyGeo, res.whiteBodyMat);
  bodyMesh.position.y = bodyCenterY;
  group.add(bodyMesh);

  // Subtle dark slate lower rocker sill
  const lowerSkirtMesh = new THREE.Mesh(res.lowerSkirtGeo, res.darkAccentMat);
  lowerSkirtMesh.position.y = BUS_BODY_BASE_Y + 0.06;
  lowerSkirtMesh.scale.y = 0.22;
  group.add(lowerSkirtMesh);

  // Crisp FPT Orange twin roof rails for clear 3D overhead recognition
  for (const side of [-1, 1]) {
    const stripe = new THREE.Mesh(res.roofStripeGeo, res.orangeTrimMat);
    stripe.position.set(side * (halfW - 0.14), BUS_ROOF_Y + 0.03, 0);
    group.add(stripe);
  }

  // Left & Right procedural branding panels (Real F-BUS white hull + vibrant orange "FPT UNIVERSITY" banner)
  const rightSideMesh = new THREE.Mesh(res.sidePanelGeo, res.sideBrandingRightMat);
  rightSideMesh.position.set(halfW + 0.025, bodyCenterY, 0);
  rightSideMesh.rotation.y = Math.PI / 2;
  group.add(rightSideMesh);

  const leftSideMesh = new THREE.Mesh(res.sidePanelGeo, res.sideBrandingLeftMat);
  leftSideMesh.position.set(-halfW - 0.025, bodyCenterY, 0);
  leftSideMesh.rotation.y = -Math.PI / 2;
  group.add(leftSideMesh);

  // Front nose (-Z = forward/North when headingDeg === 0)
  const windshieldMesh = new THREE.Mesh(res.windshieldGeo, res.glassMat);
  windshieldMesh.position.set(0, 2.22, -halfL + 0.03);
  windshieldMesh.rotation.x = 0.08;
  group.add(windshieldMesh);

  const frontLedMesh = new THREE.Mesh(res.ledBarGeo, res.orangeTrimMat);
  frontLedMesh.position.set(0, 2.96, -halfL - 0.01);
  group.add(frontLedMesh);

  const frontFaceMesh = new THREE.Mesh(res.frontFaceGeo, res.frontBrandingMat);
  frontFaceMesh.position.set(0, 1.06, -halfL - 0.025);
  frontFaceMesh.rotation.y = Math.PI;
  group.add(frontFaceMesh);

  // Clean pearl-white front bumper (matching real F-BUS photo)
  const frontBumperMesh = new THREE.Mesh(res.bumperGeo, res.whiteBodyMat);
  frontBumperMesh.position.set(0, 0.56, -halfL - 0.04);
  group.add(frontBumperMesh);

  // Warm-white angled headlights
  for (const side of [-1, 1]) {
    const hl = new THREE.Mesh(res.headlightGeo, res.headlightMat);
    hl.position.set(side * 0.94, 0.94, -halfL - 0.04);
    group.add(hl);
  }

  // Rear fascia (+Z = rear)
  const rearWindowMesh = new THREE.Mesh(res.rearWindowGeo, res.glassMat);
  rearWindowMesh.position.set(0, 2.38, halfL + 0.01);
  group.add(rearWindowMesh);

  const rearFaceMesh = new THREE.Mesh(res.rearFaceGeo, res.rearBrandingMat);
  rearFaceMesh.position.set(0, 1.32, halfL + 0.025);
  group.add(rearFaceMesh);

  const rearBumperMesh = new THREE.Mesh(res.bumperGeo, res.whiteBodyMat);
  rearBumperMesh.position.set(0, 0.58, halfL + 0.04);
  group.add(rearBumperMesh);

  // Rear taillights + center brake bar
  const leftTailMesh = new THREE.Mesh(res.taillightGeo, res.taillightRunningMat);
  leftTailMesh.position.set(-0.92, 1.05, halfL + 0.04);
  group.add(leftTailMesh);

  const rightTailMesh = new THREE.Mesh(res.taillightGeo, res.taillightRunningMat);
  rightTailMesh.position.set(0.92, 1.05, halfL + 0.04);
  group.add(rightTailMesh);

  const brakeBarMesh = new THREE.Mesh(res.brakeBarGeo, res.taillightRunningMat);
  brakeBarMesh.position.set(0, 2.96, halfL + 0.04);
  group.add(brakeBarMesh);

  // Roof AC unit (rear-center)
  const acPodMesh = new THREE.Mesh(res.acPodGeo, res.acPodMat);
  acPodMesh.position.set(0, BUS_ROOF_Y + 0.16, 1.15);
  group.add(acPodMesh);

  const acGrillMesh = new THREE.Mesh(res.acGrillGeo, res.darkAccentMat);
  acGrillMesh.position.set(0, BUS_ROOF_Y + 0.33, 1.15);
  group.add(acGrillMesh);

  // Crisp roof vehicleCode badge (front-center roof)
  const roofBadgeMat = createRoofBadgeMaterial(vehicleCode, res);
  const roofBadgeMesh = new THREE.Mesh(res.roofBadgeGeo, roofBadgeMat);
  roofBadgeMesh.position.set(0, BUS_ROOF_Y + 0.04, -2.55);
  roofBadgeMesh.rotation.x = -Math.PI / 2;
  group.add(roofBadgeMesh);

  // White swan-neck front coach side mirrors (matching real Hyundai Universe F-BUS)
  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(res.mirrorArmGeo, res.whiteBodyMat);
    arm.position.set(side * (halfW + 0.14), 2.36, -halfL + 0.18);
    group.add(arm);

    const head = new THREE.Mesh(res.mirrorHeadGeo, res.whiteBodyMat);
    head.position.set(side * (halfW + 0.28), 2.18, -halfL - 0.02);
    group.add(head);
  }

  // 4 wheels (front & rear axles) with metallic rims
  const axleZPositions = [-3.35, 3.15];
  for (const zPos of axleZPositions) {
    for (const side of [-1, 1]) {
      const tire = new THREE.Mesh(res.wheelTireGeo, res.tireMat);
      tire.position.set(side * (halfW - 0.1), 0.48, zPos);
      group.add(tire);

      const rim = new THREE.Mesh(res.wheelRimGeo, res.rimMat);
      rim.position.set(side * (halfW - 0.08), 0.48, zPos);
      group.add(rim);
    }
  }

  return {
    group,
    vehicleCode,
    roofBadgeMesh,
    leftTailMesh,
    rightTailMesh,
    brakeBarMesh,
    statusRingMesh,
    lastBraking: null,
    lastRingMode: "none",
  };
}

export function computeBusZoomScale(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom >= 17.5) return 1.35;
  return Math.min(10.5, Math.max(1.35, 1.35 * Math.pow(2, (17.5 - zoom) * 0.62)));
}

export function Bus3DLayer({
  enabled,
  vehicles,
  routeGeometries,
  selectedTripId = null,
  followedTripId = null,
  motionChannel,
}: Bus3DLayerProps) {
  const { map, styleVersion, styleReady, theme } = useMapContext();

  const posesRef = useRef<Map<string, BusPoseSnapshot>>(new Map());
  const seenIdsRef = useRef<Set<string>>(new Set());
  const selectedTripIdRef = useRef<string | null>(selectedTripId);
  selectedTripIdRef.current = selectedTripId;
  const followedTripIdRef = useRef<string | null>(followedTripId);
  followedTripIdRef.current = followedTripId;
  const themeRef = useRef<MapTheme>(theme);
  themeRef.current = theme;
  const enabledRef = useRef<boolean>(enabled);
  enabledRef.current = enabled;

  // Keep latest poses synced at 60fps from polyline-locked interpolation
  const handleInterpolatedFrame = useCallback(
    (interpolated: readonly InterpolatedVehicle[]) => {
      const poses = posesRef.current;
      const seen = seenIdsRef.current;
      seen.clear();
      let changed = false;

      for (let i = 0; i < interpolated.length; i += 1) {
        const v = interpolated[i];
        seen.add(v.tripId);
        const existing = poses.get(v.tripId);
        if (existing) {
          if (
            existing.vehicleCode !== v.vehicleCode ||
            Math.abs(existing.lat - v.lat) > 1e-6 ||
            Math.abs(existing.lng - v.lng) > 1e-6 ||
            Math.abs(existing.headingDeg - v.headingDeg) > 0.25 ||
            Math.abs(existing.speedKmh - v.speedKmh) > 0.2 ||
            Math.abs(existing.fuelLevelPct - v.fuelLevelPct) > 0.5
          ) {
            changed = true;
            existing.vehicleCode = v.vehicleCode;
            existing.lat = v.lat;
            existing.lng = v.lng;
            existing.headingDeg = v.headingDeg;
            existing.speedKmh = v.speedKmh;
            existing.fuelLevelPct = v.fuelLevelPct;
          }
        } else {
          changed = true;
          poses.set(v.tripId, {
            tripId: v.tripId,
            vehicleCode: v.vehicleCode,
            lat: v.lat,
            lng: v.lng,
            headingDeg: v.headingDeg,
            speedKmh: v.speedKmh,
            fuelLevelPct: v.fuelLevelPct,
          });
        }
      }

      for (const tripId of poses.keys()) {
        if (!seen.has(tripId)) {
          changed = true;
          poses.delete(tripId);
        }
      }

      if (changed && enabledRef.current && map) {
        map.triggerRepaint();
      }
    },
    [map],
  );

  useEffect(() => {
    if (!motionChannel) return;
    return motionChannel.subscribe(handleInterpolatedFrame);
  }, [motionChannel, handleInterpolatedFrame]);

  useInterpolatedVehicles(vehicles, {
    onFrame: handleInterpolatedFrame,
    emitReactState: false,
    routeGeometries,
    enabled: !motionChannel,
  });

  // Trigger a clean repaint whenever selection/follow/theme changes
  useEffect(() => {
    if (enabled && map) {
      map.triggerRepaint();
    }
  }, [enabled, map, selectedTripId, followedTripId, theme]);

  // Mount & re-hydrate Three.js CustomLayerInterface across style reloads
  useEffect(() => {
    if (!map || !styleReady || styleVersion === 0) return;

    if (!enabled) {
      if (map.getLayer(BUS_3D_LAYER_ID)) {
        map.removeLayer(BUS_3D_LAYER_ID);
      }
      return;
    }

    if (map.getLayer(BUS_3D_LAYER_ID)) {
      map.removeLayer(BUS_3D_LAYER_ID);
    }

    const originMerc = maplibregl.MercatorCoordinate.fromLngLat(
      [THUDUC_MAP_CENTER[0], THUDUC_MAP_CENTER[1]],
      0,
    );
    const originScale = originMerc.meterInMercatorCoordinateUnits();

    // Maps Three.js right-handed meter coordinates (+X East, +Y Up, +Z South) -> MapLibre Mercator
    const worldToMercatorMatrix = new THREE.Matrix4()
      .makeTranslation(originMerc.x, originMerc.y, originMerc.z ?? 0)
      .scale(new THREE.Vector3(originScale, -originScale, originScale))
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));

    const projectionMatrixScratch = new THREE.Matrix4();

    let renderer: THREE.WebGLRenderer | null = null;
    let scene: THREE.Scene | null = null;
    let camera: THREE.Camera | null = null;
    let resources: SharedBusResources | null = null;
    let hemiLight: THREE.HemisphereLight | null = null;
    let sunLight: THREE.DirectionalLight | null = null;
    let lastAppliedTheme: MapTheme | null = null;
    const busMeshes = new Map<string, BusMeshInstance>();
    const activeIds = new Set<string>();

    const customLayer: maplibregl.CustomLayerInterface = {
      id: BUS_3D_LAYER_ID,
      type: "custom",
      renderingMode: "3d",

      onAdd: (mapInstance, gl) => {
        try {
          scene = new THREE.Scene();
          camera = new THREE.Camera();

          hemiLight = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.5);
          scene.add(hemiLight);

          sunLight = new THREE.DirectionalLight(0xfffbeb, 1.2);
          sunLight.position.set(120, 220, 90);
          scene.add(sunLight);

          resources = createSharedBusResources();

          renderer = new THREE.WebGLRenderer({
            canvas: mapInstance.getCanvas(),
            context: gl,
            antialias: false,
            powerPreference: "high-performance",
          });
          renderer.autoClear = false;
        } catch {
          renderer = null;
          scene = null;
          camera = null;
        }
      },

      render: (_gl, options) => {
        if (!renderer || !scene || !camera || !resources) return;
        const mainMatrix = options?.defaultProjectionData?.mainMatrix;
        if (!mainMatrix) return;

        const currentTheme = themeRef.current;
        if (lastAppliedTheme !== currentTheme && hemiLight && sunLight) {
          const isDark = currentTheme === "dark";
          hemiLight.intensity = isDark ? 1.25 : 1.5;
          sunLight.intensity = isDark ? 1.0 : 1.2;
          resources.headlightMat.emissiveIntensity = isDark ? 1.65 : 0.85;
          resources.sideBrandingLeftMat.emissive.setHex(isDark ? 0x1e293b : 0x0b1120);
          resources.sideBrandingLeftMat.emissiveIntensity = isDark ? 0.35 : 0;
          resources.sideBrandingRightMat.emissive.setHex(isDark ? 0x1e293b : 0x0b1120);
          resources.sideBrandingRightMat.emissiveIntensity = isDark ? 0.35 : 0;
          resources.rearBrandingMat.emissive.setHex(isDark ? 0x1e293b : 0x0b1120);
          resources.rearBrandingMat.emissiveIntensity = isDark ? 0.35 : 0;
          lastAppliedTheme = currentTheme;
        }

        const currentZoom = map.getZoom();
        const zoomScale = computeBusZoomScale(currentZoom);
        const poses = posesRef.current;
        activeIds.clear();
        const viewBounds = map.getBounds();
        const padDeg = 0.008;
        const minLng = viewBounds.getWest() - padDeg;
        const maxLng = viewBounds.getEast() + padDeg;
        const minLat = viewBounds.getSouth() - padDeg;
        const maxLat = viewBounds.getNorth() + padDeg;
        const isOverviewZoom = currentZoom < 13.6;

        for (const [tripId, pose] of poses.entries()) {
          activeIds.add(tripId);
          const isHighlighted =
            selectedTripIdRef.current === tripId || followedTripIdRef.current === tripId;
          const inViewport =
            pose.lng >= minLng &&
            pose.lng <= maxLng &&
            pose.lat >= minLat &&
            pose.lat <= maxLat;
          const shouldRender3D = inViewport && (!isOverviewZoom || isHighlighted);

          let instance = busMeshes.get(tripId);
          if (!shouldRender3D) {
            if (instance) {
              instance.group.visible = false;
            }
            continue;
          }

          if (!instance) {
            instance = buildBusMeshInstance(pose.vehicleCode, resources);
            busMeshes.set(tripId, instance);
            scene.add(instance.group);
          } else {
            instance.group.visible = true;
            if (instance.vehicleCode !== pose.vehicleCode) {
              instance.vehicleCode = pose.vehicleCode;
              instance.roofBadgeMesh.material = createRoofBadgeMaterial(
                pose.vehicleCode,
                resources,
              );
            }
          }

          const merc = maplibregl.MercatorCoordinate.fromLngLat([pose.lng, pose.lat], 0);
          const xMeters = (merc.x - originMerc.x) / originScale;
          const zMeters = (merc.y - originMerc.y) / originScale;

          instance.group.position.set(xMeters, 0, zMeters);
          // Local bus forward is -Z (North); clockwise compass headingDeg rotates by -headingDeg around +Y
          instance.group.rotation.y = (-pose.headingDeg * Math.PI) / 180;
          instance.group.scale.setScalar(zoomScale);

          // Bright red brake lights when stopped/dwelling/waiting at red light
          const isBraking = pose.speedKmh <= BUS_BRAKE_SPEED_THRESHOLD_KMH;
          if (instance.lastBraking !== isBraking) {
            const tailMat = isBraking
              ? resources.taillightBrakingMat
              : resources.taillightRunningMat;
            instance.leftTailMesh.material = tailMat;
            instance.rightTailMesh.material = tailMat;
            instance.brakeBarMesh.material = tailMat;
            instance.lastBraking = isBraking;
          }

          const outOfFuel = isVehicleOutOfFuel({ fuelLevelPct: pose.fuelLevelPct });
          const nextRingMode: "none" | "selected" | "outOfFuel" = outOfFuel
            ? "outOfFuel"
            : isHighlighted
              ? "selected"
              : "none";
          if (instance.lastRingMode !== nextRingMode) {
            if (nextRingMode === "outOfFuel") {
              instance.statusRingMesh.visible = true;
              instance.statusRingMesh.material = resources.outOfFuelRingMat;
            } else if (nextRingMode === "selected") {
              instance.statusRingMesh.visible = true;
              instance.statusRingMesh.material = resources.selectedRingMat;
            } else {
              instance.statusRingMesh.visible = false;
            }
            instance.lastRingMode = nextRingMode;
          }
        }

        for (const [tripId, instance] of busMeshes.entries()) {
          if (!activeIds.has(tripId)) {
            scene.remove(instance.group);
            busMeshes.delete(tripId);
          }
        }

        projectionMatrixScratch.fromArray(mainMatrix as unknown as number[]);
        camera.projectionMatrix.multiplyMatrices(
          projectionMatrixScratch,
          worldToMercatorMatrix,
        );

        renderer.resetState();
        renderer.render(scene, camera);
      },

      onRemove: () => {
        if (scene) {
          for (const instance of busMeshes.values()) {
            scene.remove(instance.group);
          }
        }
        busMeshes.clear();

        if (resources) {
          for (const geo of resources.geometries) geo.dispose();
          for (const mat of resources.materials) mat.dispose();
          for (const tex of resources.textures) tex.dispose();
          resources.roofBadgeMatByCode.clear();
          resources = null;
        }

        renderer?.dispose();
        renderer = null;
        scene = null;
        camera = null;
        hemiLight = null;
        sunLight = null;
      },
    };

    map.addLayer(customLayer);
    map.triggerRepaint();

    return () => {
      try {
        if (map.getStyle() && map.getLayer(BUS_3D_LAYER_ID)) {
          map.removeLayer(BUS_3D_LAYER_ID);
        }
      } catch {
        // Map may already be destroyed during unmount
      }
    };
  }, [map, styleVersion, styleReady, enabled]);

  return null;
}
