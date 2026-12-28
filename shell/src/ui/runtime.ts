import type * as GObject from "@gtkx/gi/gobject";
import * as Gtk from "@gtkx/gi/gtk";
import { offSignal, onSignal } from "@gtkx/runtime";
import { Atom, AtomRegistry } from "effect/reactivity";

export const registry = AtomRegistry.make();
export type Reactive<T> = T | Atom.Atom<T> | ((get: Atom.AtomContext) => T);

let currentCleanups: Array<() => void> | null = null;

export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const cleanups: Array<() => void> = [];
  const prev = currentCleanups;
  currentCleanups = cleanups;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]!();
      } catch (err) {
        console.error("cleanup failed:", err);
      }
    }
    cleanups.length = 0;
  };

  try {
    return fn(dispose);
  } finally {
    currentCleanups = prev;
  }
}

export function onCleanup(fn: () => void): void {
  currentCleanups?.push(fn);
}

export function bindReactive<T>(value: Reactive<T>, apply: (next: T) => void): void {
  const atom = Atom.isAtom(value)
    ? value
    : typeof value === "function"
      ? Atom.readable(value as (get: Atom.AtomContext) => T)
      : null;
  if (!atom) {
    apply(value as T);
    return;
  }
  onCleanup(registry.subscribe(atom, apply, { immediate: true }));
}

export function connectSignal(
  instance: object,
  signal: string,
  handler: (...args: any[]) => any,
): () => void {
  onSignal(instance, signal, handler);
  return () => offSignal(instance, signal, handler);
}

const gobjectAtomCache = new WeakMap<object, Map<string, Atom.Atom<unknown>>>();

/** Wrap a GObject property as a lazily connected, auto-cleaned Effect Atom. */
export function gobjectAtom<O extends GObject.Object, A>(
  obj: O,
  prop: string,
  read: (obj: O) => A,
): Atom.Atom<A> {
  let byProp = gobjectAtomCache.get(obj);
  if (!byProp) {
    byProp = new Map();
    gobjectAtomCache.set(obj, byProp);
  }
  let atom = byProp.get(prop);
  if (!atom) {
    atom = Atom.readable((get) => {
      get.addFinalizer(connectSignal(obj, `notify::${prop}`, () => get.setSelf(read(obj))));
      return read(obj);
    });
    byProp.set(prop, atom);
  }
  return atom as Atom.Atom<A>;
}

export const DYNAMIC_MOUNT = Symbol("gtk.dynamic-mount");

export interface DynamicMount {
  readonly [DYNAMIC_MOUNT]: true;
  mount(parent: Gtk.Box): void;
}

export const isDynamicMount = (value: unknown): value is DynamicMount =>
  typeof value === "object" && value !== null && DYNAMIC_MOUNT in value;

export function Show<T>(props: {
  when: Reactive<T | null | undefined | false>;
  fallback?: () => JSX.Element | null;
  children: (value: NonNullable<T>) => JSX.Element | null;
}): DynamicMount {
  return {
    [DYNAMIC_MOUNT]: true,
    mount(parent: Gtk.Box) {
      const anchor = new Gtk.Box();
      anchor.setVisible(false);
      parent.append(anchor);

      let widget: Gtk.Widget | null = null;
      let disposeBranch: (() => void) | null = null;
      let lastKey: unknown = Symbol("init");

      const unmount = () => {
        disposeBranch?.();
        disposeBranch = null;
        if (widget) {
          parent.remove(widget);
          widget = null;
        }
      };

      bindReactive(props.when, (val) => {
        const key = val || false;
        if (Object.is(key, lastKey)) return;
        lastKey = key;
        unmount();

        const next = createRoot((dispose) => {
          disposeBranch = dispose;
          return val ? props.children(val as NonNullable<T>) : (props.fallback?.() ?? null);
        });
        if (next && !isDynamicMount(next)) {
          parent.insertChildAfter(next, anchor);
          widget = next;
        }
      });

      onCleanup(() => {
        unmount();
        parent.remove(anchor);
      });
    },
  };
}

export function For<T, K = T>(props: {
  each: Reactive<readonly T[]>;
  key?: (item: T, index: number) => K;
  children: (item: T, index: number) => JSX.Element;
}): DynamicMount {
  return {
    [DYNAMIC_MOUNT]: true,
    mount(parent: Gtk.Box) {
      const anchor = new Gtk.Box();
      anchor.setVisible(false);
      parent.append(anchor);

      const entries = new Map<K, { widget: Gtk.Widget; dispose: () => void }>();

      bindReactive(props.each, (items) => {
        const nextKeys = new Set<K>();
        const ordered: Array<{ key: K; item: T; index: number }> = [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          const key = props.key ? props.key(item, i) : (item as unknown as K);
          if (nextKeys.has(key)) continue;
          nextKeys.add(key);
          ordered.push({ key, item, index: i });
        }

        for (const [k, entry] of entries) {
          if (!nextKeys.has(k)) {
            entry.dispose();
            parent.remove(entry.widget);
            entries.delete(k);
          }
        }

        let prev: Gtk.Widget = anchor;
        for (const { key, item, index } of ordered) {
          let entry = entries.get(key);
          if (!entry) {
            let disposeItem = () => {};
            const el = createRoot((d) => {
              disposeItem = d;
              return props.children(item, index);
            });
            if (isDynamicMount(el)) continue;
            entry = { widget: el, dispose: disposeItem };
            entries.set(key, entry);
            parent.insertChildAfter(el, prev);
          } else {
            parent.reorderChildAfter(entry.widget, prev);
          }
          prev = entry.widget;
        }
      });

      onCleanup(() => {
        for (const entry of entries.values()) {
          entry.dispose();
          parent.remove(entry.widget);
        }
        entries.clear();
        parent.remove(anchor);
      });
    },
  };
}
