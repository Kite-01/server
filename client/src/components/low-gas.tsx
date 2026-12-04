import { useQuery } from "@tanstack/react-query";
import { IconGasStation } from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { overviewGasOptions } from "@/api/@tanstack/react-query.gen";
import type { OperatorGas } from "@/api/types.gen";
import { CopyButton } from "@/components/copy-button";
import { InfoTip } from "@/components/info-tip";
import { Badge } from "@/components/ui/badge";
import { formatTokenAmount, shortAddress } from "@/lib/format";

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
  <Badge variant="warning">
    <IconGasStation className="size-3.5" />
    Low gas
    <InfoTip>
      The operator has {amount(gas)} here, too little to settle more payments.
    </InfoTip>
  </Badge>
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

export const LowGasSummary = ({
  names,
}: {
  names: (caip2Id: string) => string;
}) => {
  const low = useLowGas();
  if (!low.length) return null;

  return (
    <div className="flex gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm">
      <IconGasStation className="mt-0.5 size-4.5 shrink-0 text-warning" />
      <p className="text-muted">
        <span className="font-medium text-ink">The operator is low on gas</span>{" "}
        on{" "}
        {low.map((gas, i) => (
          <span key={gas.chainId}>
            {i > 0 && (i === low.length - 1 ? " and " : ", ")}
            <Link to={`/chains/${gas.chainId}`} className="text-ink underline">
              {names(gas.caip2Id)}
            </Link>
          </span>
        ))}
        . Payments there won't settle until it's topped up.
      </p>
    </div>
  );
};
