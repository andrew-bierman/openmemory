import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const source = readFileSync(
  new URL("../../api/src/index.ts", import.meta.url),
  "utf8",
);
const rawHtml =
  source
    .split("const LOGIN_HTML = `")[1]
    ?.split("`;\n\nconst CONSENT_HTML")[0] ?? "";
const html = String(runInNewContext(`\`${rawHtml}\``, { PAGE_STYLE: "" }));

async function loginPage(
  capabilities: unknown,
  redirect = "/consent?client_id=test",
  failedPath?: string,
  failedPayload: unknown = { success: true },
  {
    search,
    payloads,
  }: { search?: string; payloads?: Record<string, object> } = {},
) {
  type Element = {
    value: string;
    disabled: boolean;
    hidden: boolean;
    textContent: string;
    children: Element[];
    classList: {
      add: ReturnType<typeof vi.fn>;
      remove: ReturnType<typeof vi.fn>;
    };
    appendChild(child: Element): void;
    onsubmit(event: { preventDefault(): void }): Promise<void>;
  };
  const elements = new Map<string, Element>();
  const element = (id: string) => {
    if (!elements.has(id))
      elements.set(id, {
        value: "",
        disabled: true,
        hidden: false,
        textContent: "",
        children: [],
        classList: { add: vi.fn(), remove: vi.fn() },
        appendChild(child: Element) {
          this.children.push(child);
        },
        onsubmit: async () => {},
      });
    const found = elements.get(id);
    if (!found) throw new Error("Missing element");
    return found;
  };
  const location = {
    origin: "https://memory.example",
    protocol: "https:",
    search: search ?? `?redirect=${encodeURIComponent(redirect)}`,
    href: "",
  };
  type RequestOptions = {
    body: string;
    method?: string;
    credentials?: string;
    headers?: Record<string, string>;
  };
  const fetch = vi.fn(async (path: string, _options?: RequestOptions) => ({
    ok: path !== failedPath,
    json: async () =>
      path === failedPath
        ? failedPayload
        : path.endsWith("capabilities")
          ? capabilities
          : (payloads?.[path] ?? { success: true }),
  }));
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "", {
    document: { querySelector: element, createElement: () => ({}) },
    location,
    fetch,
    URL,
    URLSearchParams,
  });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
  return { element, location, fetch };
}

describe("passwordless login page", () => {
  test("removes password and signup controls", () => {
    // Guards the negative checks: a failed extraction would leave `html` empty.
    expect(html).toContain('id="authForm"');
    expect(html).not.toContain('type="password"');
    expect(html).not.toContain("/api/auth/sign-up/email");
  });
  test("only renders configured providers and fails closed without email delivery", async () => {
    const page = await loginPage({
      emailOTP: false,
      socialProviders: ["github"],
    });
    await vi.waitFor(() =>
      expect(page.element("#providers").children).toHaveLength(1),
    );
    expect(page.element("#providers").children[0].textContent).toBe(
      "Continue with GitHub",
    );
    expect(page.element("#sendCode").disabled).toBe(true);
    expect(page.element("#authForm").hidden).toBe(true);
  });
  test("sends sign-in OTP, verifies it, and preserves consent redirect", async () => {
    const page = await loginPage({ emailOTP: true, socialProviders: [] });
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    expect(JSON.parse(page.fetch.mock.calls[1][1]?.body ?? "null")).toEqual({
      email: "invited@example.com",
      type: "sign-in",
    });
    page.element("#otp").value = "123456";
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    // The fake answers any path, so pin what the page actually requests.
    expect(page.fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/auth/capabilities",
      "/api/auth/email-otp/send-verification-otp",
      "/api/auth/sign-in/email-otp",
    ]);
    for (const [, options] of page.fetch.mock.calls.slice(1)) {
      expect(options).toMatchObject({
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
      });
    }
    expect(JSON.parse(page.fetch.mock.calls[2][1]?.body ?? "null")).toEqual({
      email: "invited@example.com",
      otp: "123456",
    });
    expect(page.location.href).toBe(
      "https://memory.example/consent?client_id=test",
    );
  });
  test("does not forward an external login redirect", async () => {
    const page = await loginPage(
      { emailOTP: true, socialProviders: [] },
      "https://evil.example",
    );
    page.element("#email").value = "invited@example.com";
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    expect(page.location.href).toBe("https://memory.example/");
  });
  test("keeps all sign-in unavailable when capability discovery fails", async () => {
    const page = await loginPage(
      { emailOTP: true, socialProviders: ["google"] },
      "/",
      "/api/auth/capabilities",
    );
    await vi.waitFor(() =>
      expect(page.element("#status").textContent).toContain("unavailable"),
    );
    expect(page.element("#sendCode").disabled).toBe(true);
    expect(page.element("#providers").children).toHaveLength(0);
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    expect(page.fetch).toHaveBeenCalledTimes(1);
  });
  test("failed verification clears code and never redirects", async () => {
    const page = await loginPage(
      { emailOTP: true, socialProviders: [] },
      "/",
      "/api/auth/sign-in/email-otp",
    );
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    page.element("#otp").value = "654321";
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    expect(page.element("#otp").value).toBe("");
    expect(page.element("#error").textContent).toContain(
      "Sign-in could not be completed",
    );
    expect(page.location.href).toBe("");
  });
  test("surfaces server error and keeps verify form hidden when OTP send fails", async () => {
    const page = await loginPage(
      { emailOTP: true, socialProviders: [] },
      "/",
      "/api/auth/email-otp/send-verification-otp",
      {
        message:
          "Unable to send sign-in email right now. Please try again later.",
      },
    );
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    expect(page.element("#verifyForm").hidden).toBe(true);
    expect(page.element("#error").textContent).toBe(
      "Unable to send sign-in email right now. Please try again later.",
    );
    expect(page.element("#sendCode").disabled).toBe(false);
  });
  test("strips whitespace from pasted OTP codes before submitting", async () => {
    const page = await loginPage({ emailOTP: true, socialProviders: [] });
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    page.element("#otp").value = " 123 456 ";
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    expect(JSON.parse(page.fetch.mock.calls[2][1]?.body ?? "null")).toEqual({
      email: "invited@example.com",
      otp: "123456",
    });
  });

  // What /api/auth/oauth2/authorize appends when a client arrives signed out.
  const oauthQuery = (exp = Math.floor(Date.now() / 1000) + 600) =>
    `?response_type=code&client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%2Fcb&state=s&exp=${exp}&sig=signed`;
  const resume = "https://memory.example/consent?client_id=abc";

  test("resumes a pending OAuth authorization after email sign-in", async () => {
    const query = oauthQuery();
    const page = await loginPage(
      { emailOTP: true, socialProviders: [] },
      "/",
      undefined,
      undefined,
      {
        search: query,
        payloads: {
          "/api/auth/sign-in/email-otp": { redirect: true, url: resume },
        },
      },
    );
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    page.element("#otp").value = "123456";
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    expect(JSON.parse(page.fetch.mock.calls[2][1]?.body ?? "null")).toEqual({
      email: "invited@example.com",
      otp: "123456",
      oauth_query: query.slice(1),
    });
    expect(page.location.href).toBe(resume);
  });
  test("carries a pending OAuth authorization into GitHub sign-in", async () => {
    const query = oauthQuery();
    const page = await loginPage(
      { emailOTP: false, socialProviders: ["github"] },
      "/",
      undefined,
      undefined,
      {
        search: query,
        payloads: {
          "/api/auth/sign-in/social": { url: "https://github.example/start" },
        },
      },
    );
    await vi.waitFor(() =>
      expect(page.element("#providers").children).toHaveLength(1),
    );
    await (
      page.element("#providers").children[0] as unknown as {
        onclick(): Promise<void>;
      }
    ).onclick();
    expect(
      JSON.parse(page.fetch.mock.calls[1][1]?.body ?? "null"),
    ).toMatchObject({ provider: "github", oauth_query: query.slice(1) });
    expect(page.location.href).toBe("https://github.example/start");
  });
  test("says an expired OAuth request must be restarted, and still signs in", async () => {
    const page = await loginPage(
      { emailOTP: true, socialProviders: [] },
      "/",
      undefined,
      undefined,
      { search: oauthQuery(1) },
    );
    expect(page.element("#error").textContent).toContain("expired");
    await vi.waitFor(() =>
      expect(page.element("#sendCode").disabled).toBe(false),
    );
    page.element("#email").value = "invited@example.com";
    await page.element("#authForm").onsubmit({ preventDefault() {} });
    page.element("#otp").value = "123456";
    await page.element("#verifyForm").onsubmit({ preventDefault() {} });
    expect(JSON.parse(page.fetch.mock.calls[2][1]?.body ?? "null")).toEqual({
      email: "invited@example.com",
      otp: "123456",
    });
    expect(page.location.href).toBe("https://memory.example/");
  });
});
