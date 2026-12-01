import { forwardRef, type SelectHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import "./Select.css";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size" | "children"> {
  options: readonly (string | SelectOption)[];
  /** Disabled first option shown while `value` is empty. */
  placeholder?: string;
  size?: "sm" | "md";
  /** Class for the inner `<select>`; the wrapper keeps layout classes. */
  selectClassName?: string;
}

/**
 * The app's single-choice control. Native `<select>` keeps keyboard and
 * accessibility behaviour, while the wrapper supplies a consistent
 * chevron, height, radius and focus ring instead of the OS arrow.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { options, placeholder, size = "md", className, selectClassName, ...rest },
  ref,
) {
  return (
    <span className={`ui-select${className ? ` ${className}` : ""}`}>
      <select
        ref={ref}
        className={`ui-select__control ui-select__control--${size}${
          selectClassName ? ` ${selectClassName}` : ""
        }`}
        {...rest}
      >
        {placeholder != null && (
          <option value="" disabled>
            {placeholder}
          </option>
        )}
        {options.map((option) => {
          const value = typeof option === "string" ? option : option.value;
          return (
            <option
              key={value}
              value={value}
              disabled={typeof option !== "string" && option.disabled}
            >
              {typeof option === "string" ? option : option.label}
            </option>
          );
        })}
      </select>
      <ChevronDown className="ui-select__chevron" size={14} aria-hidden="true" />
    </span>
  );
});

export default Select;
