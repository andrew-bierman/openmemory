import { describe, expect, test } from "vitest";
import { buildLoginHref } from "./admin-components";
import {
  DEFAULT_API_URL,
  getProductionDefaultApiUrl,
  isLocalApiUrl,
  resolveBrowserApiUrl,
} from "./connection-defaults";

describe("connection defaults", () => {
  test("keeps the local API URL for development origins", () => {
    expect(DEFAULT_API_URL).toBe("http://127.0.0.1:54150");
    expect(isLocalApiUrl(DEFAULT_API_URL)).toBe(true);
    expect(isLocalApiUrl("http://[::1]:54150")).toBe(true);
    expect(isLocalApiUrl("https://my-branch.openmemory.localhost")).toBe(true);
    expect(isLocalApiUrl("http://api.openmemory.localhost:1355")).toBe(true);
    expect(isLocalApiUrl("https://localhost.example.com")).toBe(false);
    expect(
      getProductionDefaultApiUrl({
        hostname: "127.0.0.1",
        origin: "http://127.0.0.1:54152",
        protocol: "http:",
      }),
    ).toBeNull();
    expect(
      getProductionDefaultApiUrl({
        hostname: "[::1]",
        origin: "https://[::1]:54152",
        protocol: "https:",
      }),
    ).toBeNull();
    expect(
      getProductionDefaultApiUrl({
        hostname: "my-branch.openmemory.localhost",
        origin: "https://my-branch.openmemory.localhost",
        protocol: "https:",
      }),
    ).toBeNull();
    expect(
      resolveBrowserApiUrl(null, {
        hostname: "my-branch.openmemory.localhost",
        origin: "https://my-branch.openmemory.localhost",
        protocol: "https:",
      }),
    ).toBe(DEFAULT_API_URL);
    expect(
      resolveBrowserApiUrl(null, {
        hostname: "127.0.0.1",
        origin: "http://127.0.0.1:54152",
        protocol: "http:",
      }),
    ).toBe(DEFAULT_API_URL);
  });

  test("uses same-origin API calls and heals stored localhost URLs for hosted HTTPS dashboards", () => {
    const hostedLocation = {
      hostname: "openmemory.biermancollective.com",
      origin: "https://openmemory.biermancollective.com",
      protocol: "https:",
    };
    expect(getProductionDefaultApiUrl(hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(resolveBrowserApiUrl(null, hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(resolveBrowserApiUrl(DEFAULT_API_URL, hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(resolveBrowserApiUrl("http://localhost:54150", hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(resolveBrowserApiUrl("http://localhost:8787", hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(resolveBrowserApiUrl("http://[::1]:54150", hostedLocation)).toBe(
      "https://openmemory.biermancollective.com",
    );
    expect(
      resolveBrowserApiUrl(
        "https://api.my-branch.openmemory.localhost",
        hostedLocation,
      ),
    ).toBe("https://openmemory.biermancollective.com");
    expect(
      resolveBrowserApiUrl("https://api.example.com", hostedLocation),
    ).toBe("https://api.example.com");
  });

  test("buildLoginHref uses relative /login when apiUrl is empty during SSR", () => {
    expect(buildLoginHref("", "/")).toBe("/login");
    expect(buildLoginHref("", "/?view=mcp")).toBe(
      "/login?redirect=%2F%3Fview%3Dmcp",
    );
    expect(buildLoginHref("http://127.0.0.1:54150", "/")).toBe(
      "http://127.0.0.1:54150/login",
    );
  });
});
