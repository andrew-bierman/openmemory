import { describe, expect, test } from "vitest";
import { emailDeliveryReady, isValidEmail } from "../src/email-delivery";
import { isWorkspaceRoute } from "../src/workspace-routes";

describe("workspace-routes and email-delivery hot-path checks", () => {
  test("isWorkspaceRoute matches workspace & invitation routes cleanly and rejects neighbors", () => {
    expect(isWorkspaceRoute("/v1/workspaces")).toBe(true);
    expect(isWorkspaceRoute("/v1/workspaces/ws_1/shares")).toBe(true);
    expect(isWorkspaceRoute("/v1/workspace-invitations/inv_1/accept")).toBe(
      true,
    );
    expect(isWorkspaceRoute("/v1/workspace")).toBe(false);
    expect(isWorkspaceRoute("/v1/workspaces-extra")).toBe(false);
    expect(isWorkspaceRoute("/v1/memories")).toBe(false);
    expect(isWorkspaceRoute("/mcp")).toBe(false);
  });

  test("emailDeliveryReady and isValidEmail enforce mode, sender, and budget invariants", () => {
    const sender = { send: async () => ({ messageId: "msg_1" }) };
    expect(isValidEmail("login@example.com")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);

    expect(
      emailDeliveryReady({
        EMAIL: sender,
        EMAIL_FROM: "login@example.com",
        EMAIL_MODE: "production",
      }),
    ).toBe(true);

    expect(
      emailDeliveryReady({
        EMAIL: sender,
        EMAIL_FROM: "login@example.com",
        EMAIL_MODE: "staging",
      }),
    ).toBe(false);

    expect(
      emailDeliveryReady(
        {
          EMAIL: sender,
          EMAIL_FROM: "login@example.com",
          EMAIL_MODE: "staging",
          EMAIL_RUN_ID: "run_2026-01",
          EMAIL_RUN_EXPIRES_AT: "2099-01-01T00:00:00.000Z",
          SEND_BUDGET_DB: {} as never,
        },
        () => Date.parse("2026-06-01T00:00:00.000Z"),
      ),
    ).toBe(true);
  });
});
