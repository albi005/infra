import { existsSync } from "node:fs";
import type * as AstalNotifd from "@gtkx/gi/astalnotifd";
import { Urgency } from "@gtkx/gi/astalnotifd";
import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import * as Pango from "@gtkx/gi/pango";
import { Atom } from "effect/reactivity";
import {
  dndAtom,
  getNotifd,
  notifCountAtom,
  notificationsAtom,
} from "../services/astal.ts";
import { activePanelAtom, closePanel } from "../services/panels.ts";
import { bindPress } from "../ui/press.ts";
import { connectSignal, For, onCleanup, registry } from "../ui/runtime.ts";

interface VersionedNotification {
  readonly notification: AstalNotifd.Notification;
  readonly rev: number;
}

const popupsAtom = Atom.make<readonly VersionedNotification[]>([]).pipe(Atom.keepAlive);
const notifRevisions = new Map<number, number>();
const notifRevTickAtom = Atom.make(0).pipe(Atom.keepAlive);

function isCritical(n: AstalNotifd.Notification): boolean {
  return n.getUrgency() === Urgency.CRITICAL;
}

function timeoutMsFor(n: AstalNotifd.Notification): number {
  if (isCritical(n)) return 0;
  const exp = n.getExpireTimeout();
  if (exp > 0) return exp;
  return 5000;
}

function removePopup(id: number): void {
  registry.update(popupsAtom, (prev) => prev.filter((item) => item.notification.getId() !== id));
}

function hasThemeIcon(name?: string | null): boolean {
  if (!name) return false;
  const display = Gdk.Display.getDefault();
  if (!display) return false;
  return Gtk.IconTheme.getForDisplay(display).hasIcon(name);
}

function cleanFilePath(path: string): string {
  return path.startsWith("file://") ? path.slice("file://".length) : path;
}

function fileExists(path?: string | null): boolean {
  if (!path) return false;
  return existsSync(cleanFilePath(path));
}

function formatTime(unixSeconds: number): string {
  if (!unixSeconds) return "";
  const dt = GLib.DateTime.newFromUnixLocal(unixSeconds);
  return dt?.format("%H:%M") ?? "";
}

function isValidPangoMarkup(text: string): boolean {
  try {
    Pango.parseMarkup(text, -1, "\0");
    return true;
  } catch {
    return false;
  }
}

type ResolvedIcon =
  | { kind: "file"; value: string }
  | { kind: "name"; value: string }
  | { kind: "fallback" };

function resolveIcon(n: AstalNotifd.Notification): ResolvedIcon {
  const image = n.getImage();
  if (image) {
    if (fileExists(image)) return { kind: "file", value: cleanFilePath(image) };
    if (hasThemeIcon(image)) return { kind: "name", value: image };
  }
  const appIcon = n.getAppIcon();
  if (appIcon) {
    if (fileExists(appIcon)) return { kind: "file", value: cleanFilePath(appIcon) };
    if (hasThemeIcon(appIcon)) return { kind: "name", value: appIcon };
  }
  const desktopEntry = n.getDesktopEntry();
  if (desktopEntry && hasThemeIcon(desktopEntry)) {
    return { kind: "name", value: desktopEntry };
  }
  return { kind: "fallback" };
}

function getSyncTag(n: AstalNotifd.Notification): string | null {
  try {
    const val = n.getHint("x-canonical-private-synchronous")?.recursiveUnpack();
    return typeof val === "string" && val.length > 0 ? val : null;
  } catch {
    return null;
  }
}

let subscribed = false;

function ensureSubscribed(): void {
  if (subscribed) return;
  subscribed = true;

  const notifd = getNotifd();
  // Let NotificationCard manage toast expiry (so hover-pause & history drawer both work)
  notifd.setIgnoreTimeout(true);

  connectSignal(notifd, "notified", (id: number, replaced: boolean) => {
    const n = notifd.getNotification(id);
    if (!n) return;

    // Deduplicate notifications sharing an `x-canonical-private-synchronous` tag (e.g. nightlight, imgopt)
    const syncTag = getSyncTag(n);
    if (syncTag) {
      for (const existing of [...(notifd.getNotifications() ?? [])]) {
        if (existing.getId() === id) continue;
        if (getSyncTag(existing) === syncTag) {
          removePopup(existing.getId());
          existing.dismiss();
        }
      }
    }

    const rev = (notifRevisions.get(id) ?? 0) + 1;
    notifRevisions.set(id, rev);
    registry.update(notifRevTickAtom, (t) => t + 1);

    if (notifd.getDontDisturb() && !isCritical(n)) return;

    const entry: VersionedNotification = { notification: n, rev };
    registry.update(popupsAtom, (prev) => {
      if (replaced && prev.some((item) => item.notification.getId() === id)) {
        return prev.map((item) => (item.notification.getId() === id ? entry : item));
      }
      const filtered = prev.filter((item) => item.notification.getId() !== id);
      return [entry, ...filtered].slice(0, 5);
    });
  });

  connectSignal(notifd, "resolved", (id: number) => {
    notifRevisions.delete(id);
    removePopup(id);
  });
}

export function toggleDnd(): void {
  const notifd = getNotifd();
  notifd.setDontDisturb(!notifd.getDontDisturb());
}

export function clearAll(): void {
  registry.set(popupsAtom, []);
  notifRevisions.clear();
  for (const n of [...(getNotifd().getNotifications() ?? [])]) {
    n.dismiss();
  }
}

export const notificationState = {
  dnd: dndAtom,
  count: notifCountAtom,
  toggleDnd,
  clearAll,
};

function NotificationCard({
  notification: n,
  isToast,
}: {
  notification: AstalNotifd.Notification;
  isToast: boolean;
}) {
  const critical = isCritical(n);
  const icon = resolveIcon(n);
  const timestamp = formatTime(Number(n.getTime()));
  const body = (n.getBody() ?? "").trim();
  const bodyMarkup = body.length > 0 && isValidPangoMarkup(body);
  const timeoutMs = isToast ? timeoutMsFor(n) : 0;
  const actions = n.getActions() ?? [];

  let timer: ReturnType<typeof setTimeout> | null = null;
  let hovered = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const startTimer = () => {
    clearTimer();
    if (timeoutMs <= 0 || hovered) return;
    timer = setTimeout(() => {
      timer = null;
      removePopup(n.getId());
      if (n.getTransient()) {
        n.dismiss();
      }
    }, timeoutMs);
  };

  const dismiss = () => {
    clearTimer();
    removePopup(n.getId());
    n.dismiss();
  };

  const setupCard = (box: Gtk.Box) => {
    if (isToast && timeoutMs > 0) {
      const motion = new Gtk.EventControllerMotion();
      onCleanup(
        connectSignal(motion, "enter", () => {
          hovered = true;
          clearTimer();
        }),
      );
      onCleanup(
        connectSignal(motion, "leave", () => {
          hovered = false;
          startTimer();
        }),
      );
      box.addController(motion);
      startTimer();
    }

    // Middle-click (wheel click) or right-click anywhere on the card dismisses it
    bindPress(box, { secondary: dismiss, middle: dismiss });
    onCleanup(clearTimer);
  };

  return (
    <box
      ref={setupCard}
      class={`notif-card${critical ? " critical" : ""}`}
      orientation={Gtk.Orientation.VERTICAL}
      spacing={8}
      hexpand
    >
      <box spacing={10} valign={Gtk.Align.START} hexpand>
        <box
          class={`notif-icon-wrap${icon.kind === "fallback" ? " fallback" : ""}${critical ? " critical" : ""}`}
          valign={Gtk.Align.START}
          halign={Gtk.Align.START}
          hexpand={false}
          widthRequest={38}
          heightRequest={38}
        >
          {icon.kind === "file" && (
            <image
              file={icon.value}
              pixelSize={38}
              halign={Gtk.Align.CENTER}
              valign={Gtk.Align.CENTER}
            />
          )}
          {icon.kind === "name" && (
            <image
              iconName={icon.value}
              pixelSize={38}
              halign={Gtk.Align.CENTER}
              valign={Gtk.Align.CENTER}
            />
          )}
          {icon.kind === "fallback" && (
            <label
              class={`icon notif-fallback-icon${critical ? " critical" : ""}`}
              label={critical ? "error" : "notifications"}
              halign={Gtk.Align.CENTER}
              valign={Gtk.Align.CENTER}
              widthRequest={38}
              heightRequest={38}
            />
          )}
        </box>

        <box orientation={Gtk.Orientation.VERTICAL} spacing={2} hexpand>
          <box spacing={6} hexpand>
            <label
              class={`notif-app${critical ? " critical" : ""}`}
              label={n.getAppName() || "Notification"}
              halign={Gtk.Align.START}
              xalign={0}
              ellipsize={Pango.EllipsizeMode.END}
              hexpand
            />
            {timestamp !== "" && <label class="notif-time" label={timestamp} />}
            <button
              class="notif-close-btn"
              onPress={dismiss}
              valign={Gtk.Align.CENTER}
              tooltipText="Dismiss"
            >
              <label class="icon notif-close-icon" label="close" />
            </button>
          </box>

          <label
            class="notif-summary"
            label={n.getSummary() || ""}
            halign={Gtk.Align.START}
            xalign={0}
            wrap
            wrapMode={Pango.WrapMode.WORD_CHAR}
            lines={2}
            ellipsize={Pango.EllipsizeMode.END}
            hexpand
          />

          {body !== "" && (
            <label
              class="notif-body"
              label={body}
              useMarkup={bodyMarkup}
              halign={Gtk.Align.START}
              xalign={0}
              wrap
              wrapMode={Pango.WrapMode.WORD_CHAR}
              lines={4}
              ellipsize={Pango.EllipsizeMode.END}
              hexpand
            />
          )}
        </box>
      </box>

      {actions.length > 0 && (
        <box class="notif-actions" spacing={6} homogeneous hexpand>
          {actions.map((action) => (
            <button
              class="notif-action-btn"
              hexpand
              onPress={() => {
                n.invoke(action.getId());
                if (isToast) removePopup(n.getId());
                if (!n.getResident()) n.dismiss();
              }}
            >
              <label label={action.getLabel()} ellipsize={Pango.EllipsizeMode.END} />
            </button>
          ))}
        </box>
      )}
    </box>
  );
}

export function NotificationPopups({ application }: { application: Gtk.Application }) {
  ensureSubscribed();

  return (
    <window
      name="shell-notifications-toasts"
      namespace="shell-notifications"
      class="toast-window"
      layer={LayerShell.Layer.OVERLAY}
      exclusivity="ignore"
      keyboardMode={LayerShell.KeyboardMode.NONE}
      anchors={["top", "right"]}
      marginTop={35}
      marginRight={10}
      hideOnClose
      visible={(get) =>
        get(popupsAtom).length > 0 && get(activePanelAtom) === null
      }
      application={application}
    >
      <box
        class="toast-stack"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={8}
        widthRequest={372}
      >
        <For
          each={popupsAtom}
          key={(item) => `${item.notification.getId()}:${item.rev}`}
        >
          {(item) => (
            <NotificationCard notification={item.notification} isToast={true} />
          )}
        </For>
      </box>
    </window>
  );
}

export function NotificationDrawer({ application }: { application: Gtk.Application }) {
  ensureSubscribed();

  const historyAtom = Atom.readable((get) => {
    get(notifRevTickAtom);
    return [...get(notificationsAtom)]
      .sort((a, b) => Number(b.getTime() - a.getTime()) || b.getId() - a.getId())
      .map((notification) => ({
        notification,
        rev: notifRevisions.get(notification.getId()) ?? 0,
      }));
  });

  return (
    <window
      name="shell-notifications-drawer"
      namespace="shell-notifications"
      class="drawer-window"
      layer={LayerShell.Layer.OVERLAY}
      exclusivity="ignore"
      keyboardMode={LayerShell.KeyboardMode.ON_DEMAND}
      anchors={["top", "right"]}
      marginTop={35}
      marginRight={10}
      onCloseRequest={closePanel}
      closeOnEscape={closePanel}
      visible={(get) => get(activePanelAtom) === "notifications"}
      application={application}
    >
      <box
        class="drawer-card"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={10}
        widthRequest={392}
      >
        <box class="drawer-header" spacing={8} hexpand>
          <label
            class="drawer-title"
            label={(get) => {
              const c = get(notifCountAtom);
              return c > 0 ? `Notifications (${c})` : "Notifications";
            }}
            halign={Gtk.Align.START}
            hexpand
          />
          <button
            class={(get) => `drawer-pill${get(dndAtom) ? " active" : ""}`}
            onPress={toggleDnd}
          >
            <label label={(get) => (get(dndAtom) ? "DND On" : "DND")} />
          </button>
          <button
            class="drawer-pill"
            visible={(get) => get(notifCountAtom) > 0}
            onPress={clearAll}
          >
            <label label="Clear" />
          </button>
          <button
            class="drawer-close-btn"
            onPress={closePanel}
            tooltipText="Close"
          >
            <label class="icon drawer-close-icon" label="close" />
          </button>
        </box>

        <label
          class="drawer-empty"
          visible={(get) => get(notifCountAtom) === 0}
          label={(get) =>
            get(dndAtom) ? "Do Not Disturb is enabled" : "No notifications"
          }
          halign={Gtk.Align.CENTER}
        />

        <scrolledwindow
          visible={(get) => get(notifCountAtom) > 0}
          hscrollbarPolicy={Gtk.PolicyType.NEVER}
          vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
          propagateNaturalHeight
          maxContentHeight={540}
        >
          <box orientation={Gtk.Orientation.VERTICAL} spacing={8}>
            <For
              each={historyAtom}
              key={(item) => `${item.notification.getId()}:${item.rev}`}
            >
              {(item) => (
                <NotificationCard notification={item.notification} isToast={false} />
              )}
            </For>
          </box>
        </scrolledwindow>
      </box>
    </window>
  );
}
