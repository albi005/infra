import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { connectSignal, onCleanup } from "./runtime.ts";

export interface PressHandlers {
  readonly primary?: () => void;
  readonly secondary?: () => void;
  readonly middle?: () => void;
}

/** Fire widget actions on mouse-down while keeping Space/Enter activation on Gtk.Button. */
export function bindPress(widget: Gtk.Widget, handlers: (() => void) | PressHandlers): void {
  const { primary, secondary, middle } =
    typeof handlers === "function" ? { primary: handlers } : handlers;

  const attach = (button: number, fn: () => void, trackPointer = false) => {
    let pointerActive = false;
    const click = new Gtk.GestureClick();
    click.setButton(button);
    click.setPropagationPhase(Gtk.PropagationPhase.CAPTURE);
    onCleanup(
      connectSignal(click, "pressed", () => {
        if (trackPointer) pointerActive = true;
        click.setState(Gtk.EventSequenceState.CLAIMED);
        fn();
      }),
    );
    if (trackPointer) {
      onCleanup(
        connectSignal(click, "end", () => {
          GLib.idleAdd(GLib.PRIORITY_DEFAULT, () => {
            pointerActive = false;
            return GLib.SOURCE_REMOVE;
          });
        }),
      );
    }
    widget.addController(click);
    return () => pointerActive;
  };

  if (primary) {
    const keepKeyboard = widget instanceof Gtk.Button && !(widget instanceof Gtk.ToggleButton);
    const isPointerActive = attach(Gdk.BUTTON_PRIMARY, primary, keepKeyboard);
    if (keepKeyboard) {
      onCleanup(connectSignal(widget, "clicked", () => { if (!isPointerActive()) primary(); }));
    }
  }
  if (secondary) attach(Gdk.BUTTON_SECONDARY, secondary);
  if (middle) attach(Gdk.BUTTON_MIDDLE, middle);
}
