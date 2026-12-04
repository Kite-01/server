export const channelLabel = (channel: string) =>
  channel === "x402" ? "x402" : "Checkout";

export const ChannelBadge = ({ channel }: { channel: string }) => (
  <span>{channelLabel(channel)}</span>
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
  return <span>{list ? list.map(channelLabel).join(", ") : "All"}</span>;
};
