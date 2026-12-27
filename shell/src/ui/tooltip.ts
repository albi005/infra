import * as Gtk from "@gtkx/gi/gtk";
import { bindReactive, connectSignal, onCleanup, type Reactive } from "./runtime.ts";

/**
 * Attach a 0ms instant hover tooltip using a non-interactive `Gtk.Popover`,
 * bypassing GTK4's hardcoded 500ms native tooltip delay.
 */
export function bindInstantTooltip(
  widget: Gtk.Widget,
  value: Reactive<string | null>,
  markup = false,
  isSuppressed?: () => boolean,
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

  const suppressed = () =>
    (widget instanceof Gtk.MenuButton && widget.getActive()) || Boolean(isSuppressed?.());

  const show = () => {
    if (hasContent && hovered && !suppressed()) {
      popover.popup();
    }
  };

  const hide = () => {
    popover.popdown();
  };

  bindReactive(value, (next) => {
    const text = (next ?? "").trim();
    hasContent = text.length > 0;
    if (!hasContent) {
      label.setLabel("");
      hide();
      return;
    }
    if (markup) {
      try {
        label.setMarkup(text);
      } catch {
        label.setLabel(text);
      }
    } else {
      label.setLabel(text);
    }
    if (hovered) show();
  });

  const motion = new Gtk.EventControllerMotion();
  onCleanup(
    connectSignal(motion, "enter", () => {
      hovered = true;
      show();
    }),
  );
  onCleanup(
    connectSignal(motion, "leave", () => {
      hovered = false;
      hide();
    }),
  );
  widget.addController(motion);

  // Hide immediately on any mouse press so tooltips never clash with menus/popovers
  const press = new Gtk.GestureClick();
  press.setButton(0);
  press.setPropagationPhase(Gtk.PropagationPhase.CAPTURE);
  onCleanup(
    connectSignal(press, "pressed", () => {
      hide();
    }),
  );
  widget.addController(press);

  onCleanup(() => {
    hide();
    popover.unparent();
  });
}
