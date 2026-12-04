import {
  IconChevronRight,
  IconCircleCheck,
  IconFlame,
  IconShieldCheck,
  IconX,
  type Icon,
} from "@tabler/icons-react";
import { Fragment } from "react";
import type { Payout } from "@/api/types.gen";
import { cn } from "@/lib/utils";

type State = "done" | "current" | "upcoming" | "failed";

const steps: [string, Icon][] = [
  ["Burned", IconFlame],
  ["Attested", IconShieldCheck],
  ["Delivered", IconCircleCheck],
];

// The attest job fails with only this message; any other failure is the mint.
export const NotAttested = "Circle hasn't attested the burn";

const reachedFor = (payout: Pick<Payout, "status" | "error">) => {
  switch (payout.status) {
    case "Pending":
      return { done: 0 };
    case "Burned":
      return { done: 1 };
    case "Attested":
      return { done: 2 };
    case "Delivered":
      return { done: 3 };
    case "Fallback":
      return { done: 0, failed: true };
    case "Failed":
      return { done: payout.error === NotAttested ? 1 : 2, failed: true };
  }
};

const stateOf = (index: number, done: number, failed?: boolean): State =>
  index < done
    ? "done"
    : index > done
      ? "upcoming"
      : failed
        ? "failed"
        : "current";

const tone: Record<State, string> = {
  done: "border-success/20 bg-success/10 text-success",
  current: "border-ink/20 bg-soft text-ink",
  failed: "border-danger/20 bg-danger/10 text-danger",
  upcoming: "border-line border-dashed text-muted",
};

const Arrow = ({ dashed, compact }: { dashed: boolean; compact?: boolean }) => (
  <span
    className={cn(
      "flex items-center text-muted",
      compact ? "w-5" : "min-w-4 flex-1",
    )}
  >
    <span
      className={cn(
        "h-0 flex-1 border-t-[1.5px]",
        dashed ? "border-dashed border-line" : "border-ink/40",
      )}
    />
    <IconChevronRight
      className={cn("-ml-1.5 size-3.5 shrink-0", !dashed && "text-ink/40")}
      strokeWidth={2}
    />
  </span>
);

export const PayoutSteps = ({
  payout,
  compact,
}: {
  payout: Pick<Payout, "status" | "error">;
  compact?: boolean;
}) => {
  const { done, failed } = reachedFor(payout);

  return (
    <ol
      className={cn("flex items-center", compact ? "gap-1" : "gap-1.5")}
      aria-label={`Payout ${payout.status}`}
    >
      {steps.map(([label, StepIcon], i) => {
        const state = stateOf(i, done, failed);
        const ShownIcon = state === "failed" ? IconX : StepIcon;
        return (
          <Fragment key={label}>
            {i > 0 && <Arrow compact={compact} dashed={state === "upcoming"} />}
            <li
              title={label}
              className={cn(
                "flex shrink-0 items-center rounded-full border",
                compact
                  ? "size-6 justify-center"
                  : "gap-1.5 px-2.5 py-1 text-xs",
                tone[state],
              )}
            >
              <ShownIcon
                className={cn(
                  compact ? "size-3.5" : "size-4",
                  state === "current" && "animate-pulse",
                )}
                strokeWidth={1.75}
              />
              {!compact && label}
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
};
