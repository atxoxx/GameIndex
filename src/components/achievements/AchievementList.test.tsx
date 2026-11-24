import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AchievementList from "./AchievementList";
import type { Achievement } from "../../types/game";
import type { TimelineGroup } from "./achievementUtils";

vi.mock("./AchievementItemCard", () => ({
  default: ({
    achievement,
    revealed,
    onReveal,
  }: {
    achievement: Achievement;
    revealed?: boolean;
    onReveal?: () => void;
  }) => (
    <button
      data-testid={`card-${achievement.apiName}`}
      data-revealed={revealed ? "true" : "false"}
      onClick={onReveal}
    >
      {achievement.displayName}
    </button>
  ),
}));

vi.mock("./AchievementItemRow", () => ({
  default: ({
    achievement,
    revealed,
  }: {
    achievement: Achievement;
    revealed?: boolean;
  }) => (
    <div data-testid={`row-${achievement.apiName}`} data-revealed={revealed ? "true" : "false"}>
      {achievement.displayName}
    </div>
  ),
}));

vi.mock("./AchievementTimelineGroup", () => ({
  default: ({ group }: { group: TimelineGroup }) => (
    <div data-testid={`timeline-${group.dateKey}`}>
      {group.items.map((item) => (
        <span key={item.apiName}>{item.apiName}</span>
      ))}
    </div>
  ),
}));

class TestResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(_callback: ResizeObserverCallback) {}
}

function makeAchievements(count: number): Achievement[] {
  return Array.from({ length: count }, (_, index) => ({
    apiName: `ACH_${index}`,
    displayName: `Achievement ${index}`,
    description: index === 0 ? "A hidden achievement" : `Description ${index}`,
    icon: "icon.png",
    iconGray: "icon-gray.png",
    achieved: index % 2 === 0,
    unlockTime: index % 2 === 0 ? 1_700_000_000 + index : 0,
    percent: 10,
  }));
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AchievementList virtualization", () => {
  it("bounds the grid, list and timeline mounts", () => {
    const achievements = makeAchievements(300);
    const groups: TimelineGroup[] = Array.from({ length: 100 }, (_, groupIndex) => ({
      dateKey: `2026-1-${groupIndex + 1}`,
      dateLabel: `Day ${groupIndex + 1}`,
      items: achievements.slice(groupIndex * 3, groupIndex * 3 + 3),
    }));

    const grid = render(
      <AchievementList
        achievements={achievements}
        timelineGroups={groups}
        view="grid"
        resetKey="grid"
        globalRevealSecret={false}
        revealedApiNames={new Set(["ACH_0"])}
        onReveal={() => {}}
      />,
    );
    expect(grid.getAllByTestId(/^card-/).length).toBeLessThan(60);
    expect(screen.getByTestId("card-ACH_0")).toHaveAttribute("data-revealed", "true");
    expect(screen.queryByTestId("card-ACH_299")).toBeNull();
    grid.unmount();

    const list = render(
      <AchievementList
        achievements={achievements}
        timelineGroups={groups}
        view="list"
        resetKey="list"
        globalRevealSecret={false}
        revealedApiNames={new Set()}
        onReveal={() => {}}
      />,
    );
    expect(list.getAllByTestId(/^row-/).length).toBeLessThan(60);
    list.unmount();

    const timeline = render(
      <AchievementList
        achievements={achievements}
        timelineGroups={groups}
        view="timeline"
        resetKey="timeline"
        globalRevealSecret={false}
        revealedApiNames={new Set()}
        onReveal={() => {}}
      />,
    );
    expect(timeline.getAllByTestId(/^timeline-/).length).toBeLessThan(60);
    expect(timeline.queryByTestId("timeline-2026-1-100")).toBeNull();
  });

  it("reports a reveal once so the parent can keep it across remounts", () => {
    const achievements = makeAchievements(10);
    const onReveal = vi.fn();
    const { rerender } = render(
      <AchievementList
        achievements={achievements}
        timelineGroups={[]}
        view="grid"
        resetKey="grid"
        globalRevealSecret={false}
        revealedApiNames={new Set()}
        onReveal={onReveal}
      />,
    );

    screen.getByTestId("card-ACH_0").click();
    expect(onReveal).toHaveBeenCalledWith("ACH_0");

    rerender(
      <AchievementList
        achievements={achievements}
        timelineGroups={[]}
        view="grid"
        resetKey="grid"
        globalRevealSecret={false}
        revealedApiNames={new Set(["ACH_0"])}
        onReveal={onReveal}
      />,
    );
    expect(screen.getByTestId("card-ACH_0")).toHaveAttribute("data-revealed", "true");
  });
});
