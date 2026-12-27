import type * as GObject from "@gtkx/gi/gobject";
import * as Gtk from "@gtkx/gi/gtk";
import { offSignal, onSignal } from "@gtkx/runtime";
import { Atom, AtomRegistry } from "effect/reactivity";

/** Shared AtomRegistry for the entire desktop shell. */
export const registry = AtomRegistry.make();

/** Any static value, Effect Atom, or inline derived `(get) => T` computation. */
export type Reactive<T> = T | Atom.Atom<T> | ((get: Atom.AtomContext) => T);

// ---------------------------------------------------------------------------
// Disposal owner scopes (Solid/Gnim-style)
// ---------------------------------------------------------------------------

interface Owner {
  readonly cleanups: Array<() => void>;
}

let currentOwner: Owner | null = null;

export function createRoot<T>(fn: (dispose: () => void) => T): T {
  const owner: Owner = { cleanups: [] };
  const prev = currentOwner;
  currentOwner = owner;
  let disposed = false;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (let i = owner.cleanups.length - 1; i >= 0; i--) {
      try {
        owner.cleanups[i]!();
      } catch (err) {
        console.error("cleanup failed:", err);
      }
    }
    owner.cleanups.length = 0;
  };

  try {
    return fn(dispose);
  } finally {
    currentOwner = prev;
  }
}

export function onCleanup(fn: () => void): void {
  if (currentOwner) {
    currentOwner.cleanups.push(fn);
  }
}

// ---------------------------------------------------------------------------
// Atom / GObject reactive helpers
// ---------------------------------------------------------------------------

export function toAtom<T>(value: Reactive<T>): Atom.Atom<T> | null {
  if (Atom.isAtom(value)) return value;
  if (typeof value === "function") {
    return Atom.readable(value as (get: Atom.AtomContext) => T);
  }
  return null;
}

export function bindReactive<T>(value: Reactive<T>, apply: (next: T) => void): void {
  const atom = toAtom(value);
  if (!atom) {
    apply(value as T);
    return;
  }
  const unsub = registry.subscribe(atom, apply, { immediate: true });
  onCleanup(unsub);
}

/** Connect a GObject signal and return a disposer (`offSignal`). */
export function connectSignal(
  instance: object,
  signal: string,
  handler: (...args: any[]) => any,
): () => void {
  onSignal(instance, signal, handler);
  return () => offSignal(instance, signal, handler);
}

const gobjectAtomCache = new WeakMap<object, Map<string, Atom.Atom<unknown>>>();

/**
 * Wrap a GObject property as a cached Effect Atom.
 * Connects `notify::<prop>` lazily when read and disconnects automatically via
 * `get.addFinalizer` once no subscriber remains.
 */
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
      const off = connectSignal(obj, `notify::${prop}`, () => {
        get.setSelf(read(obj));
      });
      get.addFinalizer(off);
      return read(obj);
    });
    byProp.set(prop, atom);
  }
  return atom as Atom.Atom<A>;
}

// ---------------------------------------------------------------------------
// Dynamic GTK container mounts (<Show>, <For>)
// ---------------------------------------------------------------------------

export const DYNAMIC_MOUNT = Symbol("gtk.dynamic-mount");

export interface DynamicMount {
  readonly [DYNAMIC_MOUNT]: true;
  mount(parent: Gtk.Box): void;
}

export function isDynamicMount(value: unknown): value is DynamicMount {
  return typeof value === "object" && value !== null && DYNAMIC_MOUNT in value;
}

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

      let mountedWidget: Gtk.Widget | null = null;
      let disposeBranch: (() => void) | null = null;
      let lastKey: unknown = Symbol("init");

      const unmount = () => {
        if (disposeBranch) {
          disposeBranch();
          disposeBranch = null;
        }
        if (mountedWidget) {
          parent.remove(mountedWidget);
          mountedWidget = null;
        }
      };

      const render = (val: T | null | undefined | false) => {
        const key = val ? val : false;
        if (Object.is(key, lastKey)) return;
        lastKey = key;
        unmount();

        const next = createRoot((dispose) => {
          disposeBranch = dispose;
          return val ? props.children(val as NonNullable<T>) : (props.fallback?.() ?? null);
        });

        if (next && !isDynamicMount(next)) {
          parent.insertChildAfter(next, anchor);
          mountedWidget = next;
        }
      };

      bindReactive(props.when, render);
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

      interface Entry {
        widget: Gtk.Widget;
        dispose: () => void;
      }

      const entries = new Map<K, Entry>();

      const clearAll = () => {
        for (const entry of entries.values()) {
          entry.dispose();
          parent.remove(entry.widget);
        }
        entries.clear();
      };

      const reconcile = (items: readonly T[]) => {
        const nextKeys = new Set<K>();
        const ordered: Array<{ key: K; item: T; index: number }> = [];

        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          const k = props.key ? props.key(item, i) : (item as unknown as K);
          if (nextKeys.has(k)) continue;
          nextKeys.add(k);
          ordered.push({ key: k, item, index: i });
        }

        // Remove items no longer present
        for (const [k, entry] of entries) {
          if (!nextKeys.has(k)) {
            entry.dispose();
            parent.remove(entry.widget);
            entries.delete(k);
          }
        }

        // Insert new items and maintain order after anchor
        let prev: Gtk.Widget = anchor;
        for (const { key, item, index } of ordered) {
          let entry = entries.get(key);
          if (!entry) {
            let disposeItem = () => {};
            const el = createRoot((dispose) => {
              disposeItem = dispose;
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
      };

      bindReactive(props.each, reconcile);
      onCleanup(() => {
        clearAll();
        parent.remove(anchor);
      });
    },
  };
}
