import { test } from "node:test";
import assert from "node:assert/strict";

const shell = await import("../src/shell.js");

async function withWindow(SleekShell, fn) {
  const events = new EventTarget();
  globalThis.window = { SleekShell, addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events) };
  try { return await fn(events); } finally { delete globalThis.window; }
}

test("outside the app every call is a safe no-op", async () => {
  assert.equal(shell.isShell(), false);
  assert.equal(shell.platform(), null);
  shell.ready(); shell.setTheme({ color: "#000" }); shell.setBadge(2); shell.haptic(); shell.openApp("x");
  assert.equal(await shell.getPushToken(), null);
  assert.equal(typeof shell.onBack(() => true), "function");
});

test("inside the app the calls go to window.SleekShell", async () => {
  const calls = [];
  const fake = { isShell: true, platform: "android",
    ready: () => calls.push("ready"), setTheme: (o) => calls.push(["theme", o]),
    share: async (o) => calls.push(["share", o.url]), saveFile: async (o) => calls.push(["save", o.name]),
    setBadge: (n) => calls.push(["badge", n]), getPushToken: async () => ({ token: "t", platform: "android" }) };
  await withWindow(fake, async () => {
    assert.equal(shell.isShell(), true);
    assert.equal(shell.platform(), "android");
    shell.ready();
    shell.setTheme({ color: "#123456", dark: true });
    assert.equal(await shell.share({ url: "https://a.sleeksky.app/x" }), "shared");
    await shell.saveFile({ name: "a.pdf", data: "AAAA" });
    shell.setBadge(3);
    assert.deepEqual(await shell.getPushToken(), { token: "t", platform: "android" });
  });
  assert.deepEqual(calls, ["ready", ["theme", { color: "#123456", dark: true }], ["share", "https://a.sleeksky.app/x"],
    ["save", "a.pdf"], ["badge", 3]]);
});

test("onBack cancels the shell's back event only when the handler used it", async () => {
  await withWindow({ isShell: true }, (events) => {
    let open = true;
    const off = shell.onBack(() => { if (!open) return false; open = false; return true; });
    const fire = () => events.dispatchEvent(new CustomEvent("sleekshell", { detail: { type: "back" }, cancelable: true }));
    assert.equal(fire(), false); // used: default prevented
    assert.equal(fire(), true);  // nothing left to close
    off();
  });
});
