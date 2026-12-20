import type { OpenMemoryPlan } from "@openmemory/client";

/**
 * Operator queries live outside the `openmemory` prefix so workspace
 * sign-out/refresh never touches them. Keys carry a credential revision,
 * never the operator secret itself.
 */
export type OperatorScope = readonly [apiBaseUrl: string, revision: number];

export const operatorKeys = {
  all: ["openmemory-operator"] as const,
  /** Last resolved operator session; read-only cache used by the sidebar. */
  sessionProbe: ["openmemory-operator", "session-probe"] as const,
  session: (scope: OperatorScope) =>
    ["openmemory-operator", "session", ...scope] as const,
  tenants: (scope: OperatorScope, q: string, plan: OpenMemoryPlan | "all") =>
    ["openmemory-operator", "tenants", ...scope, q, plan] as const,
  tenantsPrefix: ["openmemory-operator", "tenants"] as const,
  audit: (scope: OperatorScope) =>
    ["openmemory-operator", "audit", ...scope] as const,
  auditPrefix: ["openmemory-operator", "audit"] as const,
};
