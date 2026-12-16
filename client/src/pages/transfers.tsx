import {
  IconArrowBackUp,
  IconArrowsExchange,
  IconCoins,
  IconArrowUpRight,
  IconExternalLink,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  chainsListFullOptions,
  transfersListOptions,
  transfersRecoverBalanceMutation,
  transfersRecoverMutation,
  transfersRefundMutation,
  transfersResolveMutation,
  transfersCreateMutation,
  transfersRetryPayoutMutation,
} from "@/api/@tanstack/react-query.gen";
import { transfersRecoverBalance } from "@/api/sdk.gen";
import type {
  Payout,
  SupportedChain,
  TransferListItem,
  TransferTimelineEntry,
} from "@/api/types.gen";
import { CopyButton } from "@/components/copy-button";
import SmartImage from "@/components/smart-image";
import { DataTable } from "@/components/data-table";
import { Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { ChannelBadge } from "@/components/channel-badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import {
  formatDateTime,
  formatToken,
  formatUsd,
  shortAddress,
  shortId,
  txUrl,
  addressUrl,
} from "@/lib/format";
import { useAppHeaders, useMutate } from "@/lib/queries";
import { ChainName, useSupportedChains } from "./chains";
import { Section } from "@/components/section";
import { PayoutSteps, TransferStatusBadge } from "@/components/payout-steps";
import None from "@/components/none";
import { InfoTip } from "@/components/info-tip";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Status = TransferListItem["status"];

const statuses: Status[] = [
  "AwaitingDeposit",
  "DepositReceived",
  "Processing",
  "x402Settled",
  "Settled",
  "Refunded",
  "Failed",
  "Cancelled",
];

export const NewTransferDialog = ({
  quoteId,
  onClose,
  onCreated,
}: {
  quoteId: string | null;
  onClose: () => void;
  onCreated: () => void;
}) => {
  const [quote, setQuote] = useState("");
  const [refundAddress, setRefundAddress] = useState("");

  const headers = useAppHeaders();
  const create = useMutate(transfersCreateMutation({ headers }), {
    success: "Transfer opened",
    onSuccess: onCreated,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate({
      body: {
        quoteId: (quoteId ?? quote).trim(),
        refundAddress: refundAddress.trim(),
      },
    });
  };

  return (
    <Dialog
      open={quoteId !== null}
      onOpenChange={(open) => !open && onClose()}
      title="Open transfer"
    >
      <form className="space-y-4" onSubmit={submit}>
        <Field label="Quote ID">
          <Input
            required
            readOnly={!!quoteId}
            value={quoteId || quote}
            onChange={(event) => setQuote(event.target.value)}
          />
        </Field>
        <Field
          label="Refund address"
          hint="Where funds go if the payment cannot be completed."
        >
          <Input
            required
            value={refundAddress}
            onChange={(event) => setRefundAddress(event.target.value)}
          />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={create.isPending || !refundAddress.trim()}
          >
            Open transfer
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

const Ref = ({
  item,
  supported,
}: {
  item: TransferTimelineEntry["refs"][number];
  supported?: SupportedChain[];
}) => {
  const chain = supported?.find((c) => c.caip2Id === item.caip2Id);
  const explorer = chain?.blockExplorer?.url;
  const intents = item.kind === "intents";
  const href = intents
    ? `https://explorer.near-intents.org/?search=${item.value}`
    : explorer &&
      (item.kind === "tx" ? txUrl : addressUrl)(explorer, item.value);
  const label = item.label ?? (item.kind === "tx" ? "Transaction" : "Address");

  return (
    <span className="inline-flex items-center rounded-full border border-line bg-surface text-xs">
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-1.5 py-1 pl-1 pr-1.5 hover:text-ink"
      >
        <SmartImage
          url={intents ? "/images/near-intents.png" : chain?.icon}
          className="size-4"
        />
        <span className="text-muted">{label}</span>
        <span className="font-mono">{shortAddress(item.value)}</span>
        {href && <IconArrowUpRight className="size-3.5 text-muted" />}
      </a>
      <CopyButton
        className="size-max border-l border-line rounded-none pl-1.5 pr-2 text-muted"
        value={item.value}
      />
    </span>
  );
};

const Hash = ({
  value,
  explorer,
  href = explorer && txUrl(explorer, value),
}: {
  value: string;
  explorer?: string;
  href?: string;
}) => (
  <span className="flex items-center gap-1 font-mono">
    {shortAddress(value)}
    <CopyButton className="size-max text-muted" value={value} />
    {href && (
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        aria-label="Open in explorer"
        className="text-muted"
      >
        <IconExternalLink className="size-4" />
      </a>
    )}
  </span>
);

const settlementNote = (
  transfer: TransferListItem,
  supportedChains?: SupportedChain[],
) => {
  const name = (caip2Id: string) =>
    supportedChains?.find((c) => c.caip2Id === caip2Id)?.name ?? caip2Id;
  const chain = name(transfer.quote.chain.caip2Id);

  if (transfer.settlement === "Payout") {
    return transfer.payout
      ? `Kite burns the USDC on ${chain} through Circle's CCTP and mints it to the app's payout address on ${name(transfer.payout.destinationCaip2Id)}.`
      : `Paid on the app's payout chain, so it settles straight to the payout address.`;
  }

  switch (transfer.settlementReason) {
    case "NoPayoutSet":
      return `The app has no payout chain, so it settles to the app's address on ${chain}.`;
    case "NoCctpRoute":
      return `Circle's CCTP doesn't reach ${chain}, so it settles to the app's address there instead of the payout chain.`;
    case "SettlementTokenNotUsdc":
      return `${chain} doesn't settle in native USDC, which CCTP needs, so it settles to the app's address there instead of the payout chain.`;
    default:
      return `Settles to the app's address on ${chain}.`;
  }
};

const PayoutPanel = ({
  transfer,
  payout,
  supportedChains,
}: {
  transfer: TransferListItem;
  payout: Payout;
  supportedChains?: SupportedChain[];
}) => {
  const retry = useMutate(transfersRetryPayoutMutation(), {
    success: "Retrying the payout",
  });

  const token = transfer.quote.targetToken;

  /* oxlint-disable react/jsx-key */
  const rows: [string, React.ReactNode][] = [
    [
      "Destination chain",
      <ChainName
        caip2Id={payout.destinationCaip2Id}
        supported={supportedChains}
      />,
    ],
    ["Destination address", <Hash value={payout.recipient} />],
    ...(payout.amount
      ? ([["Amount", formatToken(payout.amount, token)]] as [
          string,
          React.ReactNode,
        ][])
      : []),
    [
      "CCTP fee",
      Number(payout.maxFee) === 0 ? (
        <None />
      ) : (
        formatToken(payout.maxFee, token)
      ),
    ],
    ...(payout.burnHash
      ? ([
          [
            "Burn transaction",
            <Hash
              value={payout.burnHash}
              href={payout.burnExplorerUrl ?? undefined}
            />,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ...(payout.destinationHash
      ? ([
          [
            "Mint transaction",
            <Hash
              value={payout.destinationHash}
              href={payout.destinationExplorerUrl ?? undefined}
            />,
          ],
        ] as [string, React.ReactNode][])
      : []),
  ];
  /* oxlint-enable react/jsx-key */

  return (
    <Section title="Payout" defaultOpen={true}>
      <div className="py-4">
        <PayoutSteps payout={payout} />
      </div>
      <dl className="space-y-3.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-4">
            <dt className="text-muted">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>
      {payout.status === "Fallback" && (
        <p className="text-sm text-orange-500 flex items-center gap-1 w-full">
          <IconInfoCircle className="shrink-0 size-4" strokeWidth={1.5} />
          <span>
            The CCTP burn failed, so the payment settled to{" "}
            {shortAddress(transfer.settlementRecipient)}
          </span>
        </p>
      )}
      {payout.status === "Failed" && (
        <div className="flex items-center justify-between gap-4">
          <p className="text-sm text-danger">
            {payout.error ?? "Oops! This should not happen"}
          </p>
          <Button
            variant="secondary"
            disabled={retry.isPending}
            onClick={() => retry.mutate({ path: { id: transfer.id } })}
          >
            <span>Try again</span>
            <IconRefresh className="size-4 text-muted" strokeWidth={1.5} />
          </Button>
        </div>
      )}
    </Section>
  );
};

const Detail = ({
  transfer,
  explorer,
  supportedChains,
  onRefund,
  onRecover,
  onResolve,
}: {
  transfer: TransferListItem;
  explorer?: string;
  supportedChains?: SupportedChain[];
  onRefund: () => void;
  onRecover: () => void;
  onResolve: (action: "settle" | "refund") => void;
}) => {
  const { quote } = transfer;
  const headers = useAppHeaders();
  const held = transfer.status === "Failed" && !!transfer.x402SettledAt;
  const open = !["Settled", "Refunded"].includes(transfer.status) && !held;

  const payIn = useQuery({
    queryKey: ["transfer-pay-in", transfer.id],
    queryFn: async () => {
      const { data } = await transfersRecoverBalance({
        path: { id: transfer.id },
        body: { tokenAddress: quote.sourceToken.address },
        headers,
      });
      return BigInt(data.balance);
    },

    enabled: open,
  });

  const canRefund = open && (payIn.data ?? 0n) > 0n;
  const canRecover = !held;

  // Label/value pairs, keyed by label where they're rendered.
  /* oxlint-disable react/jsx-key */
  const rows: [string, React.ReactNode][] = [
    ["Channel", <ChannelBadge channel={quote.channel} />],
    [
      "Customer",
      quote.customer?.name ?? quote.customer?.externalId ?? <None />,
    ],
    ["Customer pays", formatToken(quote.sourceAmount, quote.sourceToken)],
    ["Value", formatUsd(quote.targetUsdAmount)],
    [
      "Chain",
      <ChainName
        caip2Id={transfer.quote.chain.caip2Id}
        supported={supportedChains}
      />,
    ],
    ["Status", <StatusBadge status={transfer.status} />],
    ["Reference", quote.reference ?? <None />],
    ["Payin address", <Hash value={transfer.payinAddress} />],
    ["Refund address", <Hash value={transfer.refundAddress} />],
    ["Settles to", <Hash value={transfer.settlementRecipient} />],
    [
      "Settlement",
      <span className="inline-flex items-center gap-1.5">
        {transfer.settlement}
        <InfoTip>{settlementNote(transfer, supportedChains)}</InfoTip>
      </span>,
    ],
    ...(transfer.settlementBlockchainHash
      ? ([
          [
            "Settlement transaction",
            <Hash
              value={transfer.settlementBlockchainHash}
              explorer={explorer}
            />,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ...(transfer.refundBlockchainHash
      ? ([
          [
            "Refund transaction",
            <Hash value={transfer.refundBlockchainHash} explorer={explorer} />,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ...(transfer.x402BlockchainHash
      ? ([
          [
            "x402 transaction",
            <Hash value={transfer.x402BlockchainHash} explorer={explorer} />,
          ],
        ] as [string, React.ReactNode][])
      : []),
    ["Created", formatDateTime(transfer.createdAt)],
    ["Quote expires", formatDateTime(quote.expiresAt)],
  ];
  /* oxlint-enable react/jsx-key */

  return (
    <div className="space-y-7">
      <dl className="space-y-3.5 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-4">
            <dt className="text-muted">{label}</dt>
            <dd className="text-right">{value}</dd>
          </div>
        ))}
      </dl>

      {transfer.payout && (
        <PayoutPanel
          transfer={transfer}
          payout={transfer.payout}
          supportedChains={supportedChains}
        />
      )}

      <div>
        <p className="mb-3 text-base font-medium font-display">Timeline</p>
        <ol className="space-y-4.5 border-l border-line pl-4 ml-1">
          {[...transfer.timeline]
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map((entry) => (
              <li key={entry.id} className="relative text-sm space-y-1">
                <span className="absolute -left-5.25 top-1.5 size-2 rounded-full bg-ink" />
                <p className="wrap-anywhere">{entry.description}</p>
                {entry.refs.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {entry.refs.map((item) => (
                      <Ref
                        key={item.kind + item.value}
                        item={item}
                        supported={supportedChains}
                      />
                    ))}
                  </div>
                )}
                <p className="text-xs text-muted">
                  {formatDateTime(entry.createdAt)}
                </p>
              </li>
            ))}
        </ol>
      </div>

      {held && (
        <div className="flex flex-col gap-2 pt-4">
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => onResolve("settle")}>
              Settle
              <IconRefresh className="size-4" />
            </Button>
            <Button variant="danger" onClick={() => onResolve("refund")}>
              Refund
              <IconArrowBackUp className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {!held && (canRefund || canRecover) && (
        <div className="flex justify-end gap-2 pt-4">
          {canRecover && (
            <Button variant="secondary" onClick={onRecover}>
              Recover
              <IconCoins className="size-4" />
            </Button>
          )}

          {canRefund && (
            <Button variant="danger" onClick={onRefund}>
              Refund
              <IconArrowBackUp className="size-4" />
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export const Transfers = () => {
  const headers = useAppHeaders();
  const [status, setStatus] = useState<Status | "">("");
  const location = useLocation();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<TransferListItem | null>(
    location.state?.transfer ?? null,
  );
  const close = () => {
    setSelected(null);
    if (location.state) navigate(".", { replace: true, state: null });
  };
  const [action, setAction] = useState<"refund" | "recover" | null>(null);
  const [resolveAction, setResolveAction] = useState<
    "settle" | "refund" | null
  >(null);
  const [tokenAddress, setTokenAddress] = useState("");
  const [destinationAddress, setDestinationAddress] = useState("");
  const [recoveryBalance, setRecoveryBalance] = useState<string | null>(null);
  const [useGasSponsor, setUseGasSponsor] = useState(true);
  const [opening, setOpening] = useState(false);
  const refund = useMutate(transfersRefundMutation({ headers }), {
    success: "Transfer refunded",
    onSuccess: () => {
      setAction(null);
      close();
    },
  });
  const resolve = useMutate(transfersResolveMutation({ headers }), {
    success: "Transfer resolved",
    onSuccess: () => {
      setResolveAction(null);
      close();
    },
  });
  const checkBalance = useMutate(transfersRecoverBalanceMutation({ headers }), {
    onSuccess: (result) => {
      if (BigInt(result.balance) <= 0n) {
        toast.error("There is no balance to recover");
      }

      setRecoveryBalance(result.balance);
    },
  });
  const recover = useMutate(transfersRecoverMutation({ headers }), {
    success: "Token recovery submitted",
    onSuccess: () => {
      setAction(null);
      close();
    },
  });
  const supported = useSupportedChains();
  const explorer = supported.data?.find(
    (chain) => chain.caip2Id === selected?.quote.chain.caip2Id,
  )?.blockExplorer?.url;
  const chains = useQuery(chainsListFullOptions());
  const noGasSponsor =
    chains.data?.find((chain) => chain.id === selected?.quote.chain.id)?.config
      ?.gasSponsorProviders.length === 0;

  return (
    <>
      <PageHeader title="Transfers" />

      <DataTable
        exportName="transfers"
        options={(query) =>
          transfersListOptions({
            query: { ...query, status: status || undefined },
            headers,
          })
        }
        rowKey={(row) => row.id}
        searchPlaceholder="Search by ID, address, reference or customer"
        empty={{
          icon: IconArrowsExchange,
          title: "No transfers yet",
          description: "A transfer opens when a customer pays a quote.",
        }}
        onRowClick={(row) => setSelected(row)}
        toolbar={
          <>
            <Select
              wrapperClassName="w-40"
              value={status}
              onChange={(event) => setStatus(event.target.value as Status | "")}
              aria-label="Status"
            >
              <option value="">All statuses</option>
              {statuses.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </Select>
            <Button onClick={() => setOpening(true)}>
              <IconPlus className="size-4" />
              Open transfer
            </Button>
          </>
        }
        columns={[
          {
            header: "ID",
            exportValue: (row) => row.id,
            cell: (row) => <p>#{shortId(row.id)}...</p>,
          },
          {
            header: "Status",
            exportValue: (row) => row.status,
            cell: (row) => (
              <TransferStatusBadge status={row.status} payout={row.payout} />
            ),
          },
          {
            header: "Chain",
            cell: (row) => (
              <ChainName
                caip2Id={row.quote.chain.caip2Id}
                supported={supported.data}
              />
            ),
          },
          {
            header: "Customer pays",
            cell: (row) =>
              formatToken(row.quote.sourceAmount, row.quote.sourceToken),
          },
          {
            header: "Value",
            cell: (row) => formatUsd(row.quote.targetUsdAmount),
          },
          {
            header: "Channel",
            exportValue: (row) => row.quote.channel,
            cell: (row) => <ChannelBadge channel={row.quote.channel} />,
          },
          { header: "Created", cell: (row) => formatDateTime(row.createdAt) },
        ]}
      />

      <Dialog
        open={selected !== null && action === null && resolveAction === null}
        onOpenChange={(open) =>
          !open && action === null && resolveAction === null && close()
        }
        title={selected ? `Transfer #${shortId(selected.id)}` : "Transfer"}
        className="max-w-xl"
      >
        {selected && (
          <Detail
            transfer={selected}
            explorer={explorer}
            supportedChains={supported.data}
            onRefund={() => {
              setUseGasSponsor(true);
              setAction("refund");
            }}
            onRecover={() => {
              setTokenAddress("");
              setDestinationAddress("");
              setRecoveryBalance(null);
              setUseGasSponsor(true);
              setAction("recover");
            }}
            onResolve={(next) => {
              setUseGasSponsor(true);
              setResolveAction(next);
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={resolveAction !== null}
        onOpenChange={(open) =>
          !open && !resolve.isPending && setResolveAction(null)
        }
        title={
          resolveAction === "settle"
            ? "Settle failed x402 transfer"
            : "Refund failed x402 transfer"
        }
        description={
          resolveAction === "settle"
            ? "Submit the settlement again so the payin funds go to the merchant."
            : "Send the payin funds to the transfer's refund address."
        }
        className="max-w-md"
      >
        {selected && resolveAction !== null && (
          <div className="space-y-5">
            {selected.quote.chain.isActive && (
              <label
                className={cn(
                  "flex items-center gap-2 text-sm font-display",
                  noGasSponsor && "text-muted",
                )}
              >
                <Switch
                  checked={!noGasSponsor && useGasSponsor}
                  disabled={noGasSponsor}
                  onCheckedChange={(checked) => setUseGasSponsor(checked)}
                />
                With Gas Sponsor?
              </label>
            )}

            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                disabled={resolve.isPending}
                onClick={() => setResolveAction(null)}
              >
                Cancel
              </Button>
              <Button
                variant={resolveAction === "settle" ? "default" : "danger"}
                disabled={resolve.isPending}
                onClick={() =>
                  resolve.mutate({
                    path: { id: selected.id },
                    body: {
                      action: resolveAction,
                      useGasSponsor:
                        !noGasSponsor &&
                        (!selected.quote.chain.isActive || useGasSponsor),
                    },
                  })
                }
              >
                {resolveAction === "settle" ? "Settle" : "Refund"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={action === "refund"}
        onOpenChange={(open) => !open && setAction(null)}
        title="Refund transfer"
        description="Send the payin funds to transfer's refund address"
        className="max-w-md"
      >
        {selected && (
          <div className="space-y-5">
            {selected.quote.chain.isActive && (
              <label
                className={cn(
                  "flex items-center gap-2 text-sm font-display",
                  noGasSponsor && "text-muted",
                )}
              >
                <Switch
                  checked={!noGasSponsor && useGasSponsor}
                  disabled={noGasSponsor}
                  onCheckedChange={(checked) => setUseGasSponsor(checked)}
                />
                With Gas Sponsor?
              </label>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setAction(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={refund.isPending}
                onClick={() =>
                  refund.mutate({
                    path: { id: selected.id },
                    body: {
                      useGasSponsor:
                        !noGasSponsor &&
                        (!selected.quote.chain.isActive || useGasSponsor),
                    },
                  })
                }
              >
                Refund
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={action === "recover"}
        onOpenChange={(open) => !open && setAction(null)}
        title="Recover token"
        description="Recover stray tokens sent to transfer's payin address"
        className="max-w-md"
      >
        {selected && (
          <div className="space-y-4">
            <Field
              label="Token address"
              hint="For native token use the zero address"
            >
              <Input
                required
                value={tokenAddress}
                onChange={(event) => {
                  setTokenAddress(event.target.value);
                  setRecoveryBalance(null);
                }}
              />
            </Field>

            {recoveryBalance !== null && BigInt(recoveryBalance) > 0n && (
              <>
                <Field
                  label="Destination address"
                  hint="Where token will be sent to"
                >
                  <Input
                    required
                    value={destinationAddress}
                    onChange={(event) =>
                      setDestinationAddress(event.target.value)
                    }
                  />
                </Field>

                {selected.quote.chain.isActive && (
                  <label
                    className={cn(
                      "flex items-center gap-2 text-sm font-display mt-5",
                      noGasSponsor && "text-muted",
                    )}
                  >
                    <Switch
                      checked={!noGasSponsor && useGasSponsor}
                      disabled={noGasSponsor}
                      onCheckedChange={(checked) => setUseGasSponsor(checked)}
                    />
                    With Gas Sponsor?
                  </label>
                )}
              </>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="secondary" onClick={() => setAction(null)}>
                Cancel
              </Button>
              <Button
                disabled={
                  recoveryBalance === null || BigInt(recoveryBalance) === 0n
                    ? !tokenAddress.trim() || checkBalance.isPending
                    : !destinationAddress.trim() || recover.isPending
                }
                onClick={() =>
                  recoveryBalance === null || BigInt(recoveryBalance) === 0n
                    ? checkBalance.mutate({
                        path: { id: selected.id },
                        body: { tokenAddress: tokenAddress.trim() },
                      })
                    : recover.mutate({
                        path: { id: selected.id },
                        body: {
                          tokenAddress: tokenAddress.trim(),
                          destinationAddress: destinationAddress.trim(),
                          useGasSponsor:
                            !noGasSponsor &&
                            (!selected.quote.chain.isActive || useGasSponsor),
                        },
                      })
                }
              >
                {recoveryBalance === null || BigInt(recoveryBalance) === 0n
                  ? "Check balance"
                  : "Recover"}
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <NewTransferDialog
        quoteId={opening ? "" : null}
        onClose={() => setOpening(false)}
        onCreated={() => setOpening(false)}
      />
    </>
  );
};
