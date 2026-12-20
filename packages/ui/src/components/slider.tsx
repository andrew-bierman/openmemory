import { type ComponentProps, useId } from "react";
import { cn } from "../lib/utils";

export type SliderProps = Omit<
  ComponentProps<"input">,
  "onChange" | "type" | "value"
> & {
  label?: string;
  onValueChange: (value: number) => void;
  value: number;
  valueLabel?: string;
};

export function Slider({
  className,
  disabled,
  id,
  label,
  max = 100,
  min = 0,
  onValueChange,
  ref,
  step = 1,
  value,
  valueLabel,
  ...props
}: SliderProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;

  return (
    <div className={cn("grid gap-1.5", className)}>
      {label || valueLabel ? (
        <div className="flex items-center justify-between gap-2 text-xs">
          {label ? (
            <label
              className="font-medium text-zinc-700 leading-none"
              htmlFor={inputId}
            >
              {label}
            </label>
          ) : (
            <span />
          )}
          {valueLabel ? (
            <span className="font-mono text-zinc-500 tabular-nums">
              {valueLabel}
            </span>
          ) : null}
        </div>
      ) : null}
      <input
        className="h-2 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 accent-zinc-950 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-950 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={disabled}
        id={inputId}
        max={max}
        min={min}
        onChange={(event) => onValueChange(Number(event.target.value))}
        ref={ref}
        step={step}
        type="range"
        value={value}
        {...props}
      />
    </div>
  );
}
