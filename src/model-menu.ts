import type { MenuItemConstructorOptions as Item } from "electron";
import { listModels, routes, sameModel, type Choice } from "./providers.js";

export function modelMenu(current: () => Choice | undefined, select: (choice?: Choice) => void) {
  let models: Choice[] = [];
  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      models = await listModels(AbortSignal.timeout(7000));
    } finally {
      busy = false;
    }
  }
  void refresh();
  return (): Item[] => {
    const selected = current();
    const checked = (m: Choice) => sameModel(selected, m);
    const entry = (m: Choice): Item => ({
      type: "checkbox",
      checked: checked(m),
      label: m.spec.split("/")[1],
      click: async () => {
        if (checked(m)) return;
        const { dialog } = require("electron") as typeof import("electron");
        const billing =
          m.route === "Azure API"
            ? "Azure bills this resource for API usage.\n" + new URL(m.origin!).hostname
            : "This uses your " +
              (m.route === "ChatGPT login" ? "Codex" : "Claude Code") +
              " sign-in and can count toward plan limits or enabled overages.";
        const result = await dialog.showMessageBox({
          type: "question",
          buttons: ["Cancel", "Use model"],
          defaultId: 0,
          cancelId: 0,
          message: "Use " + m.spec + " for highlights?",
          detail:
            "Thought Pet will send excerpts of new T3 reasoning summaries to this model. " + billing,
        });
        if (result.response === 1) select(m);
      },
    });
    const items: Item[] = [
      { label: "Phrase matching only", type: "checkbox", checked: !selected, click: () => select() },
      { type: "separator" },
    ];
    if (selected && !busy && !models.some(checked))
      items.push({ label: "Unavailable · " + selected.spec, enabled: false });
    for (const route of routes) {
      const group = models.filter((m) => m.route === route);
      if (group.length)
        items.push({
          label: route === "Azure API" ? "Azure API · metered" : route,
          submenu: group.map(entry),
        });
    }
    if (!models.length)
      items.push({
        label: busy ? "Loading models…" : "Sign in to Codex or Claude, or configure Azure",
        enabled: false,
      });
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
