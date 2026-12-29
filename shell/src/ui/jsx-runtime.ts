import * as Gdk from "@gtkx/gi/gdk";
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

export type Child = Gtk.Widget | DynamicMount | null | undefined | boolean | Child[];
export type LayerAnchor = "top" | "bottom" | "left" | "right";
export type Exclusivity = "exclusive" | "ignore" | "normal";

export interface BaseWidgetProps<W extends Gtk.Widget = Gtk.Widget> {
  readonly class?: Reactive<string>;
  readonly visible?: Reactive<boolean>;
  readonly name?: string;
  readonly tooltipText?: Reactive<string | null>;
  readonly instantTooltip?: Reactive<string | null>;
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

export interface IntrinsicElementMap {
  box: BaseWidgetProps<Gtk.Box> & {
    readonly orientation?: Gtk.Orientation;
    readonly spacing?: number;
    readonly homogeneous?: boolean;
  };
  centerbox: BaseWidgetProps<Gtk.CenterBox>;
  button: BaseWidgetProps<Gtk.Button>;
  label: BaseWidgetProps<Gtk.Label> & {
    readonly label?: Reactive<string>;
    readonly useMarkup?: boolean;
    readonly xalign?: number;
    readonly ellipsize?: Pango.EllipsizeMode;
    readonly wrap?: boolean;
    readonly wrapMode?: Pango.WrapMode;
    readonly lines?: number;
    readonly singleLineMode?: boolean;
    readonly widthChars?: number;
    readonly maxWidthChars?: number;
  };
  image: BaseWidgetProps<Gtk.Image> & {
    readonly file?: Reactive<string | null>;
    readonly iconName?: Reactive<string | null>;
    readonly gicon?: Reactive<Gio.Icon | null>;
    readonly pixelSize?: number;
  };
  levelbar: BaseWidgetProps<Gtk.LevelBar> & {
    readonly minValue?: number;
    readonly maxValue?: number;
    readonly value?: Reactive<number>;
  };
  scale: BaseWidgetProps<Gtk.Scale> & {
    readonly orientation?: Gtk.Orientation;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly value?: Reactive<number>;
    readonly drawValue?: boolean;
    readonly onChangeValue?: (value: number) => void;
  };
  scrolledwindow: BaseWidgetProps<Gtk.ScrolledWindow> & {
    readonly hscrollbarPolicy?: Gtk.PolicyType;
    readonly vscrollbarPolicy?: Gtk.PolicyType;
    readonly propagateNaturalHeight?: boolean;
    readonly maxContentHeight?: number;
  };
  calendar: BaseWidgetProps<Gtk.Calendar>;
  window: BaseWidgetProps<Gtk.Window> & {
    readonly application?: Gtk.Application;
    readonly namespace?: string;
    readonly monitor?: Gdk.Monitor | null;
    readonly layer?: LayerShell.Layer;
    readonly anchors?: readonly LayerAnchor[];
    readonly exclusivity?: Exclusivity;
    readonly keyboardMode?: LayerShell.KeyboardMode;
    readonly marginTop?: number;
    readonly marginBottom?: number;
    readonly marginRight?: number;
    readonly hideOnClose?: boolean;
    readonly onCloseRequest?: () => void;
    readonly closeOnEscape?: () => void;
  };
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

const ANCHOR_EDGE: Record<LayerAnchor, LayerShell.Edge> = {
  top: LayerShell.Edge.TOP,
  bottom: LayerShell.Edge.BOTTOM,
  left: LayerShell.Edge.LEFT,
  right: LayerShell.Edge.RIGHT,
};

function flattenChildren(input: Child, out: Array<Gtk.Widget | DynamicMount> = []): Array<Gtk.Widget | DynamicMount> {
  if (input == null || typeof input === "boolean") return out;
  if (Array.isArray(input)) for (const item of input) flattenChildren(item, out);
  else out.push(input);
  return out;
}

const firstWidget = (children: Array<Gtk.Widget | DynamicMount>) =>
  children.find((c): c is Gtk.Widget => !isDynamicMount(c));

function applyBaseProps<W extends Gtk.Widget>(widget: W, p: BaseWidgetProps<W>): void {
  if (p.name !== undefined) widget.setName(p.name);
  if (p.class !== undefined) {
    bindReactive(p.class, (cls) => widget.setCssClasses(cls.trim().split(/\s+/).filter(Boolean)));
  }
  if (p.visible !== undefined) bindReactive(p.visible, (v) => widget.setVisible(v));
  if (p.tooltipText !== undefined) bindReactive(p.tooltipText, (t) => widget.setTooltipText(t || null));
  if (p.instantTooltip !== undefined) bindInstantTooltip(widget, p.instantTooltip);
  if (p.halign !== undefined) widget.setHalign(p.halign);
  if (p.valign !== undefined) widget.setValign(p.valign);
  if (p.hexpand !== undefined) widget.setHexpand(p.hexpand);
  if (p.vexpand !== undefined) widget.setVexpand(p.vexpand);
  if (p.widthRequest !== undefined || p.heightRequest !== undefined) {
    widget.setSizeRequest(p.widthRequest ?? -1, p.heightRequest ?? -1);
  }
  if (p.slot !== undefined) (widget as SlottedWidget)[SLOT_KEY] = p.slot;
  if (p.onPress !== undefined) bindPress(widget, p.onPress);
  p.ref?.(widget);
}

function buildWidget<K extends keyof IntrinsicElementMap>(
  tag: K,
  rawProps: IntrinsicElementMap[K],
): Gtk.Widget {
  const children = flattenChildren(rawProps.children);

  switch (tag) {
    case "box": {
      const p = rawProps as IntrinsicElementMap["box"];
      const box = new Gtk.Box();
      if (p.orientation !== undefined) box.setOrientation(p.orientation);
      if (p.spacing !== undefined) box.setSpacing(p.spacing);
      if (p.homogeneous !== undefined) box.setHomogeneous(p.homogeneous);
      for (const child of children) {
        if (isDynamicMount(child)) child.mount(box);
        else box.append(child);
      }
      return box;
    }

    case "centerbox": {
      const cb = new Gtk.CenterBox();
      for (const child of children) {
        if (isDynamicMount(child)) continue;
        const slot = (child as SlottedWidget)[SLOT_KEY];
        if (slot === "start") cb.setStartWidget(child);
        else if (slot === "center") cb.setCenterWidget(child);
        else if (slot === "end") cb.setEndWidget(child);
      }
      return cb;
    }

    case "button": {
      const btn = new Gtk.Button();
      const child = firstWidget(children);
      if (child) btn.setChild(child);
      return btn;
    }

    case "label": {
      const p = rawProps as IntrinsicElementMap["label"];
      const lbl = new Gtk.Label();
      if (p.useMarkup !== undefined) lbl.setUseMarkup(p.useMarkup);
      if (p.label !== undefined) {
        bindReactive(p.label, (text) => (p.useMarkup ? lbl.setMarkup(text) : lbl.setLabel(text)));
      }
      if (p.xalign !== undefined) lbl.setXalign(p.xalign);
      if (p.ellipsize !== undefined) lbl.setEllipsize(p.ellipsize);
      if (p.wrap !== undefined) lbl.setWrap(p.wrap);
      if (p.wrapMode !== undefined) lbl.setWrapMode(p.wrapMode);
      if (p.lines !== undefined) lbl.setLines(p.lines);
      if (p.singleLineMode !== undefined) lbl.setSingleLineMode(p.singleLineMode);
      if (p.widthChars !== undefined) lbl.setWidthChars(p.widthChars);
      if (p.maxWidthChars !== undefined) lbl.setMaxWidthChars(p.maxWidthChars);
      return lbl;
    }

    case "image": {
      const p = rawProps as IntrinsicElementMap["image"];
      const img = new Gtk.Image();
      if (p.pixelSize !== undefined) img.setPixelSize(p.pixelSize);
      if (p.file !== undefined) bindReactive(p.file, (f) => img.setFromFile(f || null));
      if (p.iconName !== undefined) bindReactive(p.iconName, (n) => img.setFromIconName(n || null));
      if (p.gicon !== undefined) bindReactive(p.gicon, (g) => (g ? img.setFromGicon(g) : img.clear()));
      return img;
    }

    case "levelbar": {
      const p = rawProps as IntrinsicElementMap["levelbar"];
      const bar = new Gtk.LevelBar();
      if (p.minValue !== undefined) bar.setMinValue(p.minValue);
      if (p.maxValue !== undefined) bar.setMaxValue(p.maxValue);
      if (p.value !== undefined) bindReactive(p.value, (v) => bar.setValue(v));
      return bar;
    }

    case "scale": {
      const p = rawProps as IntrinsicElementMap["scale"];
      const min = p.min ?? 0;
      const max = p.max ?? 1;
      const scale = new Gtk.Scale({
        orientation: p.orientation ?? Gtk.Orientation.HORIZONTAL,
        adjustment: new Gtk.Adjustment({
          lower: min,
          upper: max,
          stepIncrement: p.step ?? 0.05,
          pageIncrement: 0.1,
          value: 0,
        }),
      });
      scale.setDrawValue(p.drawValue ?? false);
      if (p.value !== undefined) {
        bindReactive(p.value, (v) => {
          if (Math.abs(scale.getValue() - v) > 1e-4) scale.setValue(v);
        });
      }
      if (p.onChangeValue) {
        const handler = p.onChangeValue;
        onCleanup(
          connectSignal(scale, "change-value", (_scroll: unknown, value: number) => {
            handler(Math.max(min, Math.min(max, value)));
            return false;
          }),
        );
      }
      return scale;
    }

    case "scrolledwindow": {
      const p = rawProps as IntrinsicElementMap["scrolledwindow"];
      const sw = new Gtk.ScrolledWindow();
      if (p.hscrollbarPolicy !== undefined || p.vscrollbarPolicy !== undefined) {
        sw.setPolicy(
          p.hscrollbarPolicy ?? Gtk.PolicyType.AUTOMATIC,
          p.vscrollbarPolicy ?? Gtk.PolicyType.AUTOMATIC,
        );
      }
      if (p.propagateNaturalHeight !== undefined) sw.setPropagateNaturalHeight(p.propagateNaturalHeight);
      if (p.maxContentHeight !== undefined) sw.setMaxContentHeight(p.maxContentHeight);
      const child = firstWidget(children);
      if (child) sw.setChild(child);
      return sw;
    }

    case "calendar":
      return new Gtk.Calendar();

    case "window": {
      const p = rawProps as IntrinsicElementMap["window"];
      const win = new Gtk.Window();
      win.setDecorated(false);
      // Edge-stretched bars must be resizable; floating popups/drawers size naturally to content
      const anchors = p.anchors ?? [];
      win.setResizable(
        (anchors.includes("left") && anchors.includes("right")) ||
          (anchors.includes("top") && anchors.includes("bottom")),
      );
      if (p.application) win.setApplication(p.application);

      if (LayerShell.isSupported()) {
        LayerShell.initForWindow(win);
        if (p.namespace) LayerShell.setNamespace(win, p.namespace);
        if (p.monitor !== undefined) LayerShell.setMonitor(win, p.monitor);
        if (p.layer !== undefined) LayerShell.setLayer(win, p.layer);
        for (const a of anchors) LayerShell.setAnchor(win, ANCHOR_EDGE[a], true);
        if (p.exclusivity === "exclusive") LayerShell.autoExclusiveZoneEnable(win);
        else if (p.exclusivity === "ignore") LayerShell.setExclusiveZone(win, -1);
        else if (p.exclusivity === "normal") LayerShell.setExclusiveZone(win, 0);
        if (p.keyboardMode !== undefined) LayerShell.setKeyboardMode(win, p.keyboardMode);
        if (p.marginTop !== undefined) LayerShell.setMargin(win, LayerShell.Edge.TOP, p.marginTop);
        if (p.marginBottom !== undefined) LayerShell.setMargin(win, LayerShell.Edge.BOTTOM, p.marginBottom);
        if (p.marginRight !== undefined) LayerShell.setMargin(win, LayerShell.Edge.RIGHT, p.marginRight);
      }

      if (p.hideOnClose || p.onCloseRequest) {
        onCleanup(
          connectSignal(win, "close-request", () => {
            p.onCloseRequest?.();
            win.setVisible(false);
            return true;
          }),
        );
      }

      if (p.closeOnEscape) {
        const onEscape = p.closeOnEscape;
        const key = new Gtk.EventControllerKey();
        onCleanup(
          connectSignal(key, "key-pressed", (keyval: number) => {
            if (keyval === Gdk.KEY_Escape) {
              onEscape();
              return true;
            }
            return false;
          }),
        );
        win.addController(key);
      }

      const child = firstWidget(children);
      if (child) win.setChild(child);
      return win;
    }
  }
}

export function jsx<P extends Record<string, unknown>>(
  type: keyof IntrinsicElementMap | ((props: P) => JSX.Element),
  props: P,
): JSX.Element {
  if (typeof type === "function") return type(props);
  const raw = props as unknown as IntrinsicElementMap[typeof type];
  const widget = buildWidget(type, raw);
  applyBaseProps(widget, raw as BaseWidgetProps<Gtk.Widget>);
  return widget;
}

export { jsx as jsxs, jsx as jsxDEV };
export const Fragment = (props: { children?: Child }): Child => props.children ?? null;
