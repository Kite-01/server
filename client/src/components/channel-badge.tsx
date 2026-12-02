import { Badge } from "@/components/ui/badge";

export const ChannelBadge = ({ channel }: { channel: string }) =>
  channel === "x402" ? (
    <Badge variant="pending">x402</Badge>
  ) : (
    <Badge>Checkout</Badge>
  );

/** The channels a fee condition applies to: every channel when it has none. */
export const feeChannels = (condition: Record<string, unknown>) => {
  const filter = condition.channel as
    { _eq?: string; _in?: string[] } | undefined;

  if (!filter) return null;
  return filter._in ?? (filter._eq ? [filter._eq] : null);
};

export const FeeChannels = ({
  condition,
}: {
  condition: Record<string, unknown>;
}) => {
  const list = feeChannels(condition);
  if (!list) return <span className="text-muted">All</span>;

  return (
    <div className="flex flex-wrap gap-1">
      {list.map((channel) => (
        <ChannelBadge key={channel} channel={channel} />
      ))}
    </div>
  );
};
