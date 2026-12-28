import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { activePanelAtom } from "../services/panels.ts";
import { bindReactive, connectSignal, onCleanup, type Reactive, registry } from "./runtime.ts";

/** Attach a 0ms instant hover tooltip via a non-interactive Gtk.Popover. */
export function bindInstantTooltip(
  widget: Gtk.Widget,
  value: Reactive<string | null>,
  markup = false,
  extraSuppressed?: Reactive<boolean>,
): void {
  const label = new Gtk.Label();
  label.setCssClasses(["instant-tooltip-label"]);
  if (markup) label.setUseMarkup(true);

  const popover = new Gtk.Popover();
  popover.setHasArrow(false);
  popover.setAutohide(false);
  popover.setCanFocus(false);
  popover.setCanTarget(false);
  popover.setPosition(Gtk.PositionType.BOTTOM);
  popover.setCssClasses(["instant-tooltip"]);
  popover.setChild(label);
  popover.setParent(widget);

  let hasContent = false;
  let hovered = false;
  let extraBlocked = false;
  let reopenId: number | null = null;

  const cancelReopen = () => {
    if (reopenId !== null) {
      GLib.sourceRemove(reopenId);
      reopenId = null;
    }
  };

  const suppressed = () => registry.get(activePanelAtom) !== null || extraBlocked;

  const sync = (deferShow = false) => {
    cancelReopen();
    if (!hasContent || !hovered || suppressed()) {
      if (popover.getVisible()) popover.popdown();
      return;
    }
    if (popover.getVisible()) return;
    if (deferShow) {
      reopenId = GLib.idleAdd(GLib.PRIORITY_DEFAULT_IDLE, () => {
        reopenId = null;
        if (hasContent && hovered && !suppressed() && !popover.getVisible()) popover.popup();
        return GLib.SOURCE_REMOVE;
      });
    } else {
      popover.popup();
    }
  };

  bindReactive(value, (next) => {
    const text = (next ?? "").trim();
    hasContent = text.length > 0;
    if (!hasContent) label.setLabel("");
    else if (markup) {
      try {
        label.setMarkup(text);
      } catch {
        label.setLabel(text);
      }
    } else label.setLabel(text);
    sync();
  });

  onCleanup(registry.subscribe(activePanelAtom, (panel) => sync(panel === null)));
  if (extraSuppressed !== undefined) {
    bindReactive(extraSuppressed, (blocked) => {
      extraBlocked = blocked;
      sync(!blocked);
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
      sync();
    }),
  );
  widget.addController(motion);

  onCleanup(() => {
    cancelReopen();
    if (popover.getVisible()) popover.popdown();
    popover.unparent();
  });
}
