import { createMemory, openWorkspace, saveLens } from "./lens-support";
import { expect, test } from "@playwright/test";
import { trackPageErrors } from "./page-errors";

const API_URL = "http://127.0.0.1:54150";

test("brand logo, Memory Lab presets, 2D/3D Brain visualizer, and time-travel scrubber work end-to-end", async ({
  page,
}) => {
  const tenant = `brain-lab-e2e-${crypto.randomUUID()}`;
  const pageErrors = trackPageErrors(page);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      !message.text().includes("401") &&
      !message.text().includes("Unauthorized") &&
      !message.text().includes("Failed to load resource") &&
      !message.text().includes("has been blocked by CORS policy")
    ) {
      consoleErrors.push(message.text());
    }
  });

  await seedBrainMemories(tenant);

  await page.goto("/");
  await page.evaluate(
    ({ apiUrl, tenantId }) => {
      window.localStorage.setItem("openmemory:apiUrl", apiUrl);
      window.localStorage.setItem("openmemory:tenantId", tenantId);
      window.localStorage.removeItem("openmemory:memoryLabConfig");
    },
    { apiUrl: API_URL, tenantId: tenant },
  );
  await page.reload({ waitUntil: "networkidle" });

  // 1. Brand logo renders cleanly in the sidebar and seeded tenant loads.
  const brandLogo = page.locator(".brand-mark svg");
  await expect(brandLogo).toBeVisible();
  const logoBox = await brandLogo.boundingBox();
  expect(logoBox?.width ?? 0).toBeGreaterThanOrEqual(32);
  expect(logoBox?.height ?? 0).toBeGreaterThanOrEqual(32);
  await expect(page.locator("tbody tr")).toHaveCount(4);

  // 2. Open Memory Lab and test preset switching + persistence across reload.
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Lab", exact: true }).click();
  await expect(page).toHaveURL(/\/lab$/);
  await expect(
    page.locator("main").getByRole("heading", { name: "Memory Lab" }),
  ).toBeVisible();

  const hopSlider = page.locator("#labHopDepth");
  const limitSlider = page.locator("#labResultLimit");
  const repulsionSlider = page.locator("#labRepulsionStrength");

  // Default Balanced preset values.
  await expect(hopSlider).toHaveValue("2");
  await expect(limitSlider).toHaveValue("8");

  // Switch to Deep Research & Multi-Hop.
  await page.getByRole("button", { name: /Deep Research & Multi-Hop/ }).click();
  await expect(page).toHaveURL(/\/lab\/research$/);
  await expect(hopSlider).toHaveValue("3");
  await expect(limitSlider).toHaveValue("18");
  await expect(repulsionSlider).toHaveValue("210");

  // Switch to Coding & Decisions.
  await page.getByRole("button", { name: /Coding & Decisions/ }).click();
  await expect(page).toHaveURL(/\/lab\/coding$/);
  await expect(hopSlider).toHaveValue("1");
  await expect(limitSlider).toHaveValue("10");
  await expect(repulsionSlider).toHaveValue("180");

  // Verify persistence across full reload.
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.locator("#labHopDepth")).toHaveValue("1");
  await expect(page.locator("#labResultLimit")).toHaveValue("10");
  await expect(page.locator("#labDefaultType")).toHaveValue("decision");

  // Reset to Balanced so Knowledge Map opens in default 2D mode.
  await page.getByRole("button", { name: "Reset defaults" }).click();
  await expect(page.locator("#labHopDepth")).toHaveValue("2");
  await expect(page.locator("#labDefaultRenderer")).toHaveValue("2d");

  // 3. Knowledge Map: 2D Canvas -> Brain Region coloring -> Time-Travel Scrubber -> 3D Brain toggle.
  await nav.getByRole("link", { name: "Brain", exact: true }).click();
  await expect(page).toHaveURL(/\/brain(?:\?|$)/);
  await expect(page.locator(".force-graph-frame canvas")).toHaveCount(1);
  await expect(page.locator(".graph-node-card")).toHaveCount(4);

  // Switch color-by mode to Brain Region.
  await page
    .getByRole("group", { name: "Color brain nodes by" })
    .getByRole("button", { name: "Brain Region", exact: true })
    .click();
  const legend = page.getByLabel("Brain color legend");
  await expect(legend).toContainText("Episodic");
  await expect(legend).toContainText("Semantic");
  await expect(legend).toContainText("Procedural");

  // Scrub Time-Travel slider down to 2 memories and verify live filtering.
  const timelineSlider = page.getByLabel("Time-travel timeline");
  await expect(timelineSlider).toBeVisible();
  await timelineSlider.fill("2");
  await expect(page.locator(".graph-node-card")).toHaveCount(2);
  await expect(page.getByLabel("Time-travel scrubber")).toContainText(
    "2 of 4 memories",
  );

  // Return to Live timeline state.
  await page
    .getByLabel("Time-travel scrubber")
    .getByRole("button", { name: "Live", exact: true })
    .click();
  await expect(page.locator(".graph-node-card")).toHaveCount(4);

  // Toggle to 3D Brain and verify either WebGL canvas OR graceful fallback notice with zero uncaught errors.
  await page
    .getByRole("group", { name: "Brain renderer mode" })
    .getByRole("button", { name: "3D Brain", exact: true })
    .click();

  const hasWebGL = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!gl) {
      return false;
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  });
  // The local config launches Chromium with SwiftShader WebGL, so the real 3D
  // path must run here. Without this the test could pass on the fallback
  // alone, which is how a broken 3D renderer shipped unnoticed.
  expect(hasWebGL, "E2E Chromium must expose WebGL").toBe(true);

  // 3D opens in the anatomical Brain Atlas layout by default.
  const layoutGroup = page.getByRole("group", { name: "Brain layout mode" });
  const atlasButton = layoutGroup.getByRole("button", {
    name: "Brain Atlas",
    exact: true,
  });
  const forceButton = layoutGroup.getByRole("button", {
    name: "Force",
    exact: true,
  });
  await expect(atlasButton).toHaveAttribute("aria-pressed", "true");

  if (hasWebGL) {
    await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1);
    await expect(page.locator(".brain-webgl-fallback")).toHaveCount(0);

    // Lobe pills: the seeded fact/decision/episode/insight memories map to
    // parietal, frontal and temporal regions.
    const regions = page.getByRole("group", { name: "Brain atlas regions" });
    await expect(regions).toBeVisible();
    const temporal = regions.getByRole("button", { name: /Temporal/ });
    await expect(temporal).toContainText("2");
    await expect(
      regions.getByRole("button", { name: /Frontal/ }),
    ).toContainText("1");
    await expect(
      regions.getByRole("button", { name: /Cerebellum/ }),
    ).toBeDisabled();
    await temporal.click();
    await expect(temporal).toHaveAttribute("aria-pressed", "true");
    await temporal.click();
    await expect(temporal).toHaveAttribute("aria-pressed", "false");

    // Selecting a memory keeps the WebGL canvas mounted (no teardown).
    await page.locator(".graph-node-card").first().click();
    await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1);

    // Switch to the classic force layout: cortex pills disappear.
    await forceButton.click();
    await expect(forceButton).toHaveAttribute("aria-pressed", "true");
    await expect(regions).toHaveCount(0);
    await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1);

    // And back to the atlas.
    await atlasButton.click();
    await expect(regions).toBeVisible();
    await expect(page.locator(".brain-frame-3d canvas")).toHaveCount(1);
  } else {
    await expect(page.locator(".brain-webgl-fallback")).toHaveCount(1);
    await forceButton.click();
    await expect(forceButton).toHaveAttribute("aria-pressed", "true");
  }

  // Back to 2D: the canvas graph still renders after leaving 3D.
  await page
    .getByRole("group", { name: "Brain renderer mode" })
    .getByRole("button", { name: "2D Canvas", exact: true })
    .click();
  await expect(page.locator(".force-graph-frame canvas")).toHaveCount(1);
  await expect(
    page.getByRole("group", { name: "Brain layout mode" }),
  ).toHaveCount(0);

  // 4. Dreaming / Graph-Weaver: run an analysis and see it in the journal.
  const dreaming = page.getByRole("region", {
    exact: true,
    name: "Dreaming / Graph-Weaver",
  });
  await expect(dreaming).toBeVisible();
  const journal = dreaming.getByRole("region", {
    exact: true,
    name: "Dream Journal",
  });
  await expect(journal).toBeVisible();
  await dreaming
    .getByRole("button", { name: "Find overlaps", exact: true })
    .click();
  await expect(
    dreaming
      .getByRole("button", { name: /^Apply selected/ })
      .or(dreaming.getByText(/Graph is already tidy/)),
  ).toBeVisible();
  await expect(dreaming.getByRole("alert")).toHaveCount(0);
  await expect(journal.getByRole("listitem").first()).toContainText("proposed");

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

async function seedBrainMemories(tenant: string) {
  const specs = [
    {
      type: "fact",
      tags: ["cloudflare", "storage"],
      content: "OpenMemory stores tenant graphs inside Durable Objects SQLite.",
    },
    {
      type: "decision",
      tags: ["architecture", "cloudflare"],
      content:
        "Use hybrid Vectorize + keyword + graph traversal for memory recall.",
    },
    {
      type: "episode",
      tags: ["session", "lab"],
      content:
        "Ran a Memory Lab benchmark comparing 1-hop coding vs 3-hop research presets.",
    },
    {
      type: "insight",
      tags: ["graph", "lab"],
      content:
        "Grouping memories into episodic, semantic, and procedural regions clarifies clusters.",
    },
  ];

  const created: Array<{ id: string }> = [];
  for (const spec of specs) {
    const response = await fetch(`${API_URL}/v1/memories`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-openmemory-user-id": tenant,
      },
      body: JSON.stringify(spec),
    });
    if (!response.ok) {
      throw new Error(`Seed memory failed: ${await response.text()}`);
    }
    created.push((await response.json()) as { id: string });
  }

  await fetch(`${API_URL}/v1/graph/edges`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    body: JSON.stringify({
      sourceId: created[1].id,
      targetId: created[0].id,
      relationship: "supports",
      weight: 0.9,
      metadata: { seededBy: "brain-and-lab-e2e" },
    }),
  });

  await fetch(`${API_URL}/v1/graph/edges`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openmemory-user-id": tenant,
    },
    body: JSON.stringify({
      sourceId: created[3].id,
      targetId: created[2].id,
      relationship: "derives",
      weight: 0.85,
      metadata: { seededBy: "brain-and-lab-e2e" },
    }),
  });
}

test("the Lab separates what is used from what is only saved, and the trace shows the request", async ({
  page,
}) => {
  const tenant = `lab-honest-e2e-${crypto.randomUUID()}`;
  await createMemory(tenant, "Falcon deploys with Wrangler.", ["code"]);
  await createMemory(tenant, "Falcon needs one approval.", ["code"]);
  await saveLens(tenant, "coding", { includeTags: ["code"], name: "Coding" });
  const asked: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.url() === `${API_URL}/v1/context`
    ) {
      asked.push(request.postDataJSON());
    }
  });
  await openWorkspace(page, tenant, "/lab?lens=coding");
  const lab = page.getByRole("region", { name: "Memory Lab" });
  await expect(lab).not.toContainText("Live");
  await expect(lab.getByText("Used by dashboard recall")).toBeVisible();
  await expect(lab.getByText("Used by Remember and Brain")).toBeVisible();
  const unused = page.getByTestId("lab-unused");
  const weight = page.locator("#labSemanticWeight");
  const hops = page.locator("#labHopDepth");
  const halfLife = page.locator("#labDecayHalfLife");
  for (const setting of [weight, hops, halfLife]) {
    await expect(setting).toBeVisible();
  }
  await expect(page.locator("#labDefaultTags")).toBeHidden();

  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const trace = page.getByTestId("recall-trace");
  type Answer = {
    memories: Array<{ content: string; reason: string; score: number }>;
    rerank?: { applied: boolean };
  };
  let answer: Answer | undefined;
  page.on("response", async (response) => {
    if (response.url() === `${API_URL}/v1/context` && response.ok()) {
      answer = await response.json().catch(() => undefined);
    }
  });
  const recall = async () => {
    await nav.getByRole("link", { name: "Memories", exact: true }).click();
    const before = asked.length;
    await page.getByLabel("Recall query").fill("falcon");
    await page.getByRole("button", { name: "Recall", exact: true }).click();
    const context = page.locator("pre.context").first();
    await expect(context).toContainText("Falcon");
    await page.getByRole("button", { name: /Retrieval trace/ }).click();
    return asked.slice(before);
  };
  // A cached answer must not go stale on a slow machine and be asked again.
  await page.clock.setFixedTime(new Date());
  const [first] = await recall();
  const tuning = {
    semanticWeight: 0.45,
    keywordWeight: 0.25,
    graphWeight: 0.3,
    hopDepth: 2,
    decayModel: "fademem",
    decayHalfLifeDays: 45,
  };
  expect(first).toMatchObject({ lens: "coding", limit: 8 });
  expect(first?.includeHistorical).toBe(true);
  expect(first?.tuning).toEqual(tuning);
  await expect(trace).toContainText("LensCoding");
  await expect(trace).toContainText("Result limit8");
  await expect(trace).toContainText("Historyincluded");
  await expect(trace.getByRole("listitem")).toHaveCount(2);
  // Each memory shows the reason and score this answer gave it.
  const labels: Record<string, string> = {
    graph: "Linked",
    keyword: "Keywords",
    semantic: "Meaning",
  };
  await expect.poll(() => answer?.memories.length).toBe(2);
  for (const memory of answer?.memories ?? []) {
    const row = trace.getByRole("listitem").filter({ hasText: memory.content });
    await expect(row).toContainText(`Found by${labels[memory.reason]}`);
    await expect(row).toContainText(`Score${memory.score.toFixed(2)}`);
  }
  if (answer?.rerank) {
    await expect(trace).toContainText(
      `AI rerank${answer.rerank.applied ? "applied" : "not applied"}`,
    );
  } else {
    await expect(trace).not.toContainText("AI rerank");
  }
  for (const signal of [
    "Semantic weight0.45",
    "Keyword weight0.25",
    "Graph weight0.30",
    "Graph hops2",
    "DecayFadeMem, 45d",
  ]) {
    await expect(trace).toContainText(signal);
  }

  // The AI rerank switch is only saved, so changing it asks nothing again.
  const openLab = () =>
    nav.getByRole("link", { name: "Lab", exact: true }).click();
  await openLab();
  await unused.getByRole("button", { name: "Saved, not used yet" }).click();
  await expect(unused).toContainText("Changing one has no effect.");
  await unused
    .getByRole("switch", { name: "Prefer AI semantic reranking" })
    .click();
  expect(await recall()).toEqual([]);

  // Moving a weight asks nothing in the Lab, and the next recall asks once.
  await openLab();
  const beforeDrag = asked.length;
  for (const value of ["0.6", "0.75", "0.9"]) {
    await weight.fill(value);
    await expect(weight).toHaveValue(value);
  }
  expect(asked).toHaveLength(beforeDrag);
  const reweighted = { ...first, tuning: { ...tuning, semanticWeight: 0.9 } };
  expect(await recall()).toEqual([reweighted]);
  await expect(trace).toContainText("Semantic weight0.90");
  await openLab();
  expect(await recall()).toEqual([]);

  // The saved weight is still sent after a reload, with nothing cached.
  await openLab();
  await page.reload({ waitUntil: "networkidle" });
  await expect(weight).toHaveValue("0.9");
  expect(await recall()).toEqual([reweighted]);

  // Hop depth and decay are sent too. Without decay there is no half-life.
  await openLab();
  await hops.fill("3");
  await page.locator("#labDecayModel").selectOption("none");
  await expect(halfLife).toBeDisabled();
  const undecayed = {
    ...reweighted,
    tuning: {
      semanticWeight: 0.9,
      keywordWeight: 0.25,
      graphWeight: 0.3,
      hopDepth: 3,
      decayModel: "none",
    },
  };
  expect(await recall()).toEqual([undecayed]);
  await expect(trace).toContainText("Graph hops3");
  await expect(trace).toContainText("Decaynone");

  await nav.getByRole("link", { name: "Lab", exact: true }).click();
  await page.locator("#labResultLimit").fill("5");
  const [second] = await recall();
  expect(second).toEqual({ ...undecayed, limit: 5 });
  await expect(trace).toContainText("Result limit5");

  await nav.getByRole("link", { name: "Lab", exact: true }).click();
  await page
    .getByRole("switch", { name: "Show superseded and historical nodes" })
    .click();
  const [third] = await recall();
  expect(third).toEqual({ ...second, includeHistorical: false });
  await expect(trace).toContainText("Historyleft out");
});

test("the Lab warns when neither weight that reads the question is left", async ({
  page,
}) => {
  await openWorkspace(page, `lab-weights-e2e-${crypto.randomUUID()}`, "/lab");
  const warning = page.getByText("every match scores 0");
  await page.locator("#labSemanticWeight").fill("0");
  await expect(page.locator("#labSemanticWeight")).toHaveValue("0");
  await expect(warning).toHaveCount(0);
  await page.locator("#labKeywordWeight").fill("0");
  await expect(warning).toBeVisible();
  await page.locator("#labKeywordWeight").fill("0.05");
  await expect(warning).toHaveCount(0);
});

test("typed tags and JSON edits in the Lab are kept, applied and dropped as shown", async ({
  page,
}) => {
  await openWorkspace(page, `lab-edits-e2e-${crypto.randomUUID()}`, "/lab");
  await page.getByRole("button", { name: "Saved, not used yet" }).click();
  const tags = page.locator("#labDefaultTags");
  await tags.fill("");
  await tags.pressSequentially("alpha, beta");
  await expect(tags).toHaveValue("alpha, beta");

  await page
    .getByRole("button", { name: "Import / export JSON config" })
    .click();
  const json = page.locator("#memoryLabJson");
  const limit = page.locator("#labResultLimit");
  const before = await json.inputValue();
  expect(JSON.parse(before).capture.defaultTags).toEqual(["alpha", "beta"]);

  // An applied edit reaches the setting.
  const edited = JSON.parse(before);
  edited.retrieval.resultLimit = 12;
  await json.fill(JSON.stringify(edited));
  await page.getByRole("button", { name: "Apply JSON config" }).click();
  await expect(limit).toHaveValue("12");

  // An edit left behind by a changed setting stays gone when it changes back.
  await json.fill("{ half an edit");
  await limit.fill("13");
  await expect(json).not.toHaveValue(/half an edit/);
  await limit.fill("12");
  await expect(limit).toHaveValue("12");
  await expect(json).not.toHaveValue(/half an edit/);
});
