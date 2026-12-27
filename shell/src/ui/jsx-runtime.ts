import type * as Gdk from "@gtkx/gi/gdk";
import type * as Gio from "@gtkx/gi/gio";
import * as Gtk from "@gtkx/gi/gtk";
import * as LayerShell from "@gtkx/gi/gtk4layershell";
import type * as Pango from "@gtkx/gi/pango";
import { bindPress, type PressHandlers } from "./press.ts";
import {
  bindReactive,
  connectSignal,
  type DynamicMount,
  isDynamicMount,
  onCleanup,
  type Reactive,
} from "./runtime.ts";
import { bindInstantTooltip } from "./tooltip.ts";

export type Child = Gtk.Widget | DynamicMount | null | undefined | false | true | Child[];

export interface BaseWidgetProps<W extends Gtk.Widget = Gtk.Widget> {
  readonly class?: Reactive<string>;
  readonly visible?: Reactive<boolean>;
  readonly sensitive?: Reactive<boolean>;
  readonly name?: string;
  readonly tooltipText?: Reactive<string | null>;
  readonly tooltipMarkup?: Reactive<string | null>;
  readonly instantTooltip?: Reactive<string | null>;
  readonly instantTooltipMarkup?: Reactive<string | null>;
  readonly halign?: Gtk.Align;
  readonly valign?: Gtk.Align;
  readonly hexpand?: boolean;
  readonly vexpand?: boolean;
  readonly widthRequest?: number;
  readonly heightRequest?: number;
  readonly slot?: "start" | "center" | "end";
  readonly onPress?: (() => void) | PressHandlers;
  readonly ref?: (widget: W) => void;
  readonly children?: Child;
}

export interface BoxProps extends BaseWidgetProps<Gtk.Box> {
  readonly orientation?: Gtk.Orientation;
  readonly spacing?: number;
  readonly homogeneous?: boolean;
}

export interface CenterBoxProps extends BaseWidgetProps<Gtk.CenterBox> {
  readonly start?: Gtk.Widget;
  readonly center?: Gtk.Widget;
  readonly end?: Gtk.Widget;
}

export interface ButtonProps extends BaseWidgetProps<Gtk.Button> {
  readonly label?: Reactive<string>;
  readonly iconName?: Reactive<string>;
}

export interface MenuButtonProps extends BaseWidgetProps<Gtk.MenuButton> {
  readonly popover?: Gtk.Popover;
}

export interface PopoverProps extends BaseWidgetProps<Gtk.Popover> {
  readonly hasArrow?: boolean;
}

export interface LabelProps extends BaseWidgetProps<Gtk.Label> {
  readonly label?: Reactive<string>;
  readonly useMarkup?: boolean;
  readonly xalign?: number;
  readonly yalign?: number;
  readonly ellipsize?: Pango.EllipsizeMode;
  readonly wrap?: boolean;
  readonly wrapMode?: Pango.WrapMode;
  readonly lines?: number;
  readonly widthChars?: number;
  readonly maxWidthChars?: number;
}

export interface ImageProps extends BaseWidgetProps<Gtk.Image> {
  readonly file?: Reactive<string | null>;
  readonly iconName?: Reactive<string | null>;
  readonly gicon?: Reactive<Gio.Icon | null>;
  readonly pixelSize?: number;
}

export interface LevelBarProps extends BaseWidgetProps<Gtk.LevelBar> {
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly value?: Reactive<number>;
}

export interface ScaleProps extends BaseWidgetProps<Gtk.Scale> {
  readonly orientation?: Gtk.Orientation;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly value?: Reactive<number>;
  readonly drawValue?: boolean;
  readonly onChangeValue?: (value: number) => void;
}

export interface ScrolledWindowProps extends BaseWidgetProps<Gtk.ScrolledWindow> {
  readonly hscrollbarPolicy?: Gtk.PolicyType;
  readonly vscrollbarPolicy?: Gtk.PolicyType;
  readonly propagateNaturalHeight?: boolean;
  readonly propagateNaturalWidth?: boolean;
  readonly maxContentHeight?: number;
  readonly maxContentWidth?: number;
}

export interface CalendarProps extends BaseWidgetProps<Gtk.Calendar> {}

export type LayerAnchor = "top" | "bottom" | "left" | "right";
export type Exclusivity = "exclusive" | "ignore" | "normal";

export interface WindowProps extends BaseWidgetProps<Gtk.Window> {
  readonly application?: Gtk.Application;
  readonly namespace?: string;
  readonly monitor?: Gdk.Monitor | null;
  readonly layer?: LayerShell.Layer;
  readonly anchors?: readonly LayerAnchor[];
  readonly exclusivity?: Exclusivity;
  readonly keyboardMode?: LayerShell.KeyboardMode;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly hideOnClose?: boolean;
}

export interface IntrinsicElementMap {
  box: BoxProps;
  centerbox: CenterBoxProps;
  button: ButtonProps;
  menubutton: MenuButtonProps;
  popover: PopoverProps;
  label: LabelProps;
  image: ImageProps;
  levelbar: LevelBarProps;
  scale: ScaleProps;
  scrolledwindow: ScrolledWindowProps;
  calendar: CalendarProps;
  window: WindowProps;
}

declare global {
  namespace JSX {
    type Element = Gtk.Widget | DynamicMount;
    type IntrinsicElements = IntrinsicElementMap;
    interface ElementChildrenAttribute {
      children: {};
    }
  }
}

const SLOT_KEY = Symbol("gtk.centerbox-slot");
type SlottedWidget = Gtk.Widget & { [SLOT_KEY]?: "start" | "center" | "end" };

function flattenChildren(input: Child, out: Array<Gtk.Widget | DynamicMount> = []): Array<Gtk.Widget | DynamicMount> {
  if (input === null || input === undefined || typeof input === "boolean") return out;
  if (Array.isArray(input)) {
    for (const item of input) flattenChildren(item, out);
  } else {
    out.push(input);
  }
  return out;
}

function splitClasses(str: string): string[] {
  return str.trim().split(/\s+/).filter(Boolean);
}

function applyBaseProps<W extends Gtk.Widget>(widget: W, props: BaseWidgetProps<W>): void {
  if (props.name !== undefined) widget.setName(props.name);
  if (props.class !== undefined) {
    bindReactive(props.class, (cls) => widget.setCssClasses(splitClasses(cls)));
  }
  if (props.visible !== undefined) {
    bindReactive(props.visible, (v) => widget.setVisible(v));
  }
  if (props.sensitive !== undefined) {
    bindReactive(props.sensitive, (s) => widget.setSensitive(s));
  }
  if (props.tooltipText !== undefined) {
    bindReactive(props.tooltipText, (t) => widget.setTooltipText(t || null));
  }
  if (props.tooltipMarkup !== undefined) {
    bindReactive(props.tooltipMarkup, (t) => widget.setTooltipMarkup(t || null));
  }
  if (props.instantTooltip !== undefined) {
    bindInstantTooltip(widget, props.instantTooltip, false);
  }
  if (props.instantTooltipMarkup !== undefined) {
    bindInstantTooltip(widget, props.instantTooltipMarkup, true);
  }
  if (props.halign !== undefined) widget.setHalign(props.halign);
  if (props.valign !== undefined) widget.setValign(props.valign);
  if (props.hexpand !== undefined) widget.setHexpand(props.hexpand);
  if (props.vexpand !== undefined) widget.setVexpand(props.vexpand);
  if (props.widthRequest !== undefined || props.heightRequest !== undefined) {
    widget.setSizeRequest(props.widthRequest ?? -1, props.heightRequest ?? -1);
  }
  if (props.slot !== undefined) {
    (widget as SlottedWidget)[SLOT_KEY] = props.slot;
  }
  if (props.onPress !== undefined) {
    bindPress(widget, props.onPress);
  }
}

const ANCHOR_EDGE: Record<LayerAnchor, LayerShell.Edge> = {
  top: LayerShell.Edge.TOP,
  bottom: LayerShell.Edge.BOTTOM,
  left: LayerShell.Edge.LEFT,
  right: LayerShell.Edge.RIGHT,
};

function createIntrinsic<K extends keyof IntrinsicElementMap>(
  tag: K,
  rawProps: IntrinsicElementMap[K],
): Gtk.Widget {
  const children = flattenChildren(rawProps.children);

  switch (tag) {
    case "box": {
      const p = rawProps as BoxProps;
      const box = new Gtk.Box();
      if (p.orientation !== undefined) box.setOrientation(p.orientation);
      if (p.spacing !== undefined) box.setSpacing(p.spacing);
      if (p.homogeneous !== undefined) box.setHomogeneous(p.homogeneous);
      for (const child of children) {
        if (isDynamicMount(child)) child.mount(box);
        else box.append(child);
      }
      applyBaseProps(box, p);
      p.ref?.(box);
      return box;
    }

    case "centerbox": {
      const p = rawProps as CenterBoxProps;
      const cb = new Gtk.CenterBox();
      if (p.start) cb.setStartWidget(p.start);
      if (p.center) cb.setCenterWidget(p.center);
      if (p.end) cb.setEndWidget(p.end);
      for (const child of children) {
        if (isDynamicMount(child)) continue;
        const slot = (child as SlottedWidget)[SLOT_KEY];
        if (slot === "start") cb.setStartWidget(child);
        else if (slot === "center") cb.setCenterWidget(child);
        else if (slot === "end") cb.setEndWidget(child);
      }
      applyBaseProps(cb, p);
      p.ref?.(cb);
      return cb;
    }

    case "button": {
      const p = rawProps as ButtonProps;
      const btn = new Gtk.Button();
      if (p.label !== undefined) bindReactive(p.label, (l) => btn.setLabel(l));
      if (p.iconName !== undefined) bindReactive(p.iconName, (i) => btn.setIconName(i));
      const firstChild = children.find((c): c is Gtk.Widget => !isDynamicMount(c));
      if (firstChild) btn.setChild(firstChild);
      applyBaseProps(btn, p);
      p.ref?.(btn);
      return btn;
    }

    case "menubutton": {
      const p = rawProps as MenuButtonProps;
      const btn = new Gtk.MenuButton();
      if (p.popover) btn.setPopover(p.popover);
      for (const child of children) {
        if (isDynamicMount(child)) continue;
        if (child instanceof Gtk.Popover) btn.setPopover(child);
        else btn.setChild(child);
      }
      applyBaseProps(btn, p);
      p.ref?.(btn);
      return btn;
    }

    case "popover": {
      const p = rawProps as PopoverProps;
      const pop = new Gtk.Popover();
      if (p.hasArrow !== undefined) pop.setHasArrow(p.hasArrow);
      const firstChild = children.find((c): c is Gtk.Widget => !isDynamicMount(c));
      if (firstChild) pop.setChild(firstChild);
      applyBaseProps(pop, p);
      p.ref?.(pop);
      return pop;
    }

    case "label": {
      const p = rawProps as LabelProps;
      const lbl = new Gtk.Label();
      if (p.useMarkup !== undefined) lbl.setUseMarkup(p.useMarkup);
      if (p.label !== undefined) {
        bindReactive(p.label, (text) => {
          if (p.useMarkup) lbl.setMarkup(text);
          else lbl.setLabel(text);
        });
      }
      if (p.xalign !== undefined) lbl.setXalign(p.xalign);
      if (p.yalign !== undefined) lbl.setYalign(p.yalign);
      if (p.ellipsize !== undefined) lbl.setEllipsize(p.ellipsize);
      if (p.wrap !== undefined) lbl.setWrap(p.wrap);
      if (p.wrapMode !== undefined) lbl.setWrapMode(p.wrapMode);
      if (p.lines !== undefined) lbl.setLines(p.lines);
      if (p.widthChars !== undefined) lbl.setWidthChars(p.widthChars);
      if (p.maxWidthChars !== undefined) lbl.setMaxWidthChars(p.maxWidthChars);
      applyBaseProps(lbl, p);
      p.ref?.(lbl);
      return lbl;
    }

    case "image": {
      const p = rawProps as ImageProps;
      const img = new Gtk.Image();
      if (p.pixelSize !== undefined) img.setPixelSize(p.pixelSize);
      if (p.file !== undefined) {
        bindReactive(p.file, (f) => img.setFromFile(f || null));
      }
      if (p.iconName !== undefined) {
        bindReactive(p.iconName, (n) => img.setFromIconName(n || null));
      }
      if (p.gicon !== undefined) {
        bindReactive(p.gicon, (g) => {
          if (g) img.setFromGicon(g);
          else img.clear();
        });
      }
      applyBaseProps(img, p);
      p.ref?.(img);
      return img;
    }

    case "levelbar": {
      const p = rawProps as LevelBarProps;
      const bar = new Gtk.LevelBar();
      if (p.minValue !== undefined) bar.setMinValue(p.minValue);
      if (p.maxValue !== undefined) bar.setMaxValue(p.maxValue);
      if (p.value !== undefined) bindReactive(p.value, (v) => bar.setValue(v));
      applyBaseProps(bar, p);
      p.ref?.(bar);
      return bar;
    }

    case "scale": {
      const p = rawProps as ScaleProps;
      const adj = new Gtk.Adjustment({
        lower: p.min ?? 0,
        upper: p.max ?? 1,
        stepIncrement: p.step ?? 0.05,
        pageIncrement: 0.1,
        value: 0,
      });
      const scale = new Gtk.Scale({
        orientation: p.orientation ?? Gtk.Orientation.HORIZONTAL,
        adjustment: adj,
      });
      scale.setDrawValue(p.drawValue ?? false);
      if (p.value !== undefined) {
        bindReactive(p.value, (v) => {
          if (Math.abs(scale.getValue() - v) > 1e-4) {
            scale.setValue(v);
          }
        });
      }
      if (p.onChangeValue) {
        const handler = p.onChangeValue;
        const off = connectSignal(scale, "change-value", (_scroll: unknown, value: number) => {
          const clamped = Math.max(p.min ?? 0, Math.min(p.max ?? 1, value));
          handler(clamped);
          return false;
        });
        onCleanup(off);
      }
      applyBaseProps(scale, p);
      p.ref?.(scale);
      return scale;
    }

    case "scrolledwindow": {
      const p = rawProps as ScrolledWindowProps;
      const sw = new Gtk.ScrolledWindow();
      if (p.hscrollbarPolicy !== undefined || p.vscrollbarPolicy !== undefined) {
        sw.setPolicy(
          p.hscrollbarPolicy ?? Gtk.PolicyType.AUTOMATIC,
          p.vscrollbarPolicy ?? Gtk.PolicyType.AUTOMATIC,
        );
      }
      if (p.propagateNaturalHeight !== undefined) {
        sw.setPropagateNaturalHeight(p.propagateNaturalHeight);
      }
      if (p.propagateNaturalWidth !== undefined) {
        sw.setPropagateNaturalWidth(p.propagateNaturalWidth);
      }
      if (p.maxContentHeight !== undefined) sw.setMaxContentHeight(p.maxContentHeight);
      if (p.maxContentWidth !== undefined) sw.setMaxContentWidth(p.maxContentWidth);
      const firstChild = children.find((c): c is Gtk.Widget => !isDynamicMount(c));
      if (firstChild) sw.setChild(firstChild);
      applyBaseProps(sw, p);
      p.ref?.(sw);
      return sw;
    }

    case "calendar": {
      const p = rawProps as CalendarProps;
      const cal = new Gtk.Calendar();
      applyBaseProps(cal, p);
      p.ref?.(cal);
      return cal;
    }

    case "window": {
      const p = rawProps as WindowProps;
      const win = new Gtk.Window();
      win.setDecorated(false);
      // Stretched edge-to-edge bars must be resizable so the compositor can expand them
      // across the full monitor; floating popups/drawers must be non-resizable so GTK4
      // sizes them to their natural content height (including ScrolledWindow).
      const anchors = p.anchors ?? [];
      const stretched =
        (anchors.includes("left") && anchors.includes("right")) ||
        (anchors.includes("top") && anchors.includes("bottom"));
      win.setResizable(stretched);
      if (p.application) win.setApplication(p.application);

      if (LayerShell.isSupported()) {
        LayerShell.initForWindow(win);
        if (p.namespace) LayerShell.setNamespace(win, p.namespace);
        if (p.monitor !== undefined) LayerShell.setMonitor(win, p.monitor);
        if (p.layer !== undefined) LayerShell.setLayer(win, p.layer);
        if (p.anchors) {
          for (const a of p.anchors) LayerShell.setAnchor(win, ANCHOR_EDGE[a], true);
        }
        if (p.exclusivity === "exclusive") LayerShell.autoExclusiveZoneEnable(win);
        else if (p.exclusivity === "ignore") LayerShell.setExclusiveZone(win, -1);
        else if (p.exclusivity === "normal") LayerShell.setExclusiveZone(win, 0);
        if (p.keyboardMode !== undefined) LayerShell.setKeyboardMode(win, p.keyboardMode);
        if (p.marginTop !== undefined) LayerShell.setMargin(win, LayerShell.Edge.TOP, p.marginTop);
        if (p.marginBottom !== undefined) LayerShell.setMargin(win, LayerShell.Edge.BOTTOM, p.marginBottom);
        if (p.marginLeft !== undefined) LayerShell.setMargin(win, LayerShell.Edge.LEFT, p.marginLeft);
        if (p.marginRight !== undefined) LayerShell.setMargin(win, LayerShell.Edge.RIGHT, p.marginRight);
      }

      if (p.hideOnClose) {
        const offClose = connectSignal(win, "close-request", () => {
          win.setVisible(false);
          return true;
        });
        onCleanup(offClose);
      }

      const firstChild = children.find((c): c is Gtk.Widget => !isDynamicMount(c));
      if (firstChild) win.setChild(firstChild);

      // Apply base props (including reactive `visible`) after LayerShell init & child attach
      applyBaseProps(win, p);
      p.ref?.(win);
      return win;
    }
  }
}

export function jsx<P extends Record<string, unknown>>(
  type: keyof IntrinsicElementMap | ((props: P) => JSX.Element),
  props: P,
): JSX.Element {
  if (typeof type === "function") {
    return type(props);
  }
  return createIntrinsic(type, props as unknown as IntrinsicElementMap[typeof type]);
}

export { jsx as jsxs, jsx as jsxDEV };
export function Fragment(props: { children?: Child }): Child {
  return props.children ?? null;
}
