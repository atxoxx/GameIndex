import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import BigScreenTabPanel from "./BigScreenTabPanel";

const request = vi.fn();

function HeavyPanel() {
  const [mediaMounted, setMediaMounted] = useState(false);
  useEffect(() => {
    request();
    setMediaMounted(true);
  }, []);
  return (
    <div>
      <span>heavy panel</span>
      {mediaMounted ? <video data-testid="media" /> : null}
    </div>
  );
}

afterEach(() => {
  cleanup();
  request.mockClear();
});

describe("BigScreenTabPanel activation", () => {
  it("does not mount or request inactive content until first activation", () => {
    const view = render(
      <BigScreenTabPanel tabId="media" activeTab="overview">
        <HeavyPanel />
      </BigScreenTabPanel>,
    );

    expect(request).not.toHaveBeenCalled();
    expect(screen.queryByText("heavy panel")).toBeNull();
    const panel = view.container.querySelector('[data-tab-id="media"]');
    expect(panel).toHaveAttribute("aria-hidden", "true");
    expect(panel).toHaveAttribute("inert");

    view.rerender(
      <BigScreenTabPanel tabId="media" activeTab="media">
        <HeavyPanel />
      </BigScreenTabPanel>,
    );

    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText("heavy panel")).toBeInTheDocument();
    expect(screen.getByTestId("media")).toBeInTheDocument();
  });

  it("keeps an activated panel mounted after it becomes inactive again", () => {
    const view = render(
      <BigScreenTabPanel tabId="media" activeTab="media">
        <HeavyPanel />
      </BigScreenTabPanel>,
    );
    expect(request).toHaveBeenCalledTimes(1);

    view.rerender(
      <BigScreenTabPanel tabId="media" activeTab="overview">
        <HeavyPanel />
      </BigScreenTabPanel>,
    );

    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText("heavy panel")).toBeInTheDocument();
    const panel = view.container.querySelector('[data-tab-id="media"]');
    expect(panel).toHaveAttribute("aria-hidden", "true");
    expect(panel).toHaveAttribute("data-active", "false");
  });
});
