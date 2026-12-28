import { Region } from "@gtkx/cairo";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { bindReactive, connectSignal, onCleanup, type Reactive } from "./runtime.ts";

const TOOLTIP_MARGIN_TOP = 31;
const LEAVE_GRACE_MS = 35;

interface TooltipHost {
  owner: Gtk.Widget | null;
  show(owner: Gtk.Widget, text: string, markup: boolean): void;
  scheduleHide(owner: Gtk.Widget): void;
  hideNow(owner: Gtk.Widget): void;
}

const hosts = new WeakMap<Gtk.Window, TooltipHost>();

function getHost(barWin: Gtk.Window): TooltipHost {
  let host = hosts.get(barWin);
  if (host) return host;

  const label = new Gtk.Label();
  label.setCssClasses(["instant-tooltip-label"]);

  const box = new Gtk.Box();
  box.setCssClasses(["instant-tooltip"]);
  box.setCanTarget(false);
  box.append(label);

  const win = new Gtk.Window();
  win.setDecorated(false);
  win.setResizable(false);
  win.setCanFocus(false);
  win.setCanTarget(false);
  win.setCssClasses(["tooltip-window"]);
  const app = barWin.getApplication();
  if (app) win.setApplication(app);

  if (LayerShell.isSupported()) {
    LayerShell.initForWindow(win);
    LayerShell.setNamespace(win, "shell-tooltip");
    LayerShell.setLayer(win, LayerShell.Layer.OVERLAY);
    LayerShell.setExclusiveZone(win, -1);
    LayerShell.setKeyboardMode(win, LayerShell.KeyboardMode.NONE);
    const mon = LayerShell.getMonitor(barWin);
    if (mon) LayerShell.setMonitor(win, mon);
    LayerShell.setAnchor(win, LayerShell.Edge.TOP, true);
    LayerShell.setAnchor(win, LayerShell.Edge.LEFT, true);
    LayerShell.setMargin(win, LayerShell.Edge.TOP, TOOLTIP_MARGIN_TOP);
  }

  win.setChild(box);

  const clearInputRegion = () => {
    const surface = win.getSurface();
    if (surface) surface.setInputRegion(Region.empty());
  };
  connectSignal(win, "realize", clearInputRegion);
  connectSignal(win, "map", clearInputRegion);

  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelHide = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  connectSignal(barWin, "destroy", () => {
    cancelHide();
    win.destroy();
  });

  host = {
    owner: null,
    show(owner, text, markup) {
      cancelHide();
      host!.owner = owner;
      label.setUseMarkup(markup);
      if (markup) {
        try {
          label.setMarkup(text);
        } catch {
          label.setLabel(text);
        }
      } else {
        label.setLabel(text);
      }

      if (LayerShell.isSupported()) {
        const [ok, bx] = owner.translateCoordinates(barWin, 0, 0);
        const barW = barWin.getWidth();
        const btnW = owner.getWidth();
        if (ok && barW > 0 && btnW > 0) {
          const [, natW] = box.measure(Gtk.Orientation.HORIZONTAL, -1);
          const marginLeft = Math.max(
            4,
            Math.min(Math.max(4, barW - natW - 4), Math.round(bx + btnW / 2 - natW / 2)),
          );
          LayerShell.setMargin(win, LayerShell.Edge.LEFT, marginLeft);
        }
      }

      if (!win.getVisible()) win.setVisible(true);
      clearInputRegion();
    },
    scheduleHide(owner) {
      if (host!.owner !== owner) return;
      cancelHide();
      hideTimer = setTimeout(() => {
        hideTimer = null;
        if (host!.owner === owner) {
          host!.owner = null;
          if (win.getVisible()) win.setVisible(false);
        }
      }, LEAVE_GRACE_MS);
    },
    hideNow(owner) {
      if (host!.owner !== owner) return;
      cancelHide();
      host!.owner = null;
      if (win.getVisible()) win.setVisible(false);
    },
  };

  hosts.set(barWin, host);
  return host;
}

/**
 * Attach a 0ms instant hover tooltip using a click-through OVERLAY layer-shell window
 * (avoids GTK4/Wayland xdg_popup flicker on button press and focus changes).
 */
export function bindInstantTooltip(
  widget: Gtk.Widget,
  value: Reactive<string | null>,
  markup = false,
  suppressed?: Reactive<boolean>,
): void {
  let text = "";
  let hovered = false;
  let blocked = false;
  let host: TooltipHost | null = null;

  const resolveHost = () => {
    if (host) return host;
    const root = widget.getRoot();
    if (root instanceof Gtk.Window) host = getHost(root);
    return host;
  };

  const sync = (graceHide = false) => {
    const h = resolveHost();
    if (!h) return;
    if (text && hovered && !blocked) h.show(widget, text, markup);
    else if (graceHide) h.scheduleHide(widget);
    else h.hideNow(widget);
  };

  bindReactive(value, (next) => {
    text = (next ?? "").trim();
    if (hovered || !text) sync();
  });

  if (suppressed !== undefined) {
    bindReactive(suppressed, (next) => {
      blocked = next;
      sync();
    });
  }

  const motion = new Gtk.EventControllerMotion();
  onCleanup(
    connectSignal(motion, "enter", () => {
      hovered = true;
      sync();
    }),
  );
  onCleanup(
    connectSignal(motion, "leave", () => {
      hovered = false;
      sync(true);
    }),
  );
  widget.addController(motion);

  onCleanup(() => host?.hideNow(widget));
}
