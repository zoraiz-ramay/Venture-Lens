import { test, expect } from "@playwright/test";
import { ANSWER, PLAN, QUESTION, SIEMENS } from "../src/pages/solve/answerFixtures.js";

// Self-contained, like problem-solving.spec.js: every /api route is answered here, so no company
// search, credential or paid API is touched. The job reports the plan, then Siemens' records, then
// the finished answer on later polls — the journey covers the report while it fills in as well as
// once it is done.
test("a counting question becomes a report: the number, charts that filter, and the startups behind it", async ({ page }, testInfo) => {
  let polls = 0;
  let question = "";
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body = {};
    if (path === "/api/auth/me") body = { authenticated: true, mode: "entra", user: {
      oid: "answer-browser-test", name: "Test Reviewer", initials: "TR", email: "test@example.com", roles: [] } };
    else if (path === "/api/integrations/tracxn") body = { connected: true, configured: true };
    else if (path === "/api/my/searches") body = { runs: [] };
    else if (path === "/api/my/views") body = { views: [] };
    else if (path === "/api/my/watchlist") body = { companies: [] };
    else if (path === "/api/jobs") {
      question = route.request().postDataJSON().problem;
      body = { jobs: [{ id: "answer-test", kind: "solve", query: question, status: "running" }] };
    } else if (path === "/api/jobs/answer-test") {
      polls += 1;
      const base = { id: "answer-test", kind: "solve", query: question };
      body = polls < 2 ? { ...base, status: "running", partial: { plan: PLAN } }
        : polls < 4 ? { ...base, status: "running", partial: { plan: PLAN, siemens: SIEMENS } }
          : { ...base, status: "complete", result: ANSWER };
    }
    await route.fulfill({ json: body });
  });

  await page.goto("/workspace");
  await page.getByRole("textbox", { name: "Describe your problem" }).fill(QUESTION);
  await page.getByRole("button", { name: "Find startups", exact: true }).click();

  // While it runs: the question as understood, and the report's frame with placeholders.
  await expect(page.getByText("How I understood it")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("answer-running.png"), fullPage: true });

  // The number leads; the market's figure says what it does not cover.
  const stat = page.getByRole("region", { name: "Quantum startups with a Siemens relationship" });
  await expect(stat.getByText("3", { exact: true })).toBeVisible();
  await expect(stat.getByText("Tracxn's figure, not filtered by Siemens relationship")).toBeVisible();
  await expect(page.getByText(/How this was answered · 4 steps/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("answer-report.png"), fullPage: true });

  // A bar filters the table, and Clear brings every startup back.
  const table = page.getByRole("table", { name: "Startups in Siemens' records" });
  await expect(table.getByRole("rowheader")).toHaveCount(3);
  await page.getByRole("button", { name: "France, 1 startup" }).click();
  await expect(table.getByRole("rowheader")).toHaveCount(1);
  await expect(table.getByRole("link", { name: "Qubitline" })).toBeVisible();
  await expect(page.getByText("Where they are: France")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("answer-filtered.png"), fullPage: true });
  await page.getByRole("button", { name: "Clear filter" }).click();
  await expect(table.getByRole("rowheader")).toHaveCount(3);

  // The table sorts — by its column header, or below 900px (rows become cards) by the select —
  // and links each startup to its evaluation or to a new one.
  if (testInfo.project.name === "mobile") await page.getByRole("combobox", { name: "Sort Startups in Siemens' records by" }).selectOption("founded");
  else await table.getByRole("button", { name: "Founded" }).click();
  await expect(table.getByRole("rowheader").first()).toHaveText(/Q\.ANT/);
  await expect(table.getByRole("rowheader").last()).toHaveText(/Qubitline/);
  await expect(table.getByRole("link", { name: "Q.ANT", exact: true })).toHaveAttribute("href", "/startup/12");

  // Nothing scrolls sideways, at any width the project runs at.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
