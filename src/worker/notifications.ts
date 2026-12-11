import { formatToronto, type Group, type Screening } from "../shared/model";

export type NotificationState = {
  available: boolean;
  sentScore: number | null;
  pending: boolean;
  lastAttempt: number | null;
};
export const initialNotification: NotificationState = {
  available: false,
  sentScore: null,
  pending: false,
  lastAttempt: null,
};

export function decideNotification(
  previous: NotificationState,
  score: number | null,
  now: number,
  cooldown: number,
  improvement: number,
) {
  if (score === null)
    return {
      state: { ...previous, available: false, pending: false, sentScore: null },
      send: false,
    };
  const opened = !previous.available || previous.sentScore === null;
  const improved =
    previous.sentScore !== null && score >= previous.sentScore + improvement;
  const pending = opened || improved;
  const elapsed =
    previous.lastAttempt === null || now - previous.lastAttempt >= cooldown;
  return {
    state: { ...previous, available: true, pending },
    send: pending && elapsed,
  };
}

export function alertPayload(
  topic: string,
  screening: Screening,
  group: Group,
) {
  return {
    topic,
    title: `Seats found · ${screening.movie}`,
    message: `${screening.theatre}\n${formatToronto(screening.startsAt)} Toronto time · ${screening.formats.join(", ") || "Format unavailable"}\nRow ${group.row} · Seats ${group.seats.join(", ")} · Score ${group.score}/100`,
    click: screening.bookingUrl,
    actions: [{ action: "view", label: "Book now", url: screening.bookingUrl }],
  };
}

export async function publish(
  payload: { topic: string; title: string; message: string },
  fetcher: typeof fetch = fetch,
  reportFailure = false,
) {
  try {
    const response = await fetcher("https://ntfy.sh/", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(6500),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? "ntfy requires permission to publish to this topic. Use an accessible topic or configure NTFY_TOKEN."
          : `ntfy returned HTTP ${response.status}.`,
      );
    }
    return true;
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "ntfy_publish_failed",
        reason:
          error instanceof Error
            ? error.message.replace(/https?:\/\/\S+/g, "[url]")
            : "Network request failed",
      }),
    );
    if (reportFailure) throw error;
    return false;
  }
}
