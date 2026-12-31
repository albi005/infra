import { Atom } from "effect/reactivity";
import { registry } from "../ui/runtime.ts";

export type ActivePanel = "notifications" | "quick" | "audio" | "config" | null;

/** Single source of truth for mutually exclusive overlay popups (drawer, quick menu, audio, config). */
export const activePanelAtom = Atom.make<ActivePanel>(null).pipe(Atom.keepAlive);

/** Right margin (px) used to align the AudioMenu card directly under the clicked Volume button. */
export const audioPanelRightAtom = Atom.make(120).pipe(Atom.keepAlive);

/** Right margin (px) used to align the ConfigMenu card directly under the clicked Config notice button. */
export const configPanelRightAtom = Atom.make(240).pipe(Atom.keepAlive);

export function togglePanel(panel: Exclude<ActivePanel, null>): boolean {
  const next = registry.get(activePanelAtom) === panel ? null : panel;
  registry.set(activePanelAtom, next);
  return next === panel;
}

export function closePanel(): void {
  registry.set(activePanelAtom, null);
}
