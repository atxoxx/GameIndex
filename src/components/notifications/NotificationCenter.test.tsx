import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotificationCenter from "./NotificationCenter";
import {
  getNotificationsSnapshot,
  pushNotification,
  resetNotificationsForTest,
} from "../../state/notificationStore";

const navigate = vi.fn();
const showToast = vi.fn();
const copyToClipboard = vi.fn((_text: string) => Promise.resolve(true));

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string) => key,
    language: "en",
  }),
}));

vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));

vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => copyToClipboard,
}));

function openLedger() {
  fireEvent.click(screen.getByRole("button", { name: "notifications.unread" }));
  fireEvent.click(screen.getByRole("button", { name: "entryDetail.details" }));
  return screen.getByRole("dialog", { name: "entryDetail.notificationTitle" });
}

beforeEach(() => {
  resetNotificationsForTest();
  navigate.mockReset();
  showToast.mockReset();
  copyToClipboard.mockClear();
});

describe("NotificationCenter", () => {
  it("lists every entry with facts and timeline in the global detail dialog", () => {
    pushNotification({
      message: "Steam sync failed",
      tone: "error",
      area: "store-sync",
      detail: "Network unavailable",
    });
    pushNotification({
      message: "Download blocked",
      tone: "warning",
      area: "downloads",
    });

    render(<NotificationCenter />);
    const ledger = openLedger();

    expect(within(ledger).getByText("Steam sync failed")).toBeTruthy();
    expect(within(ledger).getByText("Download blocked")).toBeTruthy();
    expect(within(ledger).getByText("Network unavailable")).toBeTruthy();
    expect(
      within(ledger).getAllByText("entryDetail.area.storeSync").length,
    ).toBeGreaterThan(0);
    expect(
      within(ledger).getAllByText("entryDetail.event.created").length,
    ).toBe(2);
  });

  it("clears one entry's timeline from the dialog without removing the row", () => {
    pushNotification({ message: "Sync failed", tone: "warning", area: "store-sync" });
    pushNotification({ message: "Sync failed", tone: "warning", area: "store-sync" });

    render(<NotificationCenter />);
    const ledger = openLedger();

    fireEvent.click(
      within(ledger).getByRole("button", { name: "entryDetail.clearHistory" }),
    );

    expect(getNotificationsSnapshot()).toHaveLength(1);
    expect(getNotificationsSnapshot()[0].events).toEqual([]);
    expect(showToast).toHaveBeenCalledWith("entryDetail.historyCleared", "success");
  });

  it("dismisses an entry and keeps the dialog open", () => {
    pushNotification({ message: "Sync failed", tone: "error", area: "store-sync" });

    render(<NotificationCenter />);
    const ledger = openLedger();

    fireEvent.click(within(ledger).getByRole("button", { name: "entryDetail.dismiss" }));

    expect(getNotificationsSnapshot()).toEqual([]);
    expect(within(ledger).getByText("notifications.empty")).toBeTruthy();
  });

  it("copies one entry's details from the dialog", () => {
    pushNotification({ message: "Sync failed", tone: "error", area: "store-sync" });

    render(<NotificationCenter />);
    const ledger = openLedger();

    fireEvent.click(within(ledger).getByRole("button", { name: "entryDetail.copy" }));

    expect(copyToClipboard).toHaveBeenCalledTimes(1);
    expect(copyToClipboard.mock.calls[0][0]).toContain(
      "entryDetail.notificationTitle: Sync failed",
    );
  });

  it("disables the global details button when the log is empty", () => {
    render(<NotificationCenter />);
    fireEvent.click(screen.getByRole("button", { name: "notifications.open" }));

    expect(
      screen.getByRole("button", { name: "entryDetail.details" }),
    ).toBeDisabled();
  });
});
