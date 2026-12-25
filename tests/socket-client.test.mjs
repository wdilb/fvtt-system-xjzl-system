import test from "node:test";
import assert from "node:assert/strict";
import { installSocketClient, xjzlSocket } from "../module/socket-client.mjs";
import { enterSyncScriptContext, XJZLSyncScriptWriteError } from "../module/utils/sync-script-guard.mjs";

test("只有副 GM 的活动 GM 专属请求被重定向，交接后重新读取执行端", () => {
  globalThis.game = { user: { id: "second", isGM: true }, users: { activeGM: { id: "first" } } };
  const socket = {
    executeAsGM(...args) { return ["gm", ...args]; },
    executeAsUser(...args) { return ["user", ...args]; }
  };
  installSocketClient(socket, new Set(["executeContainerTransaction"]));
  assert.equal(xjzlSocket, socket);
  const submit = () => socket.executeAsGM("executeContainerTransaction", 42);
  assert.deepEqual(submit(), ["user", "executeContainerTransaction", "first", 42]);
  assert.deepEqual(socket.executeAsGM("other"), ["gm", "other"]);
  game.users.activeGM.id = "second";
  assert.deepEqual(submit(), ["gm", "executeContainerTransaction", 42]);
  game.user.isGM = false;
  game.users.activeGM.id = "first";
  assert.deepEqual(submit(), ["gm", "executeContainerTransaction", 42]);
  const leave = enterSyncScriptContext({ trigger: "passive" });
  try {
    assert.throws(submit, XJZLSyncScriptWriteError);
    assert.throws(() => socket.executeAsUser("other", "second"), XJZLSyncScriptWriteError);
  } finally {
    leave();
  }
});
