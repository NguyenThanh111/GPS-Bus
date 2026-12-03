import { NextRequest, NextResponse } from "next/server";
import { fetchFbusLiveFallbackSnapshot } from "@/lib/fbusLiveFallback";
import {
  readFleetSnapshot,
  validateFleetSnapshotPayload,
  writeFleetSnapshot,
} from "@/lib/fleetStore";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const preferLive =
    request?.nextUrl?.searchParams?.get("source")?.trim().toLowerCase() === "live";
  const result = await readFleetSnapshot();

  // On production without Upstash Redis (`storage === "fbus-live"`) or when `?source=live`
  // is requested without shared Redis, NEVER serve per-Lambda RAM — always read the single
  // shared source of truth from F-BUS PostgreSQL (`/api/trips/live`).
  if ((preferLive && result.storage !== "redis") || result.storage === "fbus-live") {
    const fbusFallback = await fetchFbusLiveFallbackSnapshot();
    return NextResponse.json(
      {
        snapshot: fbusFallback,
        storage: "fbus-live",
        degraded: result.degraded,
        fetchedAtIso: new Date().toISOString(),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  if (result.snapshot && (!preferLive || result.snapshot.dataSourceMode === "LIVE")) {
    return NextResponse.json(
      {
        snapshot: result.snapshot,
        storage: result.storage,
        degraded: result.degraded,
        fetchedAtIso: new Date().toISOString(),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  // Fallback directly to F-BUS Backend so `/embed` always renders real F-BUS routes & live telemetry
  // even when Simulator Studio is closed, running in MOCK mode, or Upstash Redis is not configured.
  const fbusFallback = await fetchFbusLiveFallbackSnapshot();
  if (fbusFallback) {
    return NextResponse.json(
      {
        snapshot: fbusFallback,
        storage: "fbus-live",
        degraded: result.degraded,
        fetchedAtIso: new Date().toISOString(),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      snapshot: preferLive ? null : result.snapshot,
      storage: result.storage,
      degraded: result.degraded,
      fetchedAtIso: new Date().toISOString(),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body phải là JSON hợp lệ." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const bodyObj =
    rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : null;

  const candidateSnapshot =
    bodyObj && "snapshot" in bodyObj ? bodyObj.snapshot : rawBody;
  const forceTakeover = bodyObj?.forceTakeover === true;

  const validated = validateFleetSnapshotPayload(candidateSnapshot);
  if (!validated.ok) {
    return NextResponse.json(
      { ok: false, error: validated.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const result = await writeFleetSnapshot(validated.snapshot, { forceTakeover });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        activeWriter: result.activeWriter,
        currentWriterId: result.currentWriterId,
        leaseExpiresInMs: result.leaseExpiresInMs,
        storage: result.storage,
      },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      storage: result.storage,
      degraded: result.degraded,
      persisted: result.persisted ?? true,
      updatedAtIso: result.snapshot.updatedAtIso,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
