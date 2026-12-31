import * as Gtk from "@gtkx/gi/gtk";
import * as Pango from "@gtkx/gi/pango";
import {
  configDirtyCountAtom,
  configDirtyEntriesAtom,
  configHasOutdatedAtom,
  configStatusAtom,
  openConfigCommand,
  runConfigSync,
  statusBadge,
  statusDescription,
} from "../services/config-status.ts";
import { closePanel, configPanelRightAtom } from "../services/panels.ts";
import { OverlayPanel } from "../ui/OverlayPanel.tsx";
import { For } from "../ui/runtime.ts";

export function ConfigMenu({ application }: { application: Gtk.Application }) {
  const launch = (cmd: "diff" | "pull" | "reset") => {
    closePanel();
    openConfigCommand(cmd);
  };

  return (
    <OverlayPanel
      panel="config"
      name="shell-config-menu"
      application={application}
      marginRight={configPanelRightAtom}
    >
      <box class="drawer-card config-card" orientation={Gtk.Orientation.VERTICAL} spacing={10} widthRequest={344}>
        <box class="drawer-header" spacing={8} hexpand>
          <label class="drawer-title" label="~/.config" halign={Gtk.Align.START} />
          <label
            class="config-header-count"
            label={(get) => {
              const n = get(configDirtyCountAtom);
              return n === 0 ? "clean" : `${n} dirty`;
            }}
            halign={Gtk.Align.START}
            hexpand
          />
        </box>

        <box
          class="config-dev-banner"
          spacing={6}
          visible={(get) => get(configStatusAtom).devMode !== null}
        >
          <label class="icon config-dev-icon" label="terminal" />
          <label
            class="config-dev-text"
            label={(get) => {
              const dm = get(configStatusAtom).devMode;
              return dm ? `dev config dev active (pid ${dm.pid})` : "";
            }}
            halign={Gtk.Align.START}
            ellipsize={Pango.EllipsizeMode.END}
            hexpand
          />
        </box>

        <label
          class="drawer-empty"
          visible={(get) => get(configDirtyCountAtom) === 0}
          label="All Nix-managed config files are clean"
          halign={Gtk.Align.CENTER}
        />

        <scrolledwindow
          visible={(get) => get(configDirtyCountAtom) > 0}
          hscrollbarPolicy={Gtk.PolicyType.NEVER}
          vscrollbarPolicy={Gtk.PolicyType.AUTOMATIC}
          propagateNaturalHeight
          maxContentHeight={280}
        >
          <box class="config-entry-list" orientation={Gtk.Orientation.VERTICAL} spacing={4}>
            <For
              each={configDirtyEntriesAtom}
              key={(entry) => `${entry.status}:${entry.isDirectory ? "d" : "f"}:${entry.path}`}
            >
              {(entry) => (
                <box class="config-entry-row" spacing={8} tooltipText={statusDescription(entry)}>
                  <label
                    class={`config-badge ${entry.status}`}
                    label={statusBadge(entry.status)}
                    widthChars={2}
                    xalign={0.5}
                  />
                  <label
                    class="config-entry-path"
                    label={entry.path}
                    halign={Gtk.Align.START}
                    xalign={0}
                    ellipsize={Pango.EllipsizeMode.MIDDLE}
                    hexpand
                  />
                </box>
              )}
            </For>
          </box>
        </scrolledwindow>

        <box spacing={6} homogeneous visible={(get) => get(configDirtyCountAtom) > 0}>
          <button
            class="audio-footer-btn"
            onPress={() => launch("diff")}
            tooltipText="Open `dev config diff` in terminal"
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label class="icon audio-footer-icon" label="difference" />
              <label label="Diff" />
            </box>
          </button>

          <button
            class="audio-footer-btn"
            onPress={() => launch("pull")}
            tooltipText="Open `dev config pull` in terminal"
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label class="icon audio-footer-icon" label="download" />
              <label label="Pull" />
            </box>
          </button>

          <button
            class="audio-footer-btn"
            onPress={() => launch("reset")}
            tooltipText="Open `dev config reset` in terminal"
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label class="icon audio-footer-icon" label="undo" />
              <label label="Reset" />
            </box>
          </button>

          <button
            class="audio-footer-btn"
            visible={configHasOutdatedAtom}
            onPress={() => void runConfigSync()}
            tooltipText="Run `xdg-config-sync` to update outdated files"
          >
            <box spacing={5} halign={Gtk.Align.CENTER}>
              <label class="icon audio-footer-icon" label="sync" />
              <label label="Sync" />
            </box>
          </button>
        </box>
      </box>
    </OverlayPanel>
  );
}
