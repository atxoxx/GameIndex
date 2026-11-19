import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

interface HarnessProps {
  enabled: boolean;
  onBack: () => void;
  edge?: number;
  threshold?: number;
}

function Harness({ enabled, onBack, edge, threshold }: HarnessProps) {
  const { handlers } = useEdgeSwipeBack({ enabled, onBack, edge, threshold });
  return (
    <div data-testid="frame" {...handlers}>
      <input data-testid="field" />
      <div data-testid="ignored" data-gesture-ignore="true" />
    </div>
  );
}

function pointer(init: PointerEventInit = {}): PointerEventInit {
  return {
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: 5,
    clientY: 5,
    ...init,
  };
}

describe("useEdgeSwipeBack", () => {
  it("fires once when horizontal travel reaches the threshold", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 70, clientY: 6 }));
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.pointerMove(frame, pointer({ clientX: 77, clientY: 6 }));
    expect(onBack).toHaveBeenCalledTimes(1);

    // The rest of the same drag never fires again.
    fireEvent.pointerMove(frame, pointer({ clientX: 160, clientY: 6 }));
    fireEvent.pointerUp(frame, pointer({ clientX: 160, clientY: 6 }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("fires on release when the release lands past the threshold", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 40, clientY: 6 }));
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.pointerUp(frame, pointer({ clientX: 90, clientY: 6 }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("ignores a gesture that starts away from the left edge", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 120, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 260, clientY: 6 }));
    fireEvent.pointerUp(frame, pointer({ clientX: 260, clientY: 6 }));

    expect(onBack).not.toHaveBeenCalled();
  });

  it("ignores vertical drags", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 20, clientY: 120 }));
    // After the scroll is recognised the rest of the drag stays ignored.
    fireEvent.pointerMove(frame, pointer({ clientX: 160, clientY: 130 }));
    fireEvent.pointerUp(frame, pointer({ clientX: 160, clientY: 130 }));

    expect(onBack).not.toHaveBeenCalled();
  });

  it("respects enabled and resets when it turns off", () => {
    const onBack = vi.fn();
    const { rerender } = render(
      <Harness enabled={false} onBack={onBack} />,
    );
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 100, clientY: 6 }));
    fireEvent.pointerUp(frame, pointer({ clientX: 100, clientY: 6 }));
    expect(onBack).not.toHaveBeenCalled();

    rerender(<Harness enabled onBack={onBack} />);
    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 100, clientY: 6 }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("stops tracking when disabled mid-gesture", () => {
    const onBack = vi.fn();
    const { rerender } = render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    rerender(<Harness enabled={false} onBack={onBack} />);
    fireEvent.pointerMove(frame, pointer({ clientX: 120, clientY: 6 }));
    fireEvent.pointerUp(frame, pointer({ clientX: 120, clientY: 6 }));

    expect(onBack).not.toHaveBeenCalled();
  });

  it("ignores gestures that start on controls or gesture-ignore zones", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(screen.getByTestId("field"), pointer());
    fireEvent.pointerMove(frame, pointer({ clientX: 120, clientY: 6 }));
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.pointerDown(screen.getByTestId("ignored"), pointer());
    fireEvent.pointerMove(frame, pointer({ clientX: 120, clientY: 6 }));
    expect(onBack).not.toHaveBeenCalled();
  });

  it("resets on pointercancel", () => {
    const onBack = vi.fn();
    render(<Harness enabled onBack={onBack} />);
    const frame = screen.getByTestId("frame");

    fireEvent.pointerDown(frame, pointer({ clientX: 5, clientY: 5 }));
    fireEvent.pointerCancel(frame, pointer({ clientX: 10, clientY: 5 }));
    fireEvent.pointerMove(frame, pointer({ clientX: 160, clientY: 6 }));

    expect(onBack).not.toHaveBeenCalled();
  });
});
