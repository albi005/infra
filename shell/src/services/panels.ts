import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export type ActivePanel = "notifications" | "quick" | null;

/** Single source of truth for mutually exclusive overlay panels (drawer & quick menu). */
export const activePanelAtom = Atom.make<ActivePanel>(null).pipe(Atom.keepAlive);

export function togglePanel(panel: Exclude<ActivePanel, null>): boolean {
  const next = registry.get(activePanelAtom) === panel ? null : panel;
  registry.set(activePanelAtom, next);
  return next === panel;
}

export function closePanel(): void {
  registry.set(activePanelAtom, null);
}
