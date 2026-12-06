import type { HudStateParams, HudStateResult, HudToastParams } from "@neuro-coaster/protocol";

const HUD_CLASSIFICATION = "neuro-coaster-hud";
const TOAST_CLASSIFICATION = "neuro-coaster-toast";
const HUD_WIDTH = 340;
const HUD_HEIGHT = 210;
const TOAST_WIDTH = 440;
const TOAST_HEIGHT = 44;
const MONTHS = ["Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct"];

let hudState: HudStateParams = {
  mode: "IDLE",
  status: "Waiting for orchestrator...",
  lines: [],
  visible: true,
};

let hudWindow: Window | null = null;
let userClosed = false;
let lastExplicitVisible = true;

let toastWindow: Window | null = null;
let toastGen = 0;
let toastTimer: number | null = null;

function formatCashTenths(tenths: number): string {
  const neg = tenths < 0;
  const dollars = Math.abs(tenths) / 10;
  return `${neg ? "-" : ""}$${Number.isInteger(dollars) ? dollars.toFixed(0) : dollars.toFixed(2)}`;
}

export function formatLiveKpi(): string {
  const m = MONTHS[date.month] ?? `M${date.month + 1}`;
  return `${park.name} | ${formatCashTenths(park.cash)} | G:${park.guests} | R:${park.rating} | ${m} ${date.day}, Y${date.year}`;
}

function getDisplayItems(): string[] {
  const menu = hudState.menuLines ?? [];
  const feed = hudState.lines ?? [];
  if (menu.length > 0) {
    return [...menu, "---", ...feed].slice(0, 14);
  }
  return feed.slice(0, 14);
}

function buildWidgets(): WidgetDesc[] {
  return [
    {
      type: "label",
      name: "hud-mode",
      x: 10,
      y: 20,
      width: HUD_WIDTH - 20,
      height: 14,
      text: `Mode: ${hudState.mode}`,
    },
    {
      type: "label",
      name: "hud-status",
      x: 10,
      y: 36,
      width: HUD_WIDTH - 20,
      height: 14,
      text: hudState.status,
    },
    {
      type: "label",
      name: "hud-kpi",
      x: 10,
      y: 52,
      width: HUD_WIDTH - 20,
      height: 14,
      text: hudState.kpiLine || formatLiveKpi(),
    },
    {
      type: "listview",
      name: "hud-feed",
      x: 8,
      y: 70,
      width: HUD_WIDTH - 16,
      height: HUD_HEIGHT - 78,
      scrollbars: "vertical",
      isStriped: true,
      showColumnHeaders: false,
      canSelect: false,
      items: getDisplayItems(),
    },
  ];
}

function findExistingWindow(classification: string): Window | null {
  try {
    const win = ui.getWindow(classification);
    return win ?? null;
  } catch {
    return null;
  }
}

function syncWidgetLayout(win: Window): void {
  const w = Math.max(280, win.width);
  const h = Math.max(160, win.height);
  const modeW = win.findWidget<LabelWidget>("hud-mode");
  const statusW = win.findWidget<LabelWidget>("hud-status");
  const kpiW = win.findWidget<LabelWidget>("hud-kpi");
  const feedW = win.findWidget<ListViewWidget>("hud-feed");
  if (modeW) modeW.width = w - 20;
  if (statusW) statusW.width = w - 20;
  if (kpiW) kpiW.width = w - 20;
  if (feedW) {
    feedW.width = w - 16;
    feedW.height = h - 78;
  }
}

function refreshHudWindow(): void {
  if (!hudWindow) {
    return;
  }
  try {
    syncWidgetLayout(hudWindow);
    hudWindow.findWidget<LabelWidget>("hud-mode").text = `Mode: ${hudState.mode}`;
    hudWindow.findWidget<LabelWidget>("hud-status").text = hudState.status;
    hudWindow.findWidget<LabelWidget>("hud-kpi").text = formatLiveKpi();
    hudWindow.findWidget<ListViewWidget>("hud-feed").items = getDisplayItems();
  } catch {
    hudWindow = null;
  }
}

export function ensureHudWindow(): void {
  if (typeof ui === "undefined") {
    return;
  }
  if (!hudWindow) {
    hudWindow = findExistingWindow(HUD_CLASSIFICATION);
  }
  if (hudState.visible === false) {
    if (hudWindow) {
      try {
        hudWindow.close();
      } catch {
        // Ignore already-closed window.
      }
      hudWindow = null;
    }
    return;
  }
  if (userClosed) {
    return;
  }
  if (hudWindow) {
    refreshHudWindow();
    return;
  }
  const x = Math.max(8, ui.width - HUD_WIDTH - 10);
  hudWindow = ui.openWindow({
    classification: HUD_CLASSIFICATION,
    x,
    y: 40,
    width: HUD_WIDTH,
    height: HUD_HEIGHT,
    minWidth: 280,
    minHeight: 160,
    maxWidth: 640,
    maxHeight: 480,
    colours: [7, 7],
    title: "Neuro-Coaster",
    widgets: buildWidgets(),
    onUpdate: () => {
      if (hudWindow) {
        try {
          syncWidgetLayout(hudWindow);
        } catch {
          hudWindow = null;
        }
      }
    },
    onClose: () => {
      hudWindow = null;
      if (hudState.visible !== false) {
        userClosed = true;
      }
    },
  });
}

export function tickHud(pluginTicks: number): void {
  if (typeof ui === "undefined" || hudState.visible === false || userClosed) {
    return;
  }
  if (pluginTicks % 20 !== 0) {
    return;
  }
  if (!hudWindow) {
    hudWindow = findExistingWindow(HUD_CLASSIFICATION);
  }
  if (!hudWindow) {
    return;
  }
  try {
    hudWindow.findWidget<LabelWidget>("hud-kpi").text = formatLiveKpi();
  } catch {
    hudWindow = null;
  }
}

export function showToast(toast: HudToastParams): void {
  if (typeof ui === "undefined") {
    return;
  }
  const rawMsg = toast.message.trim();
  if (!rawMsg) return;
  const msg = rawMsg.length > 74 ? `${rawMsg.slice(0, 71)}...` : rawMsg;
  const title = toast.title ?? "Neuro-Coaster";

  if (!toastWindow) {
    toastWindow = findExistingWindow(TOAST_CLASSIFICATION);
  }
  if (toastWindow) {
    try {
      toastWindow.title = title;
      toastWindow.findWidget<LabelWidget>("toast-msg").text = msg;
    } catch {
      toastWindow = null;
    }
  }
  if (!toastWindow) {
    const x = Math.max(8, Math.floor((ui.width - TOAST_WIDTH) / 2));
    toastWindow = ui.openWindow({
      classification: TOAST_CLASSIFICATION,
      x,
      y: 30,
      width: TOAST_WIDTH,
      height: TOAST_HEIGHT,
      colours: [19, 19],
      title,
      widgets: [
        {
          type: "label",
          name: "toast-msg",
          x: 10,
          y: 20,
          width: TOAST_WIDTH - 20,
          height: 14,
          textAlign: "centred",
          text: msg,
        },
      ],
      onClose: () => {
        toastWindow = null;
      },
    });
  }

  toastGen++;
  const myGen = toastGen;
  if (toastTimer !== null) {
    context.clearTimeout(toastTimer);
    toastTimer = null;
  }
  const durationMs = Math.max(1200, Math.min(12000, toast.durationMs ?? 4200));
  toastTimer = context.setTimeout(() => {
    if (myGen !== toastGen) return;
    toastTimer = null;
    if (toastWindow) {
      try {
        toastWindow.close();
      } catch {
        // Ignore closed toast window.
      }
      toastWindow = null;
    }
  }, durationMs);
}

export function updateHud(params: HudStateParams): HudStateResult {
  if (typeof ui === "undefined") {
    return { applied: false, reason: "headless" };
  }
  const nextVisible = params.visible ?? true;
  if (nextVisible && !lastExplicitVisible) {
    userClosed = false;
  }
  lastExplicitVisible = nextVisible;

  hudState = {
    mode: params.mode,
    status: params.status,
    lines: params.lines.slice(0, 12),
    visible: nextVisible,
    kpiLine: params.kpiLine,
    menuLines: params.menuLines?.slice(0, 8),
  };
  ensureHudWindow();
  if (Array.isArray(params.highlightTiles)) {
    ui.tileSelection.tiles = params.highlightTiles.map((t) => ({ x: t.x, y: t.y }));
  }
  if (params.toast) {
    showToast(params.toast);
  }
  return { applied: true };
}
