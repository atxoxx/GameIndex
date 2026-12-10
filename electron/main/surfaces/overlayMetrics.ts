/**
 * Live telemetry for the in-game overlay.
 *
 * Sampling is delegated to `features/telemetry` (the same source the session
 * recorder uses): whole-machine CPU/RAM here, plus GPU load from Windows GPU
 * Engine counters, FPS from RTSS shared memory and temperatures/clocks from
 * LibreHardwareMonitor when those tools are running.
 *
 * Missing sources are omitted from the payload rather than sent as zeros: the
 * overlay widgets render every missing metric as "—" (see `PerformanceWidget`),
 * so a fabricated 0 % would read as real telemetry.
 */
import os from "node:os";
import {
  readTelemetry,
  startTelemetry,
  stopTelemetry,
} from "../features/telemetry";

export interface OverlayMetricsSample {
  cpu: number;
  ram: number;
  fps?: number;
  fpsMin?: number;
  fpsMax?: number;
  vramUsedMb?: number;
  vramTotalMb?: number;
  gpuPowerW?: number;
  cpuPowerW?: number;
  processRamMb?: number;
  frametimeMs?: number;
  fps1Low?: number;
  fps01Low?: number;
  health?: {
    fpsSource: string | null;
    tempSource: string | null;
    gpuSource: string | null;
    fpsAgeSec?: number;
    tempAgeSec?: number;
    gpuAgeSec?: number;
    helpersRunning: boolean;
  };
  [key: string]: unknown;
}

export interface OverlaySampleTarget {
  /** Executable of the running game, used to look up its RTSS FPS entry. */
  exePath?: string | null;
  pid?: number | null;
  /** Scopes Linux MangoHud CSV lookup to the running game. */
  gameId?: string | null;
}

interface CpuTimes {
  idle: number;
  total: number;
}

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

let timer: NodeJS.Timeout | null = null;
let lastCpu: CpuTimes | null = null;
/**
 * The sampler reschedules itself instead of using a fixed `setInterval`, and
 * guards against overlapping samples. A slow sample (now, or once telemetry
 * sources become async) can therefore never pile up on the main thread and
 * starve IPC/click handling.
 */
let samplingInFlight = false;
let samplerGeneration = 0;

/** Last ~600 FPS samples (with timestamps) for frametime lows. */
const FPS_RING_MAX = 600;
const fpsRing: Array<{ fps: number; at: number }> = [];
let fpsRingKey = "";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function ageSec(at: number | null | undefined, now: number): number | undefined {
  if (at == null || !Number.isFinite(at) || at <= 0) return undefined;
  return Math.round(Math.max(0, (now - at) / 1000) * 10) / 10;
}

/** 1% / 0.1% lows from frametimes; below 20 samples the lows are the min FPS. */
function computeLows(): { fps1Low?: number; fps01Low?: number; minFps?: number; maxFps?: number } {
  if (fpsRing.length === 0) return {};
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const entry of fpsRing) {
    min = Math.min(min, entry.fps);
    max = Math.max(max, entry.fps);
  }
  if (fpsRing.length < 20) {
    const low = Math.round(min * 10) / 10;
    return { fps1Low: low, fps01Low: low, minFps: min, maxFps: max };
  }
  // Worst (largest) frametimes first; a low is 1000 / mean(worst frametimes).
  const frametimes = fpsRing.map((entry) => 1000 / entry.fps).sort((a, b) => b - a);
  const lowFor = (fraction: number): number => {
    const count = Math.max(1, Math.ceil(frametimes.length * fraction));
    const slice = frametimes.slice(0, count);
    const mean = slice.reduce((sum, value) => sum + value, 0) / slice.length;
    return Math.round((1000 / mean) * 10) / 10;
  };
  return {
    fps1Low: lowFor(0.01),
    fps01Low: lowFor(0.001),
    minFps: min,
    maxFps: max,
  };
}

/** One sample, measured against the previous one for CPU utilisation. */
export function readSample(target?: OverlaySampleTarget): OverlayMetricsSample {
  const current = readCpuTimes();
  let cpu = 0;
  if (lastCpu) {
    const totalDelta = current.total - lastCpu.total;
    const idleDelta = current.idle - lastCpu.idle;
    if (totalDelta > 0) cpu = (1 - idleDelta / totalDelta) * 100;
  }
  lastCpu = current;

  const totalMem = os.totalmem();
  const ram = totalMem > 0 ? (1 - os.freemem() / totalMem) * 100 : 0;

  const sample: OverlayMetricsSample = {
    cpu: clampPercent(cpu),
    ram: clampPercent(ram),
  };

  try {
    const telemetry = readTelemetry(
      target?.exePath ?? "",
      target?.pid ?? 0,
      target?.gameId ?? undefined,
    );
    if (telemetry.gpuPercent !== null && telemetry.gpuPercent !== undefined) {
      sample.gpu = telemetry.gpuPercent;
    }
    if (telemetry.fps !== null && telemetry.fps !== undefined && telemetry.fps > 0) {
      sample.fps = telemetry.fps;
      fpsRing.push({ fps: telemetry.fps, at: Date.now() });
      if (fpsRing.length > FPS_RING_MAX) fpsRing.splice(0, fpsRing.length - FPS_RING_MAX);
      sample.frametimeMs = round2(1000 / telemetry.fps);
    }
    const lows = computeLows();
    const fpsMin = telemetry.fpsMin ?? lows.minFps;
    const fpsMax = telemetry.fpsMax ?? lows.maxFps;
    if (fpsMin != null && Number.isFinite(fpsMin)) sample.fpsMin = fpsMin;
    if (fpsMax != null && Number.isFinite(fpsMax)) sample.fpsMax = fpsMax;
    if (lows.fps1Low != null) sample.fps1Low = lows.fps1Low;
    if (lows.fps01Low != null) sample.fps01Low = lows.fps01Low;
    if (telemetry.vramUsedMb != null && Number.isFinite(telemetry.vramUsedMb)) {
      sample.vramUsedMb = Math.round(telemetry.vramUsedMb);
    }
    if (telemetry.vramTotalMb != null && Number.isFinite(telemetry.vramTotalMb)) {
      sample.vramTotalMb = Math.round(telemetry.vramTotalMb);
    }
    if (telemetry.gpuPowerW != null && Number.isFinite(telemetry.gpuPowerW)) {
      sample.gpuPowerW = round2(telemetry.gpuPowerW);
    }
    if (telemetry.cpuPowerW != null && Number.isFinite(telemetry.cpuPowerW)) {
      sample.cpuPowerW = round2(telemetry.cpuPowerW);
    }
    // processRamMb: the launch-session working-set source is not wired into
    // this sampler, so the field is omitted rather than fabricated.
    const now = Date.now();
    const health: NonNullable<OverlayMetricsSample["health"]> = {
      fpsSource: telemetry.fpsSource && telemetry.fpsSource !== "none" ? telemetry.fpsSource : null,
      tempSource:
        telemetry.tempSource && telemetry.tempSource !== "none" ? telemetry.tempSource : null,
      gpuSource: telemetry.gpuSource && telemetry.gpuSource !== "none" ? telemetry.gpuSource : null,
      helpersRunning: telemetry.helpersRunning ?? false,
    };
    const fpsAge = ageSec(telemetry.fpsAt, now);
    if (fpsAge !== undefined) health.fpsAgeSec = fpsAge;
    const tempAge = ageSec(telemetry.tempAt, now);
    if (tempAge !== undefined) health.tempAgeSec = tempAge;
    const gpuAge = ageSec(telemetry.gpuAt, now);
    if (gpuAge !== undefined) health.gpuAgeSec = gpuAge;
    sample.health = health;
    if (telemetry.cpuTempC !== null && telemetry.cpuTempC !== undefined && telemetry.cpuTempC > 0) {
      sample.cpuTemp = telemetry.cpuTempC;
    }
    if (telemetry.gpuTempC !== null && telemetry.gpuTempC !== undefined && telemetry.gpuTempC > 0) {
      sample.gpuTemp = telemetry.gpuTempC;
    }
    if (telemetry.gpuClockMhz !== null && telemetry.gpuClockMhz !== undefined && telemetry.gpuClockMhz > 0) {
      sample.gpuClock = telemetry.gpuClockMhz;
    }
  } catch (error) {
    // A failing auxiliary source must never stop CPU/RAM sampling.
    console.error("[overlay] telemetry read failed:", error);
  }

  return sample;
}

function scheduleNextSample(
  interval: number,
  onSample: (sample: OverlayMetricsSample) => void,
  target: OverlaySampleTarget | undefined,
  generation: number,
): void {
  const next = setTimeout(() => {
    // A stale tick from a previous run (or a stop during the last sample)
    // must never resurrect the sampler.
    if (generation !== samplerGeneration) return;
    if (samplingInFlight) {
      // Do not overlap: let the in-flight sample schedule the following tick.
      scheduleNextSample(interval, onSample, target, generation);
      return;
    }
    samplingInFlight = true;
    try {
      onSample(readSample(target));
    } catch (error) {
      console.error("[overlay] metrics sample failed:", error);
    } finally {
      samplingInFlight = false;
    }
    if (generation === samplerGeneration) {
      scheduleNextSample(interval, onSample, target, generation);
    }
  }, interval);
  timer = next;
  // The sampler must never keep the app alive on its own.
  next.unref?.();
}

/** Start (or restart) the sampler. Callbacks fire on the Node event loop. */
export function startLiveMetrics(
  intervalMs: number,
  onSample: (sample: OverlayMetricsSample) => void,
  target?: OverlaySampleTarget,
): void {
  stopLiveMetrics();
  // A new sampled game resets the frametime ring; a same-game restart
  // (screenshot restore, re-present) keeps the accumulated lows.
  const ringKey = `${target?.gameId ?? ""}|${target?.exePath ?? ""}|${target?.pid ?? 0}`;
  if (ringKey !== fpsRingKey) {
    fpsRing.length = 0;
    fpsRingKey = ringKey;
  }
  // Seed the baseline so the first emitted sample covers one real interval.
  lastCpu = readCpuTimes();
  startTelemetry();
  const interval = Math.max(250, Math.round(intervalMs) || 1000);
  scheduleNextSample(interval, onSample, target, samplerGeneration);
}

export function stopLiveMetrics(): void {
  // Invalidates any pending tick so a stop/restart cannot leave two loops.
  samplerGeneration += 1;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  samplingInFlight = false;
  lastCpu = null;
  stopTelemetry();
}

export function isLiveMetricsRunning(): boolean {
  return timer !== null;
}
