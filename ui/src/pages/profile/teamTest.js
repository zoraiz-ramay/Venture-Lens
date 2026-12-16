import { fireEvent, screen, within } from "@testing-library/react";

/** A name in a Team & ecosystem column, once it has loaded, with its card flipped open (the names
    are on the back of each column's card, TeamSection.jsx Column). A name is text, not a control. */
export async function listed(name, scope = screen) {
  const found = await scope.findByText(name, { selector: ".team-name" });
  const col = found.closest(".team-col");
  if (col && !col.classList.contains("flipped")) {
    fireEvent.click(within(col).getByRole("button", { name: /^Show /, hidden: true }));
  }
  return found;
}
