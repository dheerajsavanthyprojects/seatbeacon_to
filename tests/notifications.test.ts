import { expect, it } from "vitest";
import {
  alertPayload,
  decideNotification,
  initialNotification,
} from "../src/worker/notifications";

it("alerts on first availability, a material improvement, and reopening after cooldown", () => {
  const cooldown = 30;
  const first = decideNotification(initialNotification, 70, 0, cooldown, 12);
  expect(first.send).toBe(true);
  const delivered = {
    ...first.state,
    sentScore: 70,
    pending: false,
    lastAttempt: 0,
  };
  expect(decideNotification(delivered, 70, 40, cooldown, 12).send).toBe(false);
  expect(decideNotification(delivered, 81, 40, cooldown, 12).send).toBe(false);
  expect(decideNotification(delivered, 82, 40, cooldown, 12).send).toBe(true);
  const missing = decideNotification(delivered, null, 2, cooldown, 12);
  const reopened = decideNotification(missing.state, 60, 3, cooldown, 12);
  expect(reopened.send).toBe(false);
  expect(reopened.state.pending).toBe(true);
  expect(decideNotification(reopened.state, 60, 32, cooldown, 12).send).toBe(
    true,
  );
  expect(
    decideNotification({ ...first.state, lastAttempt: 0 }, 70, 31, cooldown, 12)
      .send,
  ).toBe(true);
});

it("publishes Toronto date, seats, score, and an explicit booking action", () => {
  const bookingUrl = "https://www.cineplex.com/movie/example-film";
  const payload = alertPayload(
    "test-topic",
    {
      id: "test",
      movie: "Example Film",
      theatre: "Test Theatre",
      theatreId: "test",
      startsAt: "2026-12-19T02:00:00Z",
      formats: ["IMAX"],
      bookingUrl,
    },
    { row: "G", seats: ["9", "10"], score: 95 },
  );
  expect(payload.message).toMatch(
    /Dec.*18.*9:00.*IMAX[\s\S]*Row G.*9, 10.*95\/100/,
  );
  expect(payload.click).toBe(bookingUrl);
  expect(payload.actions).toEqual([
    { action: "view", label: "Book now", url: bookingUrl },
  ]);
});
