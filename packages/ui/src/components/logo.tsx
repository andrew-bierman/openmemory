import type * as React from "react";
import { useId } from "react";
import { cn } from "../lib/utils";

export type OpenMemoryLogoProps = Omit<
  React.ComponentProps<"svg">,
  "children"
> & {
  size?: number;
};

export function OpenMemoryLogo({
  className,
  size = 40,
  ...props
}: OpenMemoryLogoProps) {
  const gradientId = useId();

  return (
    <svg
      aria-hidden="true"
      className={cn("shrink-0 rounded-lg shadow-sm", className)}
      fill="none"
      height={size}
      viewBox="0 0 64 64"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
      {...props}
    >
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={gradientId}
          x1="25"
          x2="39"
          y1="10"
          y2="24"
        >
          <stop offset="0%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>
      <rect fill="#09090b" height="64" rx="15" width="64" />
      <g
        stroke="#fafafa"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.4"
      >
        <line x1="32" x2="14.5" y1="17" y2="29" />
        <line x1="32" x2="49.5" y1="17" y2="29" />
        <line x1="14.5" x2="21.5" y1="29" y2="48.5" />
        <line x1="49.5" x2="42.5" y1="29" y2="48.5" />
        <line x1="21.5" x2="42.5" y1="48.5" y2="48.5" />
        <line x1="32" x2="21.5" y1="17" y2="48.5" />
        <line x1="32" x2="42.5" y1="17" y2="48.5" />
      </g>
      <circle cx="14.5" cy="29" fill="#fafafa" r="5" />
      <circle cx="49.5" cy="29" fill="#fafafa" r="5" />
      <circle cx="21.5" cy="48.5" fill="#fafafa" r="5" />
      <circle cx="42.5" cy="48.5" fill="#fafafa" r="5" />
      <circle cx="32" cy="17" fill={`url(#${gradientId})`} r="5.2" />
    </svg>
  );
}
