import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const headers = { origin: API_URL };

test("consent page names the client and redirect host instead of the client id", async ({
  page,
}) => {
  const signup = await page.request.post(`${API_URL}/api/__test/session`, {
    headers,
    data: {
      name: "Consent E2E",
      email: `consent-${crypto.randomUUID()}@example.com`,
    },
  });
  expect(signup.ok(), await signup.text()).toBe(true);

  // Anyone can register a client, so the name must render as inert text.
  const clientName = '<img src=x id="injected"> Trusted App';
  const redirectUri = "https://callback.example.net/oauth/callback";
  const registered = await page.request.post(
    `${API_URL}/api/auth/oauth2/register`,
    {
      headers,
      data: {
        client_name: clientName,
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        scope: "openid memory:read",
      },
    },
  );
  expect(registered.ok(), await registered.text()).toBe(true);
  const { client_id: clientId } = (await registered.json()) as {
    client_id: string;
  };

  await page.goto(
    `${API_URL}/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "openid memory:read",
      state: "consent-identity",
      prompt: "consent",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
    })}`,
  );
  await expect(page).toHaveURL(/\/consent\?/);

  const details = page.locator(".auth-card");
  await expect(details).toContainText(clientName);
  await expect(details).toContainText("callback.example.net");
  await expect(details).toContainText("openid memory:read");
  await expect(details).not.toContainText(clientId);
  await expect(page.locator("#injected")).toHaveCount(0);
});

test("consent page shows the hostname of a URL client id, as text", async ({
  page,
}) => {
  const consent = (clientId: string) =>
    `${API_URL}/consent?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: "http://127.0.0.1:33419/callback",
      scope: "openid memory:read",
    })}`;

  // The parsed hostname is shown, never the raw string, and never as markup.
  await page.goto(consent("https://Client.Example.COM/<b id=x>/metadata.json"));
  await expect(page.locator("#clientSiteRow")).toBeVisible();
  await expect(page.locator("#clientSite")).toHaveText("client.example.com");
  await expect(page.locator("#x")).toHaveCount(0);

  // An ordinary client id names no website.
  await page.goto(consent("abc123"));
  await expect(page.locator("#clientSiteRow")).toBeHidden();
});
