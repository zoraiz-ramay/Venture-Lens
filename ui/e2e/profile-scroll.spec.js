import { test, expect, stubEvaluation } from "./fixtures.js";

test("profile navigation follows scrolling in both directions", async ({page}) => {
  await stubEvaluation(page);
  await page.goto("/startup/1");
  // Give the compact fixture the height of a fully researched profile, so every heading can
  // reach the reading line even on the largest viewport (a page that fits on one screen reads as
  // scrolled to the bottom, and the rail marks the last section).
  await page.locator(".profile-section").first().waitFor();
  await page.locator(".profile-section").evaluateAll(nodes=>nodes.forEach(el=>el.style.minHeight="650px"));
  // The rail recomputes on scroll (inside iX's own scroll area), and the page is already at the top:
  // scroll away and back, so the arrival check reads the taller page.
  await page.locator("#profile-team-ecosystem").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  await page.waitForTimeout(100);
  await page.locator("#profile-siemens-fit").evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
  // The top row (Siemens Fit, the fact sheet, how it works) shares one top where it fits on one line,
  // so on arrival the rail marks one of the three, whichever the scroll-spy reads as reached.
  await expect(page.locator('.section-rail a[aria-current="location"]')).toHaveText(/^(Siemens Fit|Key metrics|How this startup works)$/);
  // Scroll content without clicking a navigation item or pinning its state.
  for (const [id,label] of [["profile-team-ecosystem","Team & ecosystem"],["profile-zorro-canvas","Zorro canvas"],["profile-how-it-works","How this startup works"]]) {
    await page.locator(`#${id}`).evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
    await expect(page.getByRole("link",{name:label,exact:true})).toHaveAttribute("aria-current","location");
    await expect(page.locator('.section-rail a[aria-current="location"]')).toHaveCount(1);
  }
});
