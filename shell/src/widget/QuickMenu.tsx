import * as Gdk from "@gtkx/gi/gdk";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { Atom } from "effect/reactivity";
import {
  cycleNightlight,
  nightlightStatusAtom,
  refreshNightlight,
  runEffect,
  spawnDetached,
  toggleNightlight,
} from "../services/system.ts";
import { connectSignal, onCleanup, registry } from "../ui/runtime.ts";
import { notificationState } from "./Notifications.tsx";

export const quickOpenAtom = Atom.make(false).pipe(Atom.keepAlive);
const confirmActionAtom = Atom.make<"reboot" | "poweroff" | null>(null).pipe(Atom.keepAlive);

let confirmTimer: ReturnType<typeof setTimeout> | null = null;

function clearConfirm() {
  if (confirmTimer !== null) {
    clearTimeout(confirmTimer);
    confirmTimer = null;
  }
  registry.set(confirmActionAtom, null);
}

export function toggleQuickMenu(): void {
  const next = !registry.get(quickOpenAtom);
  clearConfirm();
  if (next) {
    notificationState.closeDrawer();
    runEffect(refreshNightlight());
  }
  registry.set(quickOpenAtom, next);
}

export function closeQuickMenu(): void {
  clearConfirm();
  registry.set(quickOpenAtom, false);
}

export const quickMenuState = {
  open: quickOpenAtom,
  toggle: toggleQuickMenu,
  close: closeQuickMenu,
};

function runPowerCmd(argv: readonly string[]): void {
  closeQuickMenu();
  runEffect(spawnDetached(argv));
}

export function QuickMenu({ application }: { application: Gtk.Application }) {
  const setupEscape = (win: Gtk.Window) => {
    const key = new Gtk.EventControllerKey();
    onCleanup(
      connectSignal(key, "key-pressed", (keyval: number) => {
        if (keyval === Gdk.KEY_Escape) {
          closeQuickMenu();
          return true;
        }
        return false;
      }),
    );
    win.addController(key);
  };

  const triggerPower = (action: "reboot" | "poweroff") => {
    if (registry.get(confirmActionAtom) === action) {
      runPowerCmd(["systemctl", action]);
    } else {
      clearConfirm();
      registry.set(confirmActionAtom, action);
      confirmTimer = setTimeout(() => {
        confirmTimer = null;
        if (registry.get(confirmActionAtom) === action) {
          registry.set(confirmActionAtom, null);
        }
      }, 4000);
    }
  };

  return (
    <window
      ref={setupEscape}
      name="shell-quick-menu"
      namespace="shell-notifications"
      class="drawer-window"
      layer={LayerShell.Layer.OVERLAY}
      exclusivity="ignore"
      keyboardMode={LayerShell.KeyboardMode.ON_DEMAND}
      anchors={["top", "right"]}
      marginTop={35}
      marginRight={10}
      hideOnClose
      visible={quickOpenAtom}
      application={application}
    >
      <box
        class="drawer-card quick-card"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={12}
        widthRequest={316}
      >
        <calendar class="quick-calendar" />

        <box class="quick-grid" spacing={8} homogeneous>
          <button
            class={(get) =>
              `quick-tile${get(nightlightStatusAtom) !== "off" ? " active" : ""}`
            }
            onPress={{
              primary: () => runEffect(toggleNightlight()),
              secondary: () => runEffect(cycleNightlight()),
            }}
            tooltipText="Left-click: toggle • Right-click: cycle temp"
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label class="icon quick-tile-icon" label="bedtime" />
              <label
                label={(get) => {
                  const s = get(nightlightStatusAtom);
                  return s === "off" ? "Night Light" : `Night ${s}`;
                }}
              />
            </box>
          </button>

          <button
            class={(get) =>
              `quick-tile${get(notificationState.dnd) ? " active" : ""}`
            }
            onPress={() => notificationState.toggleDnd()}
          >
            <box spacing={6} halign={Gtk.Align.CENTER}>
              <label
                class="icon quick-tile-icon"
                label={(get) =>
                  get(notificationState.dnd) ? "notifications_off" : "notifications"
                }
              />
              <label
                label={(get) => (get(notificationState.dnd) ? "DND On" : "DND")}
              />
            </box>
          </button>
        </box>

        <box class="power-row" spacing={6} homogeneous>
          <button
            class="power-btn"
            onPress={() => runPowerCmd(["sh", "-c", "pidof hyprlock || hyprlock"])}
            tooltipText="Lock screen"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="lock" />
              <label label="Lock" />
            </box>
          </button>

          <button
            class="power-btn"
            onPress={() => runPowerCmd(["systemctl", "suspend"])}
            tooltipText="Suspend"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="dark_mode" />
              <label label="Sleep" />
            </box>
          </button>

          <button
            class={(get) =>
              `power-btn${get(confirmActionAtom) === "reboot" ? " confirm" : ""}`
            }
            onPress={() => triggerPower("reboot")}
            tooltipText="Reboot (click twice to confirm)"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="restart_alt" />
              <label
                label={(get) =>
                  get(confirmActionAtom) === "reboot" ? "Sure?" : "Reboot"
                }
              />
            </box>
          </button>

          <button
            class={(get) =>
              `power-btn danger${get(confirmActionAtom) === "poweroff" ? " confirm" : ""}`
            }
            onPress={() => triggerPower("poweroff")}
            tooltipText="Power off (click twice to confirm)"
          >
            <box spacing={4} halign={Gtk.Align.CENTER}>
              <label class="icon power-icon" label="power_settings_new" />
              <label
                label={(get) =>
                  get(confirmActionAtom) === "poweroff" ? "Sure?" : "Off"
                }
              />
            </box>
          </button>
        </box>
      </box>
    </window>
  );
}
