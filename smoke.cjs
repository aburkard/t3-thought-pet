// Run with Electron after building. Never connects to the user's T3 instance.
const { app, BrowserWindow, Menu, dialog } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "t3-pet-test-"));
app.setPath("appData", root);
app.setPath("userData", root);
app.dock?.hide();
process.env.XDG_CONFIG_HOME = root;
process.env.XDG_STATE_HOME = root;
fs.mkdirSync(path.join(root, "opencode"));
const service = {
  url: "http://127.0.0.1:12345",
  pid: process.pid,
  version: "2.5.1",
  password: "fixture",
};
fs.writeFileSync(path.join(root, "opencode", "service.json"), JSON.stringify(service));
const posts = [];
let finishRequest;
globalThis.fetch = async (url, init) => {
  if (url.pathname === "/api/info")
    return Response.json({ pid: service.pid, version: service.version });
  if (url.pathname === "/api/integration")
    return Response.json({
      data: [{ id: "openai", connections: [{ type: "credential", method: "oauth" }] }],
    });
  if (url.pathname === "/api/provider") return Response.json({ data: [{ id: "openai" }] });
  if (url.pathname === "/api/model")
    return Response.json({
      data: [{ id: "gpt-6-luna", providerID: "openai", name: "Luna", enabled: true }],
    });
  if (url.pathname === "/api/experimental/generate/text") {
    posts.push(JSON.parse(init.body));
    await new Promise((resolve) => {
      finishRequest = resolve;
    });
    return Response.json({
      data: {
        text: JSON.stringify({
          interesting: true,
          mood: "double-take",
          snippet: "My little patch just deleted the entire moon.",
        }),
      },
    });
  }
  throw Error("Unexpected request");
};
let accept = false;
dialog.showMessageBox = async () => ({ response: accept ? 1 : 0, checkboxChecked: false });
const file = path.join(root, "fixture.sqlite");
process.env.THOUGHT_PET_OPTIONS = JSON.stringify({ db: file });
const db = new DatabaseSync(file);
db.exec(`
  CREATE TABLE orchestration_v2_projection_runs(run_id TEXT,thread_id TEXT,status TEXT,provider TEXT);
  CREATE TABLE orchestration_v2_projection_turn_items(run_id TEXT,thread_id TEXT,type TEXT,status TEXT,payload_json TEXT);
`);

let template;
const nativeMenu = Menu.buildFromTemplate.bind(Menu);
Menu.buildFromTemplate = (entries) => {
  template = entries;
  nativeMenu(entries);
  return { popup() {} };
};
app.on("browser-window-created", (_, win) => {
  win.showInactive = () => {};
  win.webContents.on("preload-error", () => {
    throw Error("Preload failed");
  });
});
require(process.argv[2] || "./dist/main.cjs");
async function check() {
  await app.whenReady();
  await delay(800);
  const [win] = BrowserWindow.getAllWindows();
  assert(win);
  const evaluate = (code) => win.webContents.executeJavaScript(code);
  const read = () =>
    evaluate(`({
    char: document.querySelector(".tp-svg")?.dataset.char,
    mood: document.querySelector(".tp-svg")?.dataset.mood,
    text: document.querySelector("#bubble").textContent,
    height: document.querySelector(".tp-svg")?.getBoundingClientRect().height,
    top: document.querySelector("#bubble").getBoundingClientRect().top,
    bottom: document.querySelector("#bubble").getBoundingClientRect().bottom,
  })`);
  const menu = async () => {
    template = null;
    await evaluate(
      'document.querySelector("#pet-btn").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true}))',
    );
    await delay(75);
    assert(template);
    return (label) => template.find((i) => i.label === label);
  };
  const capture = async (name) => {
    if (process.env.PET_SCREENSHOTS) {
      const shot = await win.webContents.capturePage(undefined, { stayHidden: true });
      fs.writeFileSync(path.join(process.env.PET_SCREENSHOTS, name + ".png"), shot.toPNG());
    }
  };
  assert.equal((await read()).char, "goldie");
  db.exec(`INSERT INTO orchestration_v2_projection_runs VALUES('r','t','running','Demo');
    INSERT INTO orchestration_v2_projection_turn_items VALUES('r','t','reasoning','completed',
      '{"text":"Wait a second! The test was passing for entirely the wrong reason."}');`);
  await delay(850);
  assert.match((await read()).text, /Wait a second!/);
  await capture("highlight");
  await evaluate('document.querySelector("#bubble").click()');
  await delay(90);
  assert.equal((await read()).text, "");
  assert.equal(posts.length, 0);
  const picker = async () => (await menu())("Curator Model").submenu;
  const lunar = async () =>
    (await picker())
      .find((i) => i.label === "ChatGPT login")
      .submenu.find((i) => i.label.startsWith("gpt-6-luna"));
  await (await lunar()).click();
  assert.equal((await lunar()).checked, false);
  accept = true;
  await (await lunar()).click();
  assert.equal((await lunar()).checked, true);
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "pet.json")));
  assert.equal(saved.curator.spec, "openai/gpt-6-luna");
  db.exec(`INSERT INTO orchestration_v2_projection_turn_items VALUES('r','t','reasoning','completed',
    '{"text":"My little patch just deleted the entire moon."}');`);
  await delay(3200);
  db.exec(`INSERT INTO orchestration_v2_projection_turn_items VALUES('r','t','reasoning','completed',
    '{"text":"The next summary arrived before the first model response."}');`);
  await delay(700);
  finishRequest();
  await delay(700);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].model.id, "gpt-6-luna");
  assert.match((await read()).text, /entire moon/);
  (await picker())[0].click();
  assert.equal((await lunar()).checked, false);
  const item = await menu();
  assert(item("Quit Thought Pet"));
  for (const entry of item("Character").submenu.slice(0, 7)) {
    entry.click();
    await delay(65);
    assert.equal((await read()).char, entry.label.split(" ")[0].toLowerCase());
  }
  item("Character").submenu[0].click();
  for (const [index, size] of [68, 88, 112].entries()) {
    item("Size").submenu[index].click();
    await delay(90);
    assert.equal((await read()).height, size);
  }
  item("Play Live Demo").click();
  await delay(450);
  const result = await read();
  assert.match(result.text, /Demo/);
  assert(result.top >= 0 && result.bottom <= 440);
  await capture("demo");
  (await menu())("Stop Demo").click();
  (await menu())("Pause").click();
  assert((await menu())("Resume"));
  console.log(
    "Electron smoke passed: live highlight, dismissal, model selection and verified quote, seven pets, three sizes, demo, pause.",
  );
}
check()
  .then(() => app.quit())
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
app.on("will-quit", () => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
