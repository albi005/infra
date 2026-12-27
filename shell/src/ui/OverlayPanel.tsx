import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import { activePanelAtom, type ActivePanel, closePanel } from "../services/panels.ts";
import type { Child } from "./jsx-runtime.ts";
import { bindReactive, connectSignal, onCleanup, type Reactive, registry } from "./runtime.ts";

const BAR_HEIGHT_PX = 27;
const CLOSE_DISTANCE_PX = 160;
const FAR_DRIFT_CLOSE_PX = 120;

function distanceToCard(
  backdrop: Gtk.Widget,
  card: Gtk.Widget,
  x: number,
  y: number,
): number | null {
  const [ok, rx, ry] = card.translateCoordinates(backdrop, 0, 0);
  const rw = card.getWidth();
  const rh = card.getHeight();
  if (!ok || rw <= 0 || rh <= 0) return null;
  const dx = Math.max(rx - x, 0, x - (rx + rw));
  const dy = Math.max(ry - y, 0, y - (ry + rh));
  return Math.hypot(dx, dy);
}

/**
 * Fullscreen transparent OVERLAY layer-shell popup wrapper.
 * - Clicks outside the card close the popup and swallow/cancel the click.
 * - Moving the cursor more than CLOSE_DISTANCE_PX away from the card closes it
 *   (with keyboard-open protection so moving toward the card doesn't dismiss it).
 * - Escape / close-request close cleanly and stay in sync with `activePanelAtom`.
 */
export function OverlayPanel(props: {
  readonly panel: Exclude<ActivePanel, null>;
  readonly name: string;
  readonly application: Gtk.Application;
  readonly marginTop?: number;
  readonly marginRight?: Reactive<number>;
  readonly onClose?: () => void;
  readonly children: Child;
}) {
  const handleClose = () => {
    props.onClose?.();
    closePanel();
  };

  let cardRef: Gtk.Box | null = null;
  let armed = false;
  let initialFarDist: number | null = null;
  let draggingInside = false;
  let lastY = Number.POSITIVE_INFINITY;
  let lastDist = Number.POSITIVE_INFINITY;

  const isOpen = () => registry.get(activePanelAtom) === props.panel;

  onCleanup(
    registry.subscribe(activePanelAtom, (active) => {
      if (active === props.panel) {
        armed = false;
        initialFarDist = null;
        draggingInside = false;
        lastY = Number.POSITIVE_INFINITY;
        lastDist = Number.POSITIVE_INFINITY;
      }
    }),
  );

  const setupBackdrop = (backdrop: Gtk.Box) => {
    // Any mouse press outside the card cancels the click and closes the popup
    const click = new Gtk.GestureClick();
    click.setButton(0);
    click.setPropagationPhase(Gtk.PropagationPhase.CAPTURE);
    onCleanup(
      connectSignal(click, "pressed", (_nPress: number, x: number, y: number) => {
        if (!isOpen() || !cardRef) return;
        const dist = distanceToCard(backdrop, cardRef, x, y);
        if (dist !== null && dist > 0) {
          click.setState(Gtk.EventSequenceState.CLAIMED);
          handleClose();
        } else {
          draggingInside = true;
        }
      }),
    );
    onCleanup(
      connectSignal(click, "end", () => {
        draggingInside = false;
      }),
    );
    backdrop.addController(click);

    // Close when cursor moves sufficiently far away from the card (or leaves to another monitor)
    const motion = new Gtk.EventControllerMotion();
    onCleanup(
      connectSignal(motion, "motion", (x: number, y: number) => {
        if (!isOpen() || !cardRef || draggingInside) return;
        const dist = distanceToCard(backdrop, cardRef, x, y);
        if (dist === null) return;
        lastY = y;
        lastDist = dist;

        if (dist <= CLOSE_DISTANCE_PX) {
          armed = true;
          initialFarDist = null;
        } else if (armed) {
          handleClose();
        } else if (initialFarDist === null || dist < initialFarDist) {
          initialFarDist = dist;
        } else if (dist - initialFarDist > FAR_DRIFT_CLOSE_PX) {
          handleClose();
        }
      }),
    );
    onCleanup(
      connectSignal(motion, "leave", () => {
        if (!isOpen() || !armed || draggingInside) return;
        // Moving straight up onto the top bar near the popup shouldn't close it before clicking another bar button
        if (lastY < 24 && lastDist <= CLOSE_DISTANCE_PX) return;
        handleClose();
      }),
    );
    backdrop.addController(motion);
  };

  const setupCardSlot = (slot: Gtk.Box) => {
    cardRef = slot;
    slot.setMarginTop(Math.max(0, (props.marginTop ?? 35) - BAR_HEIGHT_PX));
    bindReactive(props.marginRight ?? 10, (right) => {
      slot.setMarginEnd(right);
    });
  };

  return (
    <window
      name={props.name}
      namespace="shell-notifications"
      class="drawer-window"
      layer={LayerShell.Layer.OVERLAY}
      exclusivity="ignore"
      keyboardMode={LayerShell.KeyboardMode.ON_DEMAND}
      anchors={["top", "bottom", "left", "right"]}
      marginTop={BAR_HEIGHT_PX}
      onCloseRequest={handleClose}
      closeOnEscape={handleClose}
      visible={(get) => get(activePanelAtom) === props.panel}
      application={props.application}
    >
      <box ref={setupBackdrop} class="overlay-backdrop" hexpand vexpand>
        <box
          ref={setupCardSlot}
          halign={Gtk.Align.END}
          valign={Gtk.Align.START}
          hexpand
          vexpand={false}
        >
          {props.children}
        </box>
      </box>
    </window>
  );
}
