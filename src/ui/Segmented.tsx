import type { KeyboardEvent } from 'react';

interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  hint?: string;
}

interface SegmentedProps<T extends string | number> {
  /** Used for aria-label and for data-testid: seg-<name>-<value>. */
  name: string;
  value: T;
  options: SegmentOption<T>[];
  onChange: (value: T) => void;
}

/** Arrow keys move a radio selection like the native control. Returns null for other keys. */
export function nextRadioValue<T>(event: KeyboardEvent<HTMLElement>, values: readonly T[], current: T): T | null {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) return null;
  event.preventDefault();
  const index = values.indexOf(current);
  return values[(index + step + values.length) % values.length];
}

/** Single-choice control that shows every option at once. Replaces small selects. */
export function Segmented<T extends string | number>({ name, value, options, onChange }: SegmentedProps<T>) {
  const values = options.map((option) => option.value);
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label={name}
      onKeyDown={(event) => {
        const next = nextRadioValue(event, values, value);
        if (next === null) return;
        onChange(next);
        (event.currentTarget.children[values.indexOf(next)] as HTMLElement | undefined)?.focus();
      }}
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={isSelected}
            tabIndex={isSelected ? 0 : -1}
            title={option.hint}
            className={`segment${isSelected ? ' segment-on' : ''}`}
            onClick={() => onChange(option.value)}
            data-testid={`seg-${name}-${option.value}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
