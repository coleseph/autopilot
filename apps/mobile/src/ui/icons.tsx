/**
 * The icon set, drawn from the same shapes as web (T-907 D11). Icons are decorative: hidden from
 * screen readers, so a control that shows one always carries its own label.
 */
import Svg, { Circle, Path } from 'react-native-svg';
import { ICON_SHAPES, type IconName } from './icons.gen';
import { useTheme } from './theme';
import type { ColorName } from './tokens.gen';

export interface IconProps {
  readonly size?: number;
  readonly color?: ColorName;
}

export function Icon({ name, size = 20, color = 'text' }: IconProps & { readonly name: IconName }) {
  const theme = useTheme();
  const stroke = theme.colors[color];
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      {ICON_SHAPES[name].map((shape, i) =>
        'd' in shape ? (
          <Path
            key={i}
            d={shape.d}
            stroke={stroke}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <Circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} stroke={stroke} strokeWidth={2} />
        ),
      )}
    </Svg>
  );
}

const named = (name: IconName) =>
  function NamedIcon(props: IconProps) {
    return <Icon name={name} {...props} />;
  };

export const MenuIcon = named('menu');
export const CloseIcon = named('close');
export const ChevronDownIcon = named('chevronDown');
export const ChevronLeftIcon = named('chevronLeft');
export const CheckIcon = named('check');
export const AlertIcon = named('alert');
export const InfoIcon = named('info');
export const ExternalIcon = named('external');
export const SpinnerIcon = named('spinner');
