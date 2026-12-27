import { readFileSync } from "node:fs";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as Gtk from "@gtkx/gi/gtk";
import { onSignal, quit } from "@gtkx/runtime";
import { Effect } from "effect";
import { startHyprlandListener, stopHyprlandListener } from "./services/hyprland.ts";
import { type IpcServer, startIpcServer } from "./services/ipc.ts";
import { connectSignal, createRoot, registry } from "./ui/runtime.ts";
import Bar from "./widget/Bar.tsx";
import {
  NotificationDrawer,
  NotificationPopups,
  notificationState,
} from "./widget/Notifications.tsx";
import { OSD, showBrightnessOsd, showMicOsd } from "./widget/OSD.tsx";
import { QuickMenu, quickMenuState } from "./widget/QuickMenu.tsx";

// Prevent LD_PRELOAD=libgtk4-layer-shell.so from leaking into child processes
delete process.env.LD_PRELOAD;

function listMonitors(display: Gdk.Display): Gdk.Monitor[] {
  const model = display.getMonitors();
  const out: Gdk.Monitor[] = [];
  const count = model.getNItems();
  for (let i = 0; i < count; i++) {
    const item = model.getItem(i);
    if (item instanceof Gdk.Monitor) out.push(item);
  }
  return out;
}

let activeCssProvider: Gtk.CssProvider | null = null;

function applyCssFile(display: Gdk.Display, path: string): boolean {
  try {
    const css = readFileSync(path, "utf8");
    const provider = new Gtk.CssProvider();
    provider.loadFromString(css);
    if (activeCssProvider) {
      Gtk.StyleContext.removeProviderForDisplay(display, activeCssProvider);
    }
    Gtk.StyleContext.addProviderForDisplay(
      display,
      provider,
      Gtk.STYLE_PROVIDER_PRIORITY_USER,
    );
    activeCssProvider = provider;
    return true;
  } catch (err) {
    console.error(`Failed to load CSS from ${path}:`, err);
    return false;
  }
}

const gtkApp = new Gtk.Application({
  applicationId: "hu.alb1.DesktopShell",
  flags: Gio.ApplicationFlags.NON_UNIQUE,
});

let ipc: IpcServer | null = null;
let disposeRoot: (() => void) | null = null;
const stopIpc = () => {
  ipc?.stop();
  ipc = null;
};

onSignal(gtkApp, "activate", () => {
  gtkApp.hold();

  const display = Gdk.Display.getDefault();
  if (!display) {
    console.error("Failed to open Wayland display");
    gtkApp.quit();
    return;
  }

  const settings = Gtk.Settings.getDefault();
  if (settings) {
    settings.gtkThemeName = "adw-gtk3-dark";
  }

  const cssPath = process.env.SHELL_CSS || "";
  if (cssPath) {
    applyCssFile(display, cssPath);
  }

  startHyprlandListener();

  ipc = startIpcServer(async (cmd) => {
    if (cmd.startsWith("reload-css ")) {
      const nextCss = cmd.slice("reload-css ".length).trim();
      return applyCssFile(display, nextCss) ? "reloaded css" : "css reload failed";
    }
    switch (cmd) {
      case "ping":
        return "pong";
      case "quit":
        setTimeout(() => gtkApp.quit(), 0);
        return "quitting";
      case "notifications toggle":
        quickMenuState.close();
        notificationState.toggleDrawer();
        return "ok";
      case "notifications toggleDnd":
        notificationState.toggleDnd();
        return registry.get(notificationState.dnd) ? "dnd on" : "dnd off";
      case "notifications clear":
        notificationState.clearAll();
        return "ok";
      case "quick toggle":
        quickMenuState.toggle();
        return "ok";
      case "osd brightness":
        await Effect.runPromise(showBrightnessOsd());
        return "ok";
      case "osd mic":
        showMicOsd();
        return "ok";
      default:
        return `unknown request: ${cmd}`;
    }
  });

  // Mount overlay windows + per-monitor bars (reactively rebuilt on monitor hotplug)
  createRoot((dispose) => {
    disposeRoot = dispose;

    NotificationPopups({ application: gtkApp, suppressed: quickMenuState.open });
    NotificationDrawer({ application: gtkApp });
    QuickMenu({ application: gtkApp });
    OSD({ application: gtkApp });

    const barDisposers = new Map<Gdk.Monitor, () => void>();
    let lastMonitorCount = -1;

    const syncBars = () => {
      const monitors = listMonitors(display);
      const isMultiMonitor = monitors.length > 1;
      const countChanged = monitors.length !== lastMonitorCount;
      lastMonitorCount = monitors.length;

      const currentSet = new Set(monitors);
      for (const [mon, stopBar] of barDisposers) {
        if (!currentSet.has(mon) || countChanged) {
          stopBar();
          barDisposers.delete(mon);
        }
      }

      monitors.forEach((mon, idx) => {
        if (!barDisposers.has(mon)) {
          createRoot((stopBar) => {
            barDisposers.set(mon, stopBar);
            Bar({
              application: gtkApp,
              monitor: mon,
              monitorIndex: idx,
              isMultiMonitor,
            });
          });
        }
      });
    };

    syncBars();
    const monitorModel = display.getMonitors();
    const offMonitors = connectSignal(monitorModel, "items-changed", syncBars);

    onSignal(gtkApp, "shutdown", () => {
      offMonitors();
      for (const stopBar of barDisposers.values()) stopBar();
      barDisposers.clear();
      disposeRoot?.();
      disposeRoot = null;
      stopHyprlandListener();
      stopIpc();
      registry.dispose();
    });
  });
});

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 500).unref();
  gtkApp.quit();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await gtkApp.runAsync(null);
stopHyprlandListener();
stopIpc();
quit();
process.exit(0);
