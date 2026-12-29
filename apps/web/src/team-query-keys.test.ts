import type { TeamWorkspace } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import {
  formatTeamError,
  resolveSelectedTeamId,
  teamKeys,
} from "./team-query-keys";

const team = (id: string, name: string): TeamWorkspace => ({
  id,
  memberId: `mem_${id}`,
  name,
  ownerUserId: "user_a",
  role: "owner",
});

describe("team query keys and helpers", () => {
  test("scopes workspace, member, and shared memory query keys by userId and teamId", () => {
    expect(teamKeys.workspaces("user_a")).not.toEqual(
      teamKeys.workspaces("user_b"),
    );
    expect(teamKeys.members("user_a", "team_1")).toEqual([
      "openmemory",
      "team-members",
      "user_a",
      "team_1",
    ]);
    expect(teamKeys.shared("user_a", "team_1", "alpha", undefined)).toEqual([
      "openmemory",
      "team-shared",
      "user_a",
      "team_1",
      "alpha",
      null,
    ]);
    expect(teamKeys.shared("user_a", "team_1", "alpha", "cur_2")).toEqual([
      "openmemory",
      "team-shared",
      "user_a",
      "team_1",
      "alpha",
      "cur_2",
    ]);
    expect(
      teamKeys
        .shared("user_a", "team_1", "alpha", "cur_2")
        .slice(0, teamKeys.sharedPrefix("user_a", "team_1").length),
    ).toEqual([...teamKeys.sharedPrefix("user_a", "team_1")]);
  });

  test("resolveSelectedTeamId preserves valid selection and falls back to first team", () => {
    const teams = [team("team_1", "Alpha"), team("team_2", "Beta")];
    expect(resolveSelectedTeamId(teams, "team_2")).toBe("team_2");
    expect(resolveSelectedTeamId(teams, "")).toBe("team_1");
    expect(resolveSelectedTeamId(teams, "team_removed")).toBe("team_1");
    expect(resolveSelectedTeamId([], "team_1")).toBe("");
  });

  test("formatTeamError extracts Error messages and falls back safely", () => {
    expect(formatTeamError(new Error("Forbidden"))).toBe("Forbidden");
    expect(formatTeamError("boom")).toBe("Team request failed. Try again.");
    expect(formatTeamError(null)).toBe("Team request failed. Try again.");
  });
});
