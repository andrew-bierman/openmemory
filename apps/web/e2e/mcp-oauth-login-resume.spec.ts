import { expect, test } from "@playwright/test";

const API_URL = "http://127.0.0.1:54150";
const REDIRECT_URI = "http://127.0.0.1:33418/callback";

// An MCP client opens its authorize URL in a browser that has no session yet.
test("an OAuth request opened while signed out survives email sign-in", async ({
  page,
  request,
}) => {
  const email = `e2e-oauth-resume-${crypto.randomUUID()}@example.com`;
  const registration = await page.request.post(
    `${API_URL}/api/auth/oauth2/register`,
    {
      data: {
        client_name: "Signed-out MCP client",
        redirect_uris: [REDIRECT_URI],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        scope: "openid memory:read",
      },
    },
  );
  const { client_id: clientId } = await registration.json();
  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  await page.route(`${REDIRECT_URI}**`, (route) =>
    route.fulfill({ body: "client callback" }),
  );

  await page.goto(
    `${API_URL}/api/auth/oauth2/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      scope: "openid memory:read",
      state: "resume-me",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
  );
  await expect(page).toHaveURL(/\/login\?/);
  await page.locator("#email").fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await expect(page.locator("#verifyForm")).toBeVisible();
  const { otp } = await (
    await page.request.get(
      `${API_URL}/api/__test/otp?email=${encodeURIComponent(email)}`,
    )
  ).json();
  await page.locator("#otp").fill(otp);
  await page.getByRole("button", { name: "Verify and sign in" }).click();

  await expect(page).toHaveURL(/\/consent\?/);
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(`${REDIRECT_URI}**`);
  const callback = new URL(page.url());
  expect(callback.searchParams.get("state")).toBe("resume-me");

  // Like a real client, exchange the code without the browser's cookies.
  const token = await request.post(`${API_URL}/api/auth/oauth2/token`, {
    form: {
      grant_type: "authorization_code",
      client_id: clientId,
      code: callback.searchParams.get("code") ?? "",
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    },
  });
  expect(token.ok(), await token.text()).toBe(true);
  expect((await token.json()).access_token).toBeTruthy();
});
