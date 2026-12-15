import { cn } from "@/utils/cn";

/**
 * Studio MLV mark. White strokes form the "M", the two accent chevrons sit
 * beneath it. With `animate`, the pieces build in one after another.
 */
export function MlvLogo({
  size = 32,
  animate = false,
  white = "#FFFFFF",
  accent = "#E0434F",
  className,
}: {
  size?: number;
  animate?: boolean;
  white?: string;
  accent?: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 227 227"
      width={size}
      height={size}
      aria-hidden
      className={cn(animate && "mlv-logo-anim", className)}
    >
      <path
        fill={white}
        fillRule="evenodd"
        d="m114 93.73l1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 77.11-77.11 1.7-1.14 2.02-0.4 2.01 0.4 1.71 1.14 1.14 1.71 0.4 2.01v140.6l-0.4 2.01-1.14 1.71-1.71 1.14-2.01 0.4h-17.1v-106.29l-64.76 64.77-1.71 1.14-2.02 0.4-2.01-0.4-1.71-1.14-85.2-85.2v-19.28l0.4-2.01 1.15-1.71 1.7-1.14 2.02-0.4 2.01 0.4 1.71 1.14z"
      />
      <path fill={white} fillRule="evenodd" d="m27.76 101.84l21.53 21.52v42.45h-16.26l-2.02-0.4-1.7-1.14-1.15-1.71-0.4-2.01z" />
      <path
        fill={accent}
        fillRule="evenodd"
        d="m27.76 84.96v-29.66l8.21 8.21 77.53 77.53 1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 52.82-52.82v30.83l-52.23 52.23-1.71 1.14-2.01 0.4-2.01-0.4-1.71-1.14z"
      />
      <path
        fill={accent}
        fillRule="evenodd"
        d="m113.47 187.54l1.7 1.14 2.02 0.4 2.01-0.4 1.71-1.14 52.85-52.85v30.98l-52.83 52.82-1.7 1.14-2.02 0.4-2.01-0.4-1.71-1.14-52.68-52.68v-30.92z"
      />
    </svg>
  );
}
