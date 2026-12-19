import { test } from "node:test";
import assert from "node:assert/strict";

const shell = await import("../src/shell.js");

async function withWindow(SleekShell, fn) {
  const events = new EventTarget();
  globalThis.window = { SleekShell, addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events) };
  try { return await fn(events); } finally { delete globalThis.window; }
}

test("outside the app: call rejects 'unavailable', the rest are safe", async () => {
  assert.equal(shell.isShell(), false);
  assert.equal(shell.has("share"), false);
  await assert.rejects(shell.call("share", {}), { code: "unavailable" });
  assert.equal(typeof shell.on("back", () => true), "function");
  shell.ready(); shell.setTheme({ color: "#000" });
  assert.equal(await shell.getPushToken(), null);
  assert.equal(await shell.share({ url: "x" }), "unavailable");
});

test("inside the app: any name goes through SleekShell.call, so new features need no package change", async () => {
  const calls = [];
  const fake = { isShell: true, platform: "ios", features: ["share", "scanBarcode"],
    call: async (name, args) => { calls.push([name, args]); return name === "scanBarcode" ? { code: "123" } : null; } };
  await withWindow(fake, async () => {
    assert.equal(shell.has("scanBarcode"), true);
    assert.equal(shell.has("nfc"), false);
    assert.deepEqual(await shell.call("scanBarcode", { formats: ["qr"] }), { code: "123" });
    shell.setTheme({ color: "#123456", dark: true });
  });
  assert.deepEqual(calls, [["scanBarcode", { formats: ["qr"] }], ["theme", { color: "#123456", dark: true }]]);
});

test("on() marks a cancelable event handled only when fn returns true", async () => {
  await withWindow({ isShell: true }, (events) => {
    let open = true;
    const off = shell.on("back", () => { if (!open) return false; open = false; return true; });
    const fire = () => events.dispatchEvent(new CustomEvent("sleekshell", { detail: { type: "back" }, cancelable: true }));
    assert.equal(fire(), false);
    assert.equal(fire(), true);
    off();
  });
});
