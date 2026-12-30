import { getTableColumns } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  authAccount,
  authSession,
  authUser,
  authVerification,
  jwks,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
} from "../src/db/schema";
import fixture from "./fixtures/better-auth-1.7.31-schema.json";

// The fixture is the field list Better Auth 1.7.31 and its plugins expect,
// dumped from getAuthTables(). This runs offline, so the schema can be
// migrated ahead of the dependency bump (expand step of expand/contract).
const tables = {
  user: authUser,
  session: authSession,
  account: authAccount,
  verification: authVerification,
  jwks,
  oauthClient,
  oauthResource,
  oauthClientResource,
  oauthRefreshToken,
  oauthAccessToken,
  oauthConsent,
  oauthClientAssertion,
} as const;

// Drizzle dataTypes that can hold each Better Auth field type. JSON and string
// arrays are stored as text.
const dataTypesFor: Record<string, string[]> = {
  boolean: ["boolean"],
  date: ["date"],
  json: ["string", "json"],
  number: ["number"],
  string: ["string"],
  "string[]": ["string", "json", "custom"],
};

describe("auth schema satisfies Better Auth 1.7.31", () => {
  test("every table the fixture lists is mapped", () => {
    expect(Object.keys(fixture.tables).sort()).toEqual(
      Object.keys(tables).sort(),
    );
  });

  for (const [model, fields] of Object.entries(fixture.tables)) {
    test(`${model} has every expected column`, () => {
      const columns = getTableColumns(tables[model as keyof typeof tables]);
      const missing = Object.keys(fields).filter((name) => !(name in columns));
      expect(missing).toEqual([]);
    });

    test(`${model} column types match`, () => {
      const columns = getTableColumns(tables[model as keyof typeof tables]);
      const mismatched = Object.entries(fields)
        .filter(([name, field]) => {
          const expected = dataTypesFor[field.type] ?? [];
          const column = (columns as Record<string, { dataType: string }>)[
            name
          ];
          // Missing columns are reported by the test above.
          return column && !expected.includes(column.dataType);
        })
        .map(([name]) => name);
      expect(mismatched).toEqual([]);
    });
  }

  test("1.7 columns added to existing tables stay nullable or defaulted", () => {
    // 1.6.14 inserts omit these, so NOT NULL without a default would fail them.
    const added = {
      jwks: ["alg", "crv"],
      oauthClient: [
        "clientDiscoveryId",
        "enableEndSession",
        "subjectType",
        "clientCredentialsScopes",
        "uri",
        "icon",
        "contacts",
        "tos",
        "policy",
        "softwareId",
        "softwareVersion",
        "softwareStatement",
        "postLogoutRedirectUris",
        "backchannelLogoutUri",
        "backchannelLogoutSessionRequired",
        "applicationType",
        "jwks",
        "jwksUri",
        "dpopBoundAccessTokens",
      ],
      oauthAccessToken: [
        "authorizationCodeId",
        "resources",
        "requestedUserInfoClaims",
        "revoked",
        "confirmation",
      ],
      oauthRefreshToken: [
        "authorizationCodeId",
        "resources",
        "requestedUserInfoClaims",
        "rotatedAt",
        "rotationReplayResponse",
        "rotationReplayExpiresAt",
        "confirmation",
      ],
      oauthConsent: ["resources", "requestedUserInfoClaims"],
    } as const;
    for (const [model, names] of Object.entries(added)) {
      const columns = getTableColumns(tables[model as keyof typeof tables]);
      for (const name of names) {
        const column = (
          columns as Record<string, { notNull: boolean; hasDefault: boolean }>
        )[name];
        expect(
          column && (!column.notNull || column.hasDefault),
          `${model}.${name}`,
        ).toBe(true);
      }
    }
  });

  test("the legacy oauth_client.public column is kept until the contract step", () => {
    expect(getTableColumns(oauthClient).public.name).toBe("public");
  });
});
