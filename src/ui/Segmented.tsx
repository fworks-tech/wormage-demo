export interface SegmentOption<T extends string | number> {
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

/** Single-choice control that shows every option at once. Replaces small selects. */
export function Segmented<T extends string | number>({ name, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="radiogroup" aria-label={name}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={selected}
            title={option.hint}
            className={`segment${selected ? ' segment-on' : ''}`}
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
