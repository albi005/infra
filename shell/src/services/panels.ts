import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export type ActivePanel = "notifications" | "quick" | "audio" | null;

/** Single source of truth for mutually exclusive overlay popups (drawer, quick menu, audio). */
export const activePanelAtom = Atom.make<ActivePanel>(null).pipe(Atom.keepAlive);

/** Right margin (px) used to align the AudioMenu card directly under the clicked Volume button. */
export const audioPanelRightAtom = Atom.make(120).pipe(Atom.keepAlive);

export function togglePanel(panel: Exclude<ActivePanel, null>): boolean {
  const next = registry.get(activePanelAtom) === panel ? null : panel;
  registry.set(activePanelAtom, next);
  return next === panel;
}

export function closePanel(): void {
  registry.set(activePanelAtom, null);
}
