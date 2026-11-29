import { test } from "node:test";
import assert from "node:assert/strict";
import { OnePasswordStore, createStore, KeychainStore } from "../src/secrets/index.js";

test("OnePasswordStore reports an actionable error when the op CLI is missing", async () => {
  const s = new OnePasswordStore({ env: { SWITCHBOARD_OP_BIN: "/nonexistent/op-does-not-exist" } });
  await assert.rejects(s.get({ name: "X", service: "s", account: "a" }), /1Password CLI \(op\) not found/);
  await assert.rejects(s.set({ name: "X", service: "s", account: "a" }, "value"), /1Password CLI \(op\) not found/);
});

test("createStore picks backends", () => {
  assert.ok(createStore("keychain", {}) instanceof KeychainStore);
  assert.ok(createStore("1password", {}) instanceof OnePasswordStore);
  assert.throws(() => createStore("nope", {}), /unknown secret store/);
});
