/**
 * Inline SVG icons (T-719 section 7.12): 20px, currentColor, decorative (aria-hidden), no style
 * attribute and no icon font. A control that uses one always has a text label beside it or a
 * VisuallyHidden label.
 */
import type { ReactNode, SVGProps } from 'react';
import { cx } from './classnames.js';
import { ICON_SHAPES, type IconName, type IconShape } from './icon-paths.js';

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

const shape = (s: IconShape, i: number) =>
  'd' in s ? <path key={i} d={s.d} /> : <circle key={i} cx={s.cx} cy={s.cy} r={s.r} />;

const make = (name: IconName) =>
  function NamedIcon(p: IconProps) {
    return <Icon {...p}>{ICON_SHAPES[name].map(shape)}</Icon>;
  };

export const MenuIcon = make('menu');
export const CloseIcon = make('close');
export const ChevronDownIcon = make('chevronDown');
export const ChevronLeftIcon = make('chevronLeft');
export const CheckIcon = make('check');
export const AlertIcon = make('alert');
export const InfoIcon = make('info');
export const ExternalIcon = make('external');
export const SpinnerIcon = ({ className, ...rest }: IconProps) => (
  <Icon className={cx('ap-icon--spin', className)} {...rest}>
    {ICON_SHAPES.spinner.map(shape)}
  </Icon>
);
