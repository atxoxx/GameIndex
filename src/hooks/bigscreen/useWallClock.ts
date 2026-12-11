import { useEffect, useState } from "react";

/**
 * Locale-formatted wall-clock time (HH:MM), refreshed every 30 s while the
 * document is visible. A clock only needs refreshing while it is on screen;
 * resuming updates immediately so the first visible frame is never stale.
 */
export function useWallClock(language: string): string {
  const [time, setTime] = useState("");

  useEffect(() => {
    // Construct the formatter once per language instead of on every tick.
    const formatter = new Intl.DateTimeFormat(language, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const update = () => setTime(formatter.format(new Date()));
    update();
    let timer: number | undefined;
    const start = () => {
      if (timer === undefined) timer = window.setInterval(update, 30_000);
    };
    const stop = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        update();
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [language]);

  return time;
}
