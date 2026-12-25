/**
 * Select: a row that opens a sheet with a radio list, with search when there are more than 12
 * options (T-907 section 2). A native dropdown is inconsistent across platforms and poor at large text.
 */
import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { minTarget } from './accessibility';
import type { FieldControlProps } from './field';
import { haptic } from './haptics';
import { ChevronDownIcon } from './icons';
import { Input } from './inputs';
import { Sheet } from './sheet';
import { Text } from './text';
import { useTheme } from './theme';
import { radius, space } from './tokens.gen';

export const SEARCH_THRESHOLD = 12;

export interface SelectOption {
  readonly value: string;
  readonly label: string;
}

function Trigger({
  name,
  currentLabel,
  placeholder,
  open,
  invalid,
  hint,
  onOpen,
}: {
  readonly name: string;
  readonly currentLabel: string | undefined;
  readonly placeholder: string;
  readonly open: boolean;
  readonly invalid: boolean;
  readonly hint: string | undefined;
  readonly onOpen: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="combobox"
      accessibilityLabel={`${name}, ${currentLabel ?? 'none chosen'}`}
      {...(hint === undefined ? {} : { accessibilityHint: hint })}
      accessibilityState={{ expanded: open }}
      onPress={onOpen}
      style={{
        minHeight: minTarget(),
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: space.space2,
        paddingHorizontal: space.space3,
        borderWidth: 1,
        borderRadius: radius.radius,
        borderColor: invalid ? theme.colors.danger : theme.colors.borderStrong,
        backgroundColor: theme.colors.raised,
      }}
    >
      <Text color={currentLabel === undefined ? 'textMuted' : 'text'} style={{ flex: 1 }}>
        {currentLabel ?? placeholder}
      </Text>
      <ChevronDownIcon color="textMuted" />
    </Pressable>
  );
}

function filterOptions(options: readonly SelectOption[], query: string): readonly SelectOption[] {
  const q = query.trim().toLowerCase();
  return q === '' ? options : options.filter((o) => o.label.toLowerCase().includes(q));
}

function OptionList({
  name,
  options,
  value,
  onPick,
}: {
  readonly name: string;
  readonly options: readonly SelectOption[];
  readonly value: string | undefined;
  readonly onPick: (value: string) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={name}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityState={{ selected, checked: selected }}
            onPress={() => {
              void haptic('selection');
              onPick(o.value);
            }}
            style={{ minHeight: minTarget(), justifyContent: 'center' }}
          >
            <Text bold={selected} color={selected ? 'primary' : 'text'}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
      {options.length === 0 ? <Text color="textMuted">No matches</Text> : null}
    </View>
  );
}

function SearchBox({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (text: string) => void;
}) {
  return (
    <Input
      value={value}
      onChangeText={onChange}
      accessibilityLabel="Search options"
      autoCorrect={false}
    />
  );
}

export function Select({
  options,
  value,
  onChange,
  placeholder = 'Choose',
  sheetTitle,
  accessibilityLabel,
  accessibilityHint,
  invalid = false,
}: FieldControlProps & {
  readonly options: readonly SelectOption[];
  readonly value: string | undefined;
  readonly onChange: (next: string) => void;
  readonly placeholder?: string;
  readonly sheetTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const shown = filterOptions(options, query);
  const name = accessibilityLabel ?? sheetTitle ?? placeholder;
  return (
    <>
      <Trigger
        name={name}
        currentLabel={options.find((o) => o.value === value)?.label}
        placeholder={placeholder}
        open={open}
        invalid={invalid}
        hint={accessibilityHint}
        onOpen={() => {
          setQuery('');
          setOpen(true);
        }}
      />
      <Sheet
        visible={open}
        title={sheetTitle ?? name}
        onClose={() => {
          setOpen(false);
        }}
      >
        {options.length > SEARCH_THRESHOLD ? <SearchBox value={query} onChange={setQuery} /> : null}
        <OptionList
          name={name}
          options={shown}
          value={value}
          onPick={(v) => {
            onChange(v);
            setOpen(false);
          }}
        />
      </Sheet>
    </>
  );
}
