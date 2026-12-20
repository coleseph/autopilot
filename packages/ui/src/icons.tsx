/**
 * Inline SVG icons (T-719 section 7.12): 20px, currentColor, decorative (aria-hidden), no style
 * attribute and no icon font. A control that uses one always has a text label beside it or a
 * VisuallyHidden label.
 */
import type { ReactNode, SVGProps } from 'react';
import { cx } from './classnames.js';

function Icon({
  className,
  children,
  ...rest
}: SVGProps<SVGSVGElement> & { readonly children: ReactNode }) {
  return (
    <svg
      className={cx('ap-icon', className)}
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

type IconProps = SVGProps<SVGSVGElement>;

export const MenuIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 5h14M3 10h14M3 15h14" />
  </Icon>
);
export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 5l10 10M15 5L5 15" />
  </Icon>
);
export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 8l5 5 5-5" />
  </Icon>
);
export const ChevronLeftIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5l-5 5 5 5" />
  </Icon>
);
export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 10.5l4 4 8-9" />
  </Icon>
);
export const AlertIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10 3l8 14H2L10 3zM10 8v4M10 14.5v.01" />
  </Icon>
);
export const InfoIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="10" cy="10" r="8" />
    <path d="M10 9v5M10 6.5v.01" />
  </Icon>
);
export const ExternalIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 4H4v12h12v-4M11 3h6v6M17 3l-8 8" />
  </Icon>
);
export const SpinnerIcon = ({ className, ...rest }: IconProps) => (
  <Icon className={cx('ap-icon--spin', className)} {...rest}>
    <path d="M10 2a8 8 0 1 0 8 8" />
  </Icon>
);
