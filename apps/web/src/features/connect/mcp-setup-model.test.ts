import type { OAuthClientRegistration } from "@openmemory/client";
import { describe, expect, test } from "vitest";
import { getMcpEndpoints } from "./mcp-clients";
import {
  buildMcpClientConfigJson,
  filterOAuthClients,
  getEndpointFieldEntries,
  getOAuthClientCounts,
} from "./mcp-setup-model";

const ENDPOINTS = getMcpEndpoints(
  "https://openmemory.example.com",
  "sbx-1",
  "coding",
);

const CLIENTS: OAuthClientRegistration[] = [
  {
    clientId: "client-active-1",
    createdAt: "2026-06-01T00:00:00.000Z",
    disabled: false,
    grantTypes: ["authorization_code"],
    name: "Cursor MCP",
    public: true,
    redirectUris: ["http://127.0.0.1:39123/callback"],
    requirePKCE: true,
    responseTypes: ["code"],
    scopes: ["openid", "memory:read"],
    tokenEndpointAuthMethod: "none",
  },
  {
    clientId: "client-disabled-1",
    createdAt: "2026-06-02T00:00:00.000Z",
    disabled: true,
    grantTypes: ["authorization_code"],
    name: "Old CLI",
    public: true,
    redirectUris: ["http://127.0.0.1:39124/callback"],
    requirePKCE: true,
    responseTypes: ["code"],
    scopes: ["openid"],
    tokenEndpointAuthMethod: "none",
  },
];

describe("mcp-setup-model", () => {
  test("returns ordered endpoint fields for copy and label binding", () => {
    expect(getEndpointFieldEntries(ENDPOINTS)).toEqual([
      {
        id: "mcpUrl",
        label: "Server URL",
        value: "https://openmemory.example.com/mcp?sandbox=sbx-1&lens=coding",
      },
      {
        id: "issuer",
        label: "OAuth issuer",
        value: "https://openmemory.example.com/api/auth",
      },
      {
        id: "authorizationMetadata",
        label: "Authorization metadata",
        value:
          "https://openmemory.example.com/.well-known/oauth-authorization-server/api/auth",
      },
      {
        id: "resourceMetadata",
        label: "Protected resource metadata",
        value:
          "https://openmemory.example.com/.well-known/oauth-protected-resource/mcp",
      },
    ]);
  });

  test("serializes client-config.json with transport, endpoints, and scopes", () => {
    const parsed = JSON.parse(
      buildMcpClientConfigJson(ENDPOINTS, ["openid", "memory:read"]),
    );
    expect(parsed).toEqual({
      authorizationServer: ENDPOINTS.authServerMetadataUrl,
      protectedResource: ENDPOINTS.protectedResourceMetadataUrl,
      scopes: ["openid", "memory:read"],
      transport: "streamable-http",
      url: ENDPOINTS.mcpUrl,
    });
  });

  test("counts and filters OAuth clients by status", () => {
    expect(getOAuthClientCounts(CLIENTS)).toEqual({
      active: 1,
      disabled: 1,
      total: 2,
    });
    expect(filterOAuthClients(CLIENTS, "all").map((c) => c.clientId)).toEqual([
      "client-active-1",
      "client-disabled-1",
    ]);
    expect(
      filterOAuthClients(CLIENTS, "active").map((c) => c.clientId),
    ).toEqual(["client-active-1"]);
    expect(
      filterOAuthClients(CLIENTS, "disabled").map((c) => c.clientId),
    ).toEqual(["client-disabled-1"]);
  });
});
