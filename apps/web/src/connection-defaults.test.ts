import { describe, expect, test } from "vitest";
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
    expect(
      getProductionDefaultApiUrl({
        hostname: "127.0.0.1",
        origin: "http://127.0.0.1:54152",
        protocol: "http:",
      }),
    ).toBeNull();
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
    expect(
      resolveBrowserApiUrl("https://api.example.com", hostedLocation),
    ).toBe("https://api.example.com");
  });
});
