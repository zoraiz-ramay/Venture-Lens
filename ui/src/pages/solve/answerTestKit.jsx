import React from "react";
import { fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import SolvePage from "./SolvePage.jsx";
import { ResearchProvider } from "../../research.jsx";
import { api } from "../../api.js";
import { findShadowRole } from "../../test/shadow.js";

/* Mounting the Solve page around a mocked job, for the answer's tests. Each test file mocks
   ../../api.js itself (vi.mock is per file); this only drives the page. */

export const ixButton = (name) => [...document.querySelectorAll("ix-button, ix-toggle-button")]
  .find((b) => b.textContent === name);

export function respondWith(record, query = "How many startups work in quantum?") {
  api.startJobs.mockImplementation(async (body) => ({ jobs: [{ id: "job1", kind: "solve", query: body.problem, ...record }] }));
  api.job.mockImplementation(async () => ({ id: "job1", kind: "solve", query, ...record }));
}

export const mount = () => render(
  <MemoryRouter initialEntries={["/workspace"]}>
    <ResearchProvider userId="test">
      <Routes><Route path="/workspace" element={<SolvePage />} /></Routes>
    </ResearchProvider>
  </MemoryRouter>);

export async function ask(container, text = "How many startups work in quantum?") {
  await userEvent.type(await findShadowRole(container, "textbox", { name: "Describe your problem" }), text);
  fireEvent.click(ixButton("Find startups"));
}
