import { IconInfoCircle } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export const InfoTip = ({ children }: { children: ReactNode }) => (
  <Tooltip>
    <TooltipTrigger type="button" className="text-muted hover:text-ink">
      <IconInfoCircle className="size-3.5" strokeWidth={1.5} />
    </TooltipTrigger>
    <TooltipContent>
      <div className="text-center">{children}</div>
    </TooltipContent>
  </Tooltip>
);
