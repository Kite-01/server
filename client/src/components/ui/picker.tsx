import { IconCheck, IconChevronDown } from "@tabler/icons-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import SmartImage from "@/components/smart-image";
import { cn } from "@/lib/utils";

export type PickerOption = {
  value: string;
  label: string;
  icon?: string | null;
  disabled?: boolean;
  extra?: ReactNode;
};

const OptionLabel = ({ option }: { option: PickerOption }) => (
  <span className="flex min-w-0 items-center gap-1.5">
    {option.icon !== undefined && (
      <SmartImage url={option.icon} className="size-5.25" />
    )}
    <span className="truncate">{option.label}</span>
    {option.extra}
  </span>
);

const Menu = ({
  trigger,
  disabled,
  ariaLabel,
  children,
}: {
  trigger: ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  children: ReactNode;
}) => (
  <DropdownMenu.Root modal={false}>
    <DropdownMenu.Trigger
      disabled={disabled}
      aria-label={ariaLabel}
      className="flex h-9.5 w-full items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 text-left text-sm text-ink transition-colors hover:border-ink/20 focus-visible:border-ink focus-visible:outline-none disabled:bg-soft disabled:text-muted"
    >
      {trigger}
      <IconChevronDown className="size-4 shrink-0 text-muted" />
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align="start"
        sideOffset={4}
        className="z-50 max-h-72 w-(--radix-dropdown-menu-trigger-width) min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg"
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
);

const item =
  "flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[highlighted]:bg-soft";

const placeholderText = (text: string) => (
  <span className="truncate text-muted">{text}</span>
);

// Holds the value for the form's own `required` check.
const RequiredValue = ({ value }: { value: string }) => (
  <input
    tabIndex={-1}
    aria-hidden
    required
    value={value}
    onChange={() => {}}
    className="pointer-events-none absolute inset-x-0 bottom-0 h-px opacity-0"
  />
);

export const Picker = ({
  value,
  onChange,
  options,
  placeholder = "Select",
  required,
  disabled,
  "aria-label": ariaLabel,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: PickerOption[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}) => {
  const selected = options.find((option) => option.value === value);

  return (
    <div className={cn("relative w-full", className)}>
      <Menu
        disabled={disabled}
        ariaLabel={ariaLabel}
        trigger={
          selected ? (
            <OptionLabel option={selected} />
          ) : (
            placeholderText(placeholder)
          )
        }
      >
        {options.length === 0 && (
          <p className="px-3 py-2 text-sm text-muted">Nothing to pick</p>
        )}
        {options.map((option) => (
          <DropdownMenu.Item
            key={option.value}
            disabled={option.disabled}
            onSelect={() => onChange(option.value)}
            className={item}
          >
            <OptionLabel option={option} />
            {option.value === value && <IconCheck className="size-4" />}
          </DropdownMenu.Item>
        ))}
      </Menu>
      {required && <RequiredValue value={value} />}
    </div>
  );
};

export const MultiPicker = ({
  value,
  onChange,
  options,
  placeholder = "Select",
  noun,
  "aria-label": ariaLabel,
}: {
  noun?: string;
  value: string[];
  onChange: (value: string[]) => void;
  options: PickerOption[];
  placeholder?: string;
  "aria-label"?: string;
}) => {
  const selected = options.filter((option) => value.includes(option.value));

  return (
    <Menu
      ariaLabel={ariaLabel}
      trigger={
        selected.length && noun ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex -space-x-1.5">
              {selected.map((option) => (
                <SmartImage
                  key={option.value}
                  url={option.icon}
                  className="size-5 ring-2 ring-surface"
                />
              ))}
            </span>
            {selected.length === 1
              ? selected[0].label
              : `${selected.length} ${noun}`}
          </span>
        ) : selected.length ? (
          <span className="flex min-w-0 items-center gap-3 overflow-hidden">
            {selected.map((option) => (
              <OptionLabel key={option.value} option={option} />
            ))}
          </span>
        ) : (
          placeholderText(placeholder)
        )
      }
    >
      {options.length === 0 && (
        <p className="px-3 py-2 text-sm text-muted">Nothing to pick</p>
      )}
      {options.map((option) => {
        const checked = value.includes(option.value);
        return (
          <DropdownMenu.CheckboxItem
            key={option.value}
            checked={checked}
            disabled={option.disabled && !checked}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() =>
              onChange(
                checked
                  ? value.filter((item) => item !== option.value)
                  : [...value, option.value],
              )
            }
            className={item}
          >
            <OptionLabel option={option} />
            {checked && <IconCheck className="size-4" />}
          </DropdownMenu.CheckboxItem>
        );
      })}
    </Menu>
  );
};
