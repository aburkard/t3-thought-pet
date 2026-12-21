import type { MenuItemConstructorOptions as Item } from "electron";
import { connect, startLocalService, type Candidate, type Choice } from "./opencode.js";

export function modelMenu(current: () => Choice | undefined, select: (choice?: Choice) => void) {
  let models: Candidate[] = [];
  let message = "Loading OpenCode models…";
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const start = current() ? startLocalService : undefined;
      const signal = AbortSignal.timeout(start ? 15000 : 4500);
      models = await (await connect(signal, undefined, start)).list(current());
      message = "No enabled text models in OpenCode";
    } catch {
      models = [];
      message = "Start the OpenCode 2 service";
    } finally {
      busy = false;
    }
  }
  void refresh();
  return (): Item[] => {
    const selected = current();
    const checked = (m: Candidate) => selected?.spec === m.spec && selected.route === m.route;
    const entry = (m: Candidate): Item => ({
      type: "checkbox",
      checked: checked(m),
      label: m.id + (m.tier === "expensive" ? " (high usage)" : ""),
      click: async () => {
        if (checked(m)) return;
        const { dialog } = require("electron") as typeof import("electron");
        const billing =
          m.route === "Other billing"
            ? "This connection may charge an API key. Check billing in OpenCode."
            : "This uses your OpenCode sign-in and can count toward plan limits or enabled overages.";
        const result = await dialog.showMessageBox({
          type: "question",
          buttons: ["Cancel", "Use model"],
          defaultId: 0,
          cancelId: 0,
          message: "Use " + m.spec + " for highlights?",
          detail:
            "Thought Pet will send excerpts of new T3 reasoning summaries to this model through OpenCode during work. " +
            billing +
            (m.tier === "expensive" ? " This model may use substantial quota." : ""),
        });
        if (result.response === 1) select({ spec: m.spec, route: m.route });
      },
    });
    const items: Item[] = [
      { label: "Phrase matching only", type: "checkbox", checked: !selected, click: () => select() },
      { type: "separator" },
    ];
    if (selected && !models.some(checked))
      items.push({ label: "Unavailable · " + selected.spec, enabled: false });
    for (const route of ["ChatGPT login", "Claude Agent login"] as const) {
      const group = models.filter((m) => m.route === route);
      if (group.length) items.push({ label: route, submenu: group.map(entry) });
    }
    const other = models.filter((m) => m.route === "Other billing");
    if (other.length)
      items.push({
        label: "Other providers · may incur charges",
        submenu: [...new Set(other.map((m) => m.providerID))].map((id) => ({
          label: id,
          submenu: other.filter((m) => m.providerID === id).map(entry),
        })),
      });
    if (!models.length)
      items.push({ label: busy ? "Loading OpenCode models…" : message, enabled: false });
    items.push(
      { type: "separator" },
      {
        label: "Refresh models",
        click: () => {
          void refresh();
        },
      },
    );
    return items;
  };
}
