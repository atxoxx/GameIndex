import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Select } from "./Select";

describe("Select", () => {
  it("renders a placeholder and the supplied options", () => {
    render(
      <Select
        aria-label="Friend"
        placeholder="Choose a friend"
        value=""
        onChange={() => {}}
        options={[
          { value: "a", label: "Alice" },
          { value: "b", label: "Bob", disabled: true },
        ]}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Friend" });
    expect(select).toHaveValue("");
    expect(screen.getByRole("option", { name: "Choose a friend" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Bob" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Alice" })).toBeEnabled();
  });

  it("reports the chosen value", () => {
    const onChange = vi.fn();
    render(
      <Select
        aria-label="Sort"
        value="name"
        onChange={onChange}
        options={["name", "recent"]}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "recent" },
    });
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("keeps layout classes on the wrapper and visuals on the control", () => {
    const { container } = render(
      <Select
        aria-label="Kind"
        className="ui-select--block"
        selectClassName="role-host"
        value="a"
        onChange={() => {}}
        options={["a"]}
      />,
    );
    expect(container.firstElementChild).toHaveClass("ui-select", "ui-select--block");
    expect(screen.getByRole("combobox")).toHaveClass("ui-select__control", "role-host");
  });
});
