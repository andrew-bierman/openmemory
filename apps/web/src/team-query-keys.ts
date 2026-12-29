import type {
  SharedMemoryPage,
  TeamMember,
  TeamWorkspace,
} from "@openmemory/client";

export const EMPTY_TEAMS: TeamWorkspace[] = [];
export const EMPTY_MEMBERS: TeamMember[] = [];
export const EMPTY_SHARED_PAGE: SharedMemoryPage = {
  items: [],
  ranking: "page-local",
};

export const teamKeys = {
  workspaces: (userId: string) => ["openmemory", "teams", userId] as const,
  members: (userId: string, teamId: string) =>
    ["openmemory", "team-members", userId, teamId] as const,
  sharedPrefix: (userId: string, teamId: string) =>
    ["openmemory", "team-shared", userId, teamId] as const,
  shared: (
    userId: string,
    teamId: string,
    query: string,
    cursor: string | undefined,
  ) =>
    [
      "openmemory",
      "team-shared",
      userId,
      teamId,
      query,
      cursor ?? null,
    ] as const,
};

export function resolveSelectedTeamId(
  teams: readonly TeamWorkspace[],
  preferredId: string,
): string {
  if (preferredId && teams.some((team) => team.id === preferredId)) {
    return preferredId;
  }
  return teams[0]?.id ?? "";
}

export function formatTeamError(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Team request failed. Try again.";
}
