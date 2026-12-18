import type { SessionSettings } from "../settings.ts";
import type { CoasterBuilderView } from "./session.ts";

type Guidance = SessionSettings["coasterMode"];

const warnings = {
  blocked: "Track is blocked. Undo back past it or clear what is in the way",
  crash: "Crash risk",
  stall: "Train may stall",
  station_overspeed: "Train enters the station too fast",
  high_lateral_g: "High lateral forces",
  high_vertical_g: "High positive vertical forces",
  negative_vertical_g: "Strong negative vertical forces",
  no_return_path: "No clear return path. Undo recent elements",
};

export function presentCoasterMessage(message: string, mode: Guidance): string {
  if (mode === "engineering") return message;
  if (message.startsWith("Coaster failed safety check before opening:")) {
    return "Coaster failed its safety check. Review warnings and fixes before opening.";
  }
  return message.replace(/ \(\+[\d.]+ est\. Excitement\)/g, "")
    .replace(/ \(~\d+ mph entry\)/g, "")
    .replace(/ \[E=[\d.]+ I=[\d.]+ N=[\d.]+\]/g, "");
}

// Keep the solver's draft intact, including step, choice and fix IDs, across live switches.
export function presentDraft(raw: CoasterBuilderView, mode: Guidance) {
  if (mode === "engineering") return raw;
  const { sim, headSpeedMph, diagnostics, fixes, options, ...geometry } = raw;
  const clean = (s: string) => presentCoasterMessage(s, mode);
  const alerts: Array<{ message: string; severity: string; sectionIndex: number; kind: string }> = diagnostics.map(({ kind, severity, sectionIndex }) => ({
    kind, severity, sectionIndex,
    message: warnings[kind] + (sectionIndex >= 0 ? ` (section #${sectionIndex + 1})` : ""),
  }));
  if (sim.crashed && !alerts.some(d => d.kind === "crash")) {
    alerts.unshift({ message: warnings.crash, severity: "fatal", kind: "crash", sectionIndex: -1 });
  }
  for (const kind of ["stall", "station_overspeed"] as const) {
    if ((kind === "stall" ? sim.stalled : sim.stationOverspeed) && !alerts.some(d => d.kind === kind)) {
      alerts.push({ message: warnings[kind], severity: "warning", kind, sectionIndex: -1 });
    }
  }
  return {
    ...geometry,
    diagnostics: alerts,
    fixes: fixes.map(f => ({ ...f, summary: clean(f.summary) })),
    options: options.map(({ projected: _projection, ...o }) => ({
      ...o, label: clean(o.label),
      preview: o.preview.match(/[+-]?\d+ft, \d+ pcs$/)?.[0] ?? "",
      warning: o.warning?.split(" (")[0],
    })),
  };
}
