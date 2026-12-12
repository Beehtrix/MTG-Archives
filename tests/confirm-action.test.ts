import assert from "node:assert/strict";
import test from "node:test";
import { confirmAction } from "../components/feedback/confirmAction";

test("the dialog keeps literal selection names and returns the user's choice", () => {
  const messages: string[] = [];
  const prior = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    confirm(message: string) { messages.push(message); return messages.length === 2; },
  } });
  try {
    assert.equal(confirmAction("Remove {selection}?", "Box $&"), false);
    assert.equal(confirmAction("Discard unsaved edits?"), true);
    assert.deepEqual(messages, ["Remove Box $&?", "Discard unsaved edits?"]);
  } finally {
    if (prior) Object.defineProperty(globalThis, "window", prior);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
