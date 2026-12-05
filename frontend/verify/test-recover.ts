import { test } from "node:test";
import assert from "node:assert/strict";
import { planRecovery } from "../lib/recover";

test("the first failures reload by themselves, backing off", () => {
  let saved: string | null = null;
  const delays: (number | null)[] = [];
  for (const now of [1000, 3000, 9000, 20000]) {
    const plan = planRecovery(saved, now);
    delays.push(plan.delayMs);
    saved = plan.save;
  }
  assert.deepEqual(delays, [0, 3000, 10000, null]);   // then it waits for a tap: no reload loop
});

test("old failures are forgotten", () => {
  assert.equal(planRecovery("[1000,2000,3000]", 200000).delayMs, 0);
});

test("unreadable history starts again", () => {
  for (const junk of ["nope", "{}", "null", '["a"]']) assert.equal(planRecovery(junk, 5000).delayMs, 0);
});
