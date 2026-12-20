import { describe, expect, test } from "vitest";
import {
  createSandboxId,
  createSnapshotId,
  isSandboxTenantId,
  isValidSandboxId,
  isValidSnapshotId,
  normalizeTenantId,
  PLAN_LIMITS,
  SandboxPromoteSchema,
  sandboxTenantId,
  SnapshotRestoreSchema,
} from "./index";

describe("snapshot and sandbox contract", () => {
  test("plan limits cap snapshots, auto retention and sandboxes", () => {
    expect(PLAN_LIMITS.free.maxSnapshots).toBe(3);
    expect(PLAN_LIMITS.pro.maxSnapshots).toBe(50);
    expect(PLAN_LIMITS.free.maxSandboxes).toBe(1);
    expect(PLAN_LIMITS.pro.maxSandboxes).toBe(10);
    expect(PLAN_LIMITS.free.autoSnapshotRetention).toBeGreaterThan(0);
    expect(PLAN_LIMITS.pro.autoSnapshotRetention).toBeGreaterThan(
      PLAN_LIMITS.free.autoSnapshotRetention,
    );
  });

  test("ids are well formed", () => {
    expect(isValidSnapshotId(createSnapshotId())).toBe(true);
    expect(isValidSnapshotId("snap_../../other")).toBe(false);
    expect(isValidSandboxId(createSandboxId())).toBe(true);
    expect(isValidSandboxId("ABC")).toBe(false);
    expect(isValidSandboxId("abc/def/ghij")).toBe(false);
  });

  test("derived sandbox tenant ids cannot be forged through tenant normalization", () => {
    const derived = sandboxTenantId("user-a", "abcdef123456");
    expect(derived).toBe("user-a~sbx-abcdef123456");
    expect(isSandboxTenantId(derived)).toBe(true);
    // A caller-supplied tenant id is normalized and loses the separator.
    expect(normalizeTenantId(derived)).not.toBe(derived);
    expect(isSandboxTenantId(normalizeTenantId(derived))).toBe(false);
  });

  test("restore and promote default to safe modes", () => {
    expect(SnapshotRestoreSchema.parse({ confirmTenantId: "t" })).toEqual({
      confirmTenantId: "t",
      preview: false,
      mode: "replace",
      conflictPolicy: "skip",
    });
    expect(SandboxPromoteSchema.parse({})).toEqual({
      preview: false,
      conflictPolicy: "skip",
    });
  });
});
