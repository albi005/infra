import { readFileSync } from "node:fs";
import * as Gdk from "@gtkx/gi/gdk";
import * as Gio from "@gtkx/gi/gio";
import * as Gtk from "@gtkx/gi/gtk";
import { onSignal, quit } from "@gtkx/runtime";
import { startConfigWatcher, stopConfigWatcher } from "./services/config-status.ts";
import { startHyprlandListener, stopHyprlandListener } from "./services/hyprland.ts";
import { type IpcServer, startIpcServer } from "./services/ipc.ts";
import { togglePanel } from "./services/panels.ts";
import { refreshTailscaleStatus, startTailscaleWatcher, stopTailscaleWatcher } from "./services/tailscale.ts";
import { connectSignal, createRoot, registry } from "./ui/runtime.ts";
import { AudioMenu } from "./widget/AudioMenu.tsx";
import Bar from "./widget/Bar.tsx";
import { ConfigMenu } from "./widget/ConfigMenu.tsx";
import { NotificationDrawer, NotificationPopups, notificationState } from "./widget/Notifications.tsx";
import { OSD, showBrightnessOsd } from "./widget/OSD.tsx";
import { QuickMenu, toggleQuickMenu } from "./widget/QuickMenu.tsx";

// Prevent LD_PRELOAD=libgtk4-layer-shell.so from leaking into child processes
delete process.env.LD_PRELOAD;

function listMonitors(display: Gdk.Display): Gdk.Monitor[] {
  const model = display.getMonitors();
  const out: Gdk.Monitor[] = [];
  for (let i = 0; i < model.getNItems(); i++) {
    const item = model.getItem(i);
    if (item instanceof Gdk.Monitor) out.push(item);
  }
  return out;
}

let activeCssProvider: Gtk.CssProvider | null = null;

function applyCssFile(display: Gdk.Display, path: string): boolean {
  try {
    const provider = new Gtk.CssProvider();
    provider.loadFromString(readFileSync(path, "utf8"));
    if (activeCssProvider) Gtk.StyleContext.removeProviderForDisplay(display, activeCssProvider);
    Gtk.StyleContext.addProviderForDisplay(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_USER);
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
  if (settings) settings.gtkThemeName = "adw-gtk3-dark";
  if (process.env.SHELL_CSS) applyCssFile(display, process.env.SHELL_CSS);

  startHyprlandListener();
  startConfigWatcher();
  startTailscaleWatcher();

  ipc = startIpcServer(async (cmd) => {
    if (cmd.startsWith("reload-css ")) {
      return applyCssFile(display, cmd.slice("reload-css ".length).trim())
        ? "reloaded css"
        : "css reload failed";
    }
    switch (cmd) {
      case "ping":
        return "pong";
      case "quit":
        setTimeout(() => gtkApp.quit(), 0);
        return "quitting";
      case "notifications toggle":
        togglePanel("notifications");
        return "ok";
      case "notifications toggleDnd":
        notificationState.toggleDnd();
        return registry.get(notificationState.dnd) ? "dnd on" : "dnd off";
      case "notifications clear":
        notificationState.clearAll();
        return "ok";
      case "quick toggle":
        toggleQuickMenu();
        return "ok";
      case "config toggle":
        togglePanel("config");
        return "ok";
      case "tailscale refresh":
        refreshTailscaleStatus();
        return "ok";
      case "osd brightness":
        await showBrightnessOsd();
        return "ok";
      default:
        return `unknown request: ${cmd}`;
    }
  });

  createRoot((dispose) => {
    disposeRoot = dispose;
    NotificationPopups({ application: gtkApp });
    NotificationDrawer({ application: gtkApp });
    QuickMenu({ application: gtkApp });
    AudioMenu({ application: gtkApp });
    ConfigMenu({ application: gtkApp });
    OSD({ application: gtkApp });

    const barDisposers = new Map<Gdk.Monitor, () => void>();
    let lastMonitorCount = -1;

    const syncBars = () => {
      const monitors = listMonitors(display);
      const countChanged = monitors.length !== lastMonitorCount;
      lastMonitorCount = monitors.length;
      const current = new Set(monitors);

      for (const [mon, stopBar] of barDisposers) {
        if (!current.has(mon) || countChanged) {
          stopBar();
          barDisposers.delete(mon);
        }
      }
      monitors.forEach((monitor, monitorIndex) => {
        if (!barDisposers.has(monitor)) {
          createRoot((stopBar) => {
            barDisposers.set(monitor, stopBar);
            Bar({ application: gtkApp, monitor, monitorIndex, isMultiMonitor: monitors.length > 1 });
          });
        }
      });
    };

    syncBars();
    const offMonitors = connectSignal(display.getMonitors(), "items-changed", syncBars);

    onSignal(gtkApp, "shutdown", () => {
      offMonitors();
      for (const stopBar of barDisposers.values()) stopBar();
      barDisposers.clear();
      disposeRoot?.();
      disposeRoot = null;
      stopHyprlandListener();
      stopConfigWatcher();
      stopTailscaleWatcher();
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
stopConfigWatcher();
stopTailscaleWatcher();
stopIpc();
quit();
process.exit(0);
