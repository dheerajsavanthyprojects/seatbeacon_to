// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { App } from "../src/ui/app";
import { seedTheatres } from "../src/shared/model";

vi.mock("../src/ui/api", () => ({
  sessionExpired: "seatbeacon:session-expired",
  api: {
    mock: true,
    session: async () => ({ authenticated: true }),
    dashboard: async () => ({
      trackers: [],
      theatres: seedTheatres,
      movies: [{ id: "dune", name: "Dune: Part Three" }],
      nextCheck: new Date().toISOString(),
    }),
    movies: async () => ({
      movies: [{ id: "dune", name: "Dune: Part Three" }],
    }),
  },
}));

it("selects a suggested title on pointer interaction before blur can remove it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.location.hash = "/new";
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(<App />);
    });
    const input = container.querySelector<HTMLInputElement>("#movie-name")!;
    await act(async () => {
      input.focus();
    });
    const option =
      container.querySelector<HTMLButtonElement>('[role="option"]')!;
    expect(option.textContent).toBe("Dune: Part Three");
    await act(async () => {
      option.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
        }),
      );
    });
    expect(input.value).toBe("Dune: Part Three");
    expect(container.querySelector('[role="listbox"]')).toBeNull();
    expect(container.querySelector(".summary")?.textContent).toContain(
      "Dune: Part Three",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
