import test from "node:test";
import assert from "node:assert/strict";
import { confirmDiscardRichText, confirmDeleteEffect, isRichTextDirty } from "../module/sheets/martial-editor.mjs";

test("编辑器兼容两种脏标记，干净时直接关闭，取消时不删除特效", async () => {
  let prompts = 0;
  let accepted = false;
  globalThis.game = { i18n: { localize: key => key } };
  globalThis.foundry = { applications: { api: { DialogV2: { confirm: async () => { prompts++; return accepted; } } } } };
  const editors = [{ isDirty: false }];
  const sheet = { element: { querySelectorAll: () => editors }, _isRichTextDirty: isRichTextDirty };
  assert.equal(await confirmDiscardRichText(sheet), true);
  assert.equal(prompts, 0);
  editors.push({ isDirty: () => true });
  assert.equal(await confirmDiscardRichText(sheet), false);
  const effect = { deleted: false, async delete() { this.deleted = true; } };
  await confirmDeleteEffect(effect);
  assert.equal(effect.deleted, false);
  accepted = true;
  await confirmDeleteEffect(effect);
  assert.equal(effect.deleted, true);
  assert.equal(prompts, 3);
});
