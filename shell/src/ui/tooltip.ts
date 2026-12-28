import * as Gtk from "@gtkx/gi/gtk";
import { bindReactive, connectSignal, onCleanup, type Reactive } from "./runtime.ts";

/** Attach a 0ms instant hover tooltip via a non-interactive Gtk.Popover. */
export function bindInstantTooltip(
  widget: Gtk.Widget,
  value: Reactive<string | null>,
  markup = false,
  suppressed?: Reactive<boolean>,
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
  let blocked = false;

  const sync = () => {
    if (hasContent && hovered && !blocked) {
      if (!popover.getVisible()) popover.popup();
    } else if (popover.getVisible()) {
      popover.popdown();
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
      sync();
    }),
  );
  widget.addController(motion);

  onCleanup(() => {
    if (popover.getVisible()) popover.popdown();
    popover.unparent();
  });
}
