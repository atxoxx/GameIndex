import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useLongPress } from "./useLongPress";

interface HarnessProps {
  onLongPress: () => void;
  onSelect?: () => void;
  delay?: number;
  tolerance?: number;
  disabled?: boolean;
}

/**
 * Mirrors the card call site: the hook's handlers go on the element and
 * the click guard consumes the trailing click a real long press emits.
 */
function Harness({
  onLongPress,
  onSelect,
  delay,
  tolerance,
  disabled,
}: HarnessProps) {
  const { handlers, longPressFired } = useLongPress({
    onLongPress,
    delay,
    tolerance,
    disabled,
  });

  return (
    <button
      type="button"
      data-testid="card"
      {...handlers}
      onClick={() => {
        if (longPressFired.current) {
          longPressFired.current = false;
          return;
        }
        onSelect?.();
      }}
    >
      Card
    </button>
  );
}

function pointer(init: PointerEventInit = {}): PointerEventInit {
  return {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 10,
    clientY: 10,
    ...init,
  };
}

describe("useLongPress", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires once after the delay", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer());
    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(onLongPress).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onLongPress).toHaveBeenCalledTimes(1);

    // Releasing after the fire does not fire a second time.
    fireEvent.pointerUp(card, pointer());
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("cancels when the pointer moves beyond the tolerance", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer({ clientX: 10, clientY: 10 }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    // 20px horizontally — beyond the default 8px tolerance.
    fireEvent.pointerMove(card, pointer({ clientX: 30, clientY: 10 }));
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("keeps a hold that only jitters inside the tolerance", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer({ clientX: 10, clientY: 10 }));
    fireEvent.pointerMove(card, pointer({ clientX: 13, clientY: 14 }));
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("cancels on pointercancel", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer());
    fireEvent.pointerCancel(card, pointer());
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("cancels when a second pointer joins the gesture", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer({ pointerId: 1 }));
    fireEvent.pointerDown(
      card,
      pointer({ pointerId: 2, isPrimary: false, clientX: 60, clientY: 60 }),
    );
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("does nothing while disabled", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} disabled />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer());
    act(() => {
      vi.advanceTimersByTime(2000);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("does not fire when released before the delay", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    fireEvent.pointerUp(card, pointer());
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("lets the caller swallow the trailing click but keeps normal clicks", () => {
    const onLongPress = vi.fn();
    const onSelect = vi.fn();
    render(<Harness onLongPress={onLongPress} onSelect={onSelect} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer());
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onLongPress).toHaveBeenCalledTimes(1);

    // The click a browser emits after the hold must not activate the card.
    fireEvent.click(card);
    expect(onSelect).not.toHaveBeenCalled();

    // A plain click still works.
    fireEvent.click(card);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("ignores secondary mouse buttons", () => {
    const onLongPress = vi.fn();
    render(<Harness onLongPress={onLongPress} />);
    const card = screen.getByTestId("card");

    fireEvent.pointerDown(card, pointer({ button: 2 }));
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onLongPress).not.toHaveBeenCalled();
  });
});
