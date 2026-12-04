import { type Icon, IconChevronDown } from "@tabler/icons-react";
import { Collapsible } from "radix-ui";
import { useState, type ReactNode } from "react";
import { InfoTip } from "./info-tip";
import { Switch } from "./ui/switch";

// A title with one rule under it. With `checked`, a switch takes the
// chevron's place and the content shows only while it's on.
export const Section = ({
  title,
  hint,
  checked,
  onCheckedChange,
  defaultOpen = true,
  closedAside,
  children,
  TitleIcon,
}: {
  closedAside?: ReactNode;
  title: string;
  TitleIcon?: Icon;
  hint?: ReactNode;
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  defaultOpen?: boolean;
  children: ReactNode;
}) => {
  const toggled = onCheckedChange !== undefined;
  const [open, setOpen] = useState(defaultOpen);

  return (
    <Collapsible.Root
      {...(toggled ? { open: !!checked } : { open, onOpenChange: setOpen })}
      className="space-y-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line pb-2.5">
        <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
          {TitleIcon ? (
            <TitleIcon className="size-4" strokeWidth={1.5} />
          ) : null}
          {title}
          {hint && <InfoTip>{hint}</InfoTip>}
        </span>
        {toggled ? (
          <Switch
            checked={!!checked}
            onCheckedChange={onCheckedChange}
            aria-label={title}
          />
        ) : (
          <span className="flex items-center gap-3">
            {!open && closedAside}
            <Collapsible.Trigger
              className="group rounded-md p-1 text-muted hover:text-ink"
              aria-label={title}
            >
              <IconChevronDown className="size-4 transition-transform group-data-[state=open]:rotate-180" />
            </Collapsible.Trigger>
          </span>
        )}
      </div>
      <Collapsible.Content className="space-y-4">
        {children}
      </Collapsible.Content>
    </Collapsible.Root>
  );
};
