import * as Gdk from "@gtkx/gi/gdk";
import * as GLib from "@gtkx/gi/glib";
import * as Gtk from "@gtkx/gi/gtk";
import { connectSignal, onCleanup } from "./runtime.ts";

export interface PressHandlers {
  readonly primary?: () => void;
  readonly secondary?: () => void;
  readonly middle?: () => void;
}

/**
 * Trigger widget actions on mouse-down (`pressed`) instead of mouse-up (`clicked`),
 * while preserving keyboard activation (Space/Enter) on regular `Gtk.Button`s.
 */
export function bindPress(
  widget: Gtk.Widget,
  handlers: (() => void) | PressHandlers,
): void {
  const { primary, secondary, middle } =
    typeof handlers === "function" ? { primary: handlers } : handlers;

  const attach = (button: number, fn: () => void, trackPointer = false) => {
    let pointerActive = false;
    const click = new Gtk.GestureClick();
    click.setButton(button);
    click.setPropagationPhase(Gtk.PropagationPhase.CAPTURE);

    const offPressed = connectSignal(click, "pressed", () => {
      if (trackPointer) pointerActive = true;
      click.setState(Gtk.EventSequenceState.CLAIMED);
      fn();
    });
    onCleanup(offPressed);

    if (trackPointer) {
      const offEnd = connectSignal(click, "end", () => {
        GLib.idleAdd(GLib.PRIORITY_DEFAULT, () => {
          pointerActive = false;
          return GLib.SOURCE_REMOVE;
        });
      });
      onCleanup(offEnd);
    }

    widget.addController(click);
    return () => pointerActive;
  };

  if (primary) {
    const keepKeyboard =
      widget instanceof Gtk.Button && !(widget instanceof Gtk.ToggleButton);
    const isPointerActive = attach(Gdk.BUTTON_PRIMARY, primary, keepKeyboard);
    if (keepKeyboard) {
      const offClicked = connectSignal(widget, "clicked", () => {
        if (isPointerActive()) return;
        primary();
      });
      onCleanup(offClicked);
    }
  }
  if (secondary) attach(Gdk.BUTTON_SECONDARY, secondary);
  if (middle) attach(Gdk.BUTTON_MIDDLE, middle);
}
