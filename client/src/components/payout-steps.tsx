import {
  IconDiscountCheck,
  IconFileCheck,
  IconFlame,
  IconX,
  type Icon,
} from "@tabler/icons-react";
import { Fragment, useId } from "react";
import type { Payout } from "@/api/types.gen";
import { cn } from "@/lib/utils";
import { StatusBadge } from "./status-badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

type State = "done" | "current" | "upcoming" | "failed";

const steps: [string, Icon][] = [
  ["Burned", IconFlame],
  ["Attested", IconFileCheck],
  ["Delivered", IconDiscountCheck],
];

const reachedFor = (payout: Pick<Payout, "status" | "attested">) => {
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
      return { done: payout.attested ? 2 : 1, failed: true };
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
  current: "border-pending/20 bg-pending/10 text-ink",
  failed: "border-danger/20 bg-danger/10 text-danger",
  upcoming: "border-ink/30 text-muted",
};

const Arrow = ({ dashed, compact }: { dashed: boolean; compact?: boolean }) => {
  const id = `arrow${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      aria-hidden
      className={cn(
        "h-px shrink-0 overflow-visible",
        compact ? "w-5" : "min-w-4 flex-1",
        dashed ? "text-ink/25" : "text-ink/25",
      )}
    >
      <defs>
        <marker
          id={id}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="9"
          markerHeight="9"
          markerUnits="userSpaceOnUse"
          orient="auto"
        >
          <path
            d="M2 1.5 9 5 2 8.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </marker>
      </defs>
      <line
        x1="0"
        y1="50%"
        x2="100%"
        y2="50%"
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray={dashed ? "3 3" : undefined}
        markerEnd={`url(#${id})`}
      />
    </svg>
  );
};

export const PayoutSteps = ({
  payout,
  compact,
}: {
  payout: Pick<Payout, "status" | "attested">;
  compact?: boolean;
}) => {
  const { done, failed } = reachedFor(payout);

  return (
    <ol
      className={cn("flex items-center", compact ? "gap-1" : "gap-4")}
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
                  : "gap-1 px-2.5 py-1 text-xs pr-1.5",
                tone[state],
              )}
            >
              {!compact && label}
              <ShownIcon
                className={cn(
                  compact ? "size-3.5" : "size-4",
                  state === "current" && "animate-pulse",
                )}
                strokeWidth={1.75}
              />
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
};

const working = [
  "Burning through CCTP",
  "Waiting for Circle's attestation",
  "Minting on the payout chain",
];

export const PayoutInProgress = ({
  payout,
}: {
  payout: Pick<Payout, "status" | "attested">;
}) => {
  const { done, failed } = reachedFor(payout);
  if (failed || done >= steps.length) return null;
  const StepIcon = steps[done][1];

  return (
    <Tooltip>
      <TooltipTrigger
        type="button"
        aria-label={`Payout: ${working[done]}`}
        className="absolute -top-2 -right-2 flex size-5 items-center justify-center rounded-full bg-surface text-ink ring-1 ring-pending/40"
      >
        <StepIcon className="size-3 animate-pulse" strokeWidth={2} />
      </TooltipTrigger>
      <TooltipContent>Payout: {working[done]}</TooltipContent>
    </Tooltip>
  );
};

export const TransferStatusBadge = ({
  status,
  payout,
}: {
  status: string;
  payout: Pick<Payout, "status" | "attested"> | null;
}) => (
  <span className="relative inline-flex">
    <StatusBadge status={status} />
    {status === "Settled" && payout && <PayoutInProgress payout={payout} />}
  </span>
);
