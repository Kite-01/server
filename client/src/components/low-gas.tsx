import { useQuery } from "@tanstack/react-query";
import { IconGasStation, IconGasStationOff } from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { overviewGasOptions } from "@/api/@tanstack/react-query.gen";
import type { OperatorGas } from "@/api/types.gen";
import { CopyButton } from "@/components/copy-button";
import { formatTokenAmount, shortAddress } from "@/lib/format";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export const useLowGas = () => {
  const { data } = useQuery({
    ...overviewGasOptions(),
    refetchInterval: 60_000,
  });
  return data?.filter((gas) => gas.low) ?? [];
};

const amount = (gas: OperatorGas) =>
  `${formatTokenAmount(gas.balance ?? "0", gas.decimals)} ${gas.symbol}`;

export const LowGasBadge = ({ gas }: { gas: OperatorGas }) => (
  <div className="flex items-center gap-1.25">
    <Tooltip>
      <TooltipTrigger type="button">
        <IconGasStationOff
          className="size-5 text-blue-500 animate-pulse"
          strokeWidth={1.5}
        />
      </TooltipTrigger>
      <TooltipContent>
        The operator has {amount(gas)} here, too little to settle more payments.
      </TooltipContent>
    </Tooltip>
  </div>
);

export const LowGasNotice = ({
  gas,
  name,
}: {
  gas: OperatorGas;
  name: string;
}) => (
  <div className="flex max-w-2xl gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm">
    <IconGasStation className="mt-0.5 size-4.5 shrink-0 text-warning" />
    <div className="space-y-1">
      <p className="font-medium text-ink">
        The operator is low on gas on {name}
      </p>
      <p className="text-muted">
        It has {amount(gas)}
        {gas.caip2Id.startsWith("eip155:") && " and no gas sponsor"}, so
        settlements, refunds and payouts here fail until you send {gas.symbol}{" "}
        to{" "}
        <span className="inline-flex items-center font-mono text-ink">
          {shortAddress(gas.address)}
          <CopyButton value={gas.address} />
        </span>
        {gas.caip2Id.startsWith("eip155:") &&
          " or turn on a gas sponsor under Additional Configuration"}
        .
      </p>
    </div>
  </div>
);

export const LowGasSummary = () => {
  const low = useLowGas();
  if (!low.length) return null;

  return (
    <div className="flex gap-2 items-center rounded-xl border border-blue-300 bg-blue-50 p-4 text-sm">
      <div className="flex items-center shrink-0 text-blue-500 relative">
        <IconGasStationOff className="size-5.25" strokeWidth={1.5} />
      </div>

      <p className="text-muted">
        <span className="text-ink">Operator is low on gas</span> on{" "}
        <Link to="/chains/" className="text-ink underline underline-offset-2">
          {low.length.toLocaleString()} {low.length === 1 ? "chain" : "chains"}
        </Link>
      </p>
    </div>
  );
};
