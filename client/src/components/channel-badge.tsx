import { IconAiAgent, IconPaywall } from "@tabler/icons-react";
import { Badge } from "./ui/badge";

export const channelLabel = (channel: string) =>
  channel === "x402" ? "x402" : "Checkout";

export const ChannelBadge = ({ channel }: { channel: string }) => (
  <Badge variant={channel === "x402" ? "pending" : "warning"}>
    {channelLabel(channel)}
    {channel === "x402" ? (
      <IconAiAgent className="size-4" strokeWidth={1.5} />
    ) : (
      <IconPaywall className="size-4" strokeWidth={1.5} />
    )}
  </Badge>
);
