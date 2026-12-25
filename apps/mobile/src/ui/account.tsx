/**
 * AccountMenu and initialsOf (T-907 section 2): the account item opens a sheet with the same entries
 * web's menu has. `initialsOf` is re-implemented here because it is three lines and core's reviewed
 * name list (T-903) has no entry for it; the parity test pins it against web's results.
 */
import { View } from 'react-native';
import { Button } from './button';
import { Sheet } from './sheet';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

/** Two letters for the avatar: the initials of a name, or the first letter of an email. */
export function initialsOf(label: string): string {
  const words = label
    .split(/[\s@._-]+/u)
    .filter((w) => w !== '')
    .slice(0, 2);
  const out = words.map((w) => w.charAt(0).toUpperCase()).join('');
  return out === '' ? '?' : out;
}

export interface AccountItem {
  readonly id: string;
  readonly label: string;
  readonly onPress: () => void;
  readonly destructive?: boolean;
}

export function AccountMenu({
  visible,
  onClose,
  label,
  secondary,
  items,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly label: string;
  readonly secondary?: string;
  readonly items: readonly AccountItem[];
}) {
  const theme = useTheme();
  return (
    <Sheet visible={visible} title="Account" onClose={onClose}>
      <View
        accessible
        accessibilityLabel={secondary === undefined ? label : `${label}, ${secondary}`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: space.space3 }}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: 44,
            height: 44,
            borderRadius: radius.radiusPill,
            backgroundColor: theme.colors.toneInfoBg,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text bold color="toneInfoFg">
            {initialsOf(label)}
          </Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text bold>{label}</Text>
          {secondary === undefined ? null : <Text color="textMuted">{secondary}</Text>}
        </View>
      </View>
      {items.map((i) => (
        <Button
          key={i.id}
          variant={i.destructive === true ? 'danger' : 'secondary'}
          onPress={() => {
            onClose();
            i.onPress();
          }}
        >
          {i.label}
        </Button>
      ))}
    </Sheet>
  );
}
