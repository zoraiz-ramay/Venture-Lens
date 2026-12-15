import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HeaderLinks, { modelLabel } from "./HeaderLinks.jsx";

/* The header says what the company does once, in its summary: the business model shows as its label. */
describe("business model in the header", () => {
  it("keeps the label and drops the description that repeated the summary", () => {
    expect(modelLabel("B2B: develops humanoid robots for industrial and commercial use.")).toBe("B2B");
    expect(modelLabel("B2B SaaS — subscription per site")).toBe("B2B SaaS");
    expect(modelLabel("Hardware sales plus recurring software subscriptions for fleet management")).toBe("");
    render(<HeaderLinks res={{ profile: { "Business model": "B2B: develops humanoid robots for industrial use.", website: "https://h.test" } }} />);
    expect(screen.getByTitle("Business model").lastChild.textContent).toBe("B2B");
    expect(screen.queryByText(/develops humanoid robots/)).toBeNull();
  });
});
