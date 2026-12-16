import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/* A reviewer's own changes to Team & ecosystem, made through Zorro: applied over the research in their
   view alone, always marked as theirs, a removal kept visible (struck through) so it can be undone. */
vi.mock("../../api.js", () => ({ api: { runLookup: vi.fn(), ask: vi.fn(), myFields: vi.fn(async () => ({ fields: [] })),
  myCanvas: vi.fn(async () => ({ items: [] })), myTeam: vi.fn(), clearMyTeam: vi.fn() } }));

import { api } from "../../api.js";
import { ZorroProvider } from "../../components/zorro/Zorro.jsx";
import TeamSection from "./TeamSection.jsx";
import { listed } from "./teamTest.js";

const RUN = { run_id: 7701, company: "Humanoid", trend: { niche: "humanoid robotics" },
  deep_profile: { founders: [], programs: [{ name: "STARTUP AUTOBAHN" }], commercial: { investors: [{ name: "Bosch" }, { name: "SAP" }] } } };
const EDITS = [
  { list: "programmes", name: "Y Combinator W26", op: "add", note: "Accelerator; joined its winter 2026 batch.", source_url: "https://yc.test" },
  { list: "investors", name: "SAP", op: "remove", note: "Partner, not an investor.", source_url: "" },
  { list: "programmes", name: "STARTUP AUTOBAHN", op: "note", note: "Showed HMND 01 at the 2025 expo.", source_url: "" },
];

beforeEach(() => {
  vi.clearAllMocks();
  api.runLookup.mockImplementation(async (id, kind) => (kind === "team" ? { founders: [], programs: RUN.deep_profile.programs,
    investors: RUN.deep_profile.commercial.investors } : { investors: [], relations: [], customers: [], rounds: [] }));
  api.myTeam.mockResolvedValue({ team: EDITS });
  api.clearMyTeam.mockResolvedValue({ team: EDITS.filter((e) => e.name !== "SAP") });
});

const page = () => render(<ZorroProvider runId={7701} company="Humanoid"><TeamSection res={RUN} /></ZorroProvider>);

describe("the reviewer's own Team & ecosystem", () => {
  it("adds, removes and annotates names in their view, each marked as theirs", async () => {
    page();
    const programmes = screen.getByRole("region", { name: "Programmes and awards" });
    expect(await listed(/Y Combinator W26/, within(programmes))).toHaveTextContent("Added by you");
    // A note has no detail to open: it is the name's tooltip.
    const autobahn = await listed(/STARTUP AUTOBAHN/, within(programmes));
    expect(autobahn).toHaveTextContent("Your note");
    expect(autobahn).toHaveAttribute("title", "Your note: Showed HMND 01 at the 2025 expo.");
    const sap = await listed(/SAP/, within(screen.getByRole("region", { name: "Investors" })));
    expect(sap).toHaveTextContent("Removed by you");
    expect(sap).toHaveClass("removed");
  });

  it("undoes a change from beside the name", async () => {
    page();
    const investors = screen.getByRole("region", { name: "Investors" });
    await listed(/SAP/, within(investors));
    fireEvent.click(within(investors).getByRole("button", { name: "Undo your change to SAP" }));
    expect(api.clearMyTeam).toHaveBeenCalledWith(7701, "investors", "SAP");
    await waitFor(() => expect(within(investors).getByText(/SAP/, { selector: ".team-name" })).not.toHaveTextContent("Removed by you"));
  });
});
