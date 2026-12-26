import { describe, expect, test } from "vitest";
import {
  classifyV1BearerAccess,
  requiredV1BearerScopes,
} from "../src/v1-bearer-access";

describe("REST access for OAuth bearer tokens", () => {
  test.each([
    ["GET", "/v1/memories"],
    ["GET", "/v1/memories/mem_1"],
    ["GET", "/v1/memories/mem_1/history"],
    ["GET", "/v1/lenses"],
    ["HEAD", "/v1/memories"],
    ["GET", "/v1/sources/src_1"],
    ["GET", "/v1/profile"],
    ["GET", "/v1/readiness"],
    ["GET", "/v1/snapshots"],
    ["GET", "/v1/graph/edges"],
    ["GET", "/v1/graph/stats"],
    ["GET", "/v1/graph/relationships"],
    ["GET", "/v1/graph/mem_1/neighbors"],
    ["GET", "/v1/dream/runs"],
    ["GET", "/v1/dream/runs/run_1"],
    ["GET", "/v1/lenses/a/hidden"],
    ["POST", "/v1/search"],
    ["POST", "/v1/recall"],
    ["POST", "/v1/context"],
    ["POST", "/v1/imports/preview"],
    ["post", "/v1/search/"],
    // Only the two admin prefixes are closed to GET, not their lookalikes.
    ["GET", "/v1/pluginsx"],
  ])("%s %s only reads", (method, path) => {
    expect(classifyV1BearerAccess(method, path)).toBe("read");
  });

  test.each([
    ["POST", "/v1/memories"],
    ["POST", "/v1/ingest"],
    ["POST", "/v1/sources"],
    ["POST", "/v1/sources/async"],
    ["POST", "/v1/conversations"],
    ["POST", "/v1/conversations/async"],
    ["PATCH", "/v1/memories/mem_1"],
    ["DELETE", "/v1/memories/mem_1"],
    ["POST", "/v1/memories/mem_1/feedback"],
    ["POST", "/v1/graph/edges"],
    ["POST", "/v1/snapshots"],
    ["POST", "/v1/exports"],
    ["POST", "/v1/dream/analyze"],
    // The routes themselves refuse a token when the run rewrites memories.
    ["POST", "/v1/dream/runs/run_1/apply"],
    ["POST", "/v1/dream/runs/run_1/revert"],
    ["POST", "/v1/memories/"],
  ])("%s %s is an ordinary memory write", (method, path) => {
    expect(classifyV1BearerAccess(method, path)).toBe("write");
  });

  test.each([
    ["DELETE", "/v1/tenant"],
    ["POST", "/v1/imports"],
    ["POST", "/v1/snapshots/snap_1/restore"],
    ["DELETE", "/v1/snapshots/snap_1"],
    ["POST", "/v1/sandboxes"],
    ["GET", "/v1/sandboxes"],
    ["HEAD", "/v1/sandboxes"],
    ["GET", "/v1/sandboxes/box_1"],
    ["GET", "/v1/plugins"],
    ["GET", "/v1/plugins/plug_1"],
    ["GET", "/v1/plugins/"],
    ["DELETE", "/v1/sandboxes/box_1"],
    ["POST", "/v1/sandboxes/box_1/promote"],
    ["POST", "/v1/plugins"],
    ["PATCH", "/v1/plugins/plug_1"],
    ["DELETE", "/v1/plugins/plug_1"],
    ["POST", "/v1/plugins/plug_1/test"],
    ["POST", "/v1/index/repair"],
    ["POST", "/v1/dream/runs/run_1/apply/extra"],
    ["DELETE", "/v1/dream/runs/run_1"],
    ["PUT", "/v1/lenses/a"],
    ["DELETE", "/v1/lenses/a"],
    ["POST", "/v1/lenses/a/memories"],
    ["POST", "/v1/lenses/preview"],
    // Not on any list: a route added later starts closed.
    ["POST", "/v1/whatever"],
    ["PUT", "/v1/memories/mem_1"],
    ["DELETE", "/v1/memories"],
    // Bulk forget is destructive at scale: dashboard session only.
    ["POST", "/v1/memories/forget"],
    ["POST", "/v1/memories/mem_1/feedback/extra"],
    ["POST", "/v1/search/extra"],
    ["DELETE", "/v1/search"],
  ])("%s %s needs a dashboard session", (method, path) => {
    expect(classifyV1BearerAccess(method, path)).toBe("session_only");
  });

  test("writes need the read scope as well as the write scope", () => {
    expect(requiredV1BearerScopes("read")).toEqual(["memory:read"]);
    expect(requiredV1BearerScopes("write")).toEqual([
      "memory:read",
      "memory:write",
    ]);
    expect(requiredV1BearerScopes("session_only")).toBeUndefined();
  });
});
