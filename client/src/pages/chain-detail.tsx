import { useQuery } from "@tanstack/react-query";
import {
  IconAlertCircle,
  IconBlocks,
  IconCoins,
  IconDiscountCheck,
  IconPencil,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  chainsDeleteMutation,
  tokensDeleteMutation,
  chainsListFullOptions,
  kvListProvidersOptions,
  tokensListOptions,
  tokensUpdateMutation,
  chainsUpdateMutation,
  chainsConfigureMutation,
} from "@/api/@tanstack/react-query.gen";
import { tokensGetByAddress } from "@/api/sdk.gen";
import type {
  ChainConfig,
  ChainWithConfig,
  ProviderStatus,
  TokenWithChain,
} from "@/api/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { CopyButton } from "@/components/copy-button";
import { CheckboxGroup, Field, type CheckboxOption } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { SimpleTable } from "@/components/simple-table";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Picker } from "@/components/ui/picker";
import { InfoTip } from "@/components/info-tip";
import { Section } from "@/components/section";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { shortAddress } from "@/lib/format";
import { useMutate } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { ChainName, useSupportedChains } from "./chains";
import SmartImage from "@/components/smart-image";

type Provider = ChainConfig["gasSponsorProviders"][number];

// The providers able to act as `action`; those without their keys set can't
// be picked until they are added in Providers.
const providerOptions = (
  statuses: ProviderStatus[],
  action: ProviderStatus["action"],
): CheckboxOption<Provider>[] =>
  statuses
    .filter((status) => status.action === action)
    .map((status) => ({
      value: status.provider,
      label: status.provider,
      unavailable: status.configured ? undefined : <></>,
    }));

const configuredProviders = (
  statuses: ProviderStatus[],
  action: ProviderStatus["action"],
) =>
  statuses
    .filter((status) => status.action === action && status.configured)
    .map((status) => status.provider);

const ProviderRow = ({
  label,
  hint,
  options,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  options: CheckboxOption<Provider>[];
  value: Provider[];
  onChange: (value: Provider[]) => void;
}) => (
  <div className="flex flex-col md:flex-row flex-wrap md:items-center justify-between gap-2">
    <span className="flex items-center gap-1 text-xs font-medium text-muted">
      {label}
      <InfoTip>{hint}</InfoTip>
    </span>
    <CheckboxGroup options={options} value={value} onChange={onChange} />
  </div>
);

const ConfigurationForm = ({
  chain,
  tokens,
  providers,
}: {
  chain: ChainWithConfig;
  tokens: TokenWithChain[];
  providers: ProviderStatus[];
}) => {
  const config = chain.config;
  const stellar = chain.caip2Id.startsWith("stellar:");
  const gno = chain.caip2Id.startsWith("gno:");
  const evm = !stellar && !gno;
  const [values, setValues] = useState({
    rpcUrls: config?.rpcUrls?.length ? config.rpcUrls : [""],
    slippageBps: String(config?.slippageBps ?? 100),
    kiteFactoryAddress: config?.kiteFactoryAddress ?? "",
    settlementTokenId: config?.settlementTokenId ?? "",
    usdPeggedTokenId: config?.usdPeggedTokenId ?? "",
    maxGasPrice: config?.maxGasPrice ?? "",
    x402Enabled: config?.x402Enabled ?? false,
    // A new configuration starts with every provider that is ready.
    onchainNotifierProviders: !evm
      ? []
      : (config?.onchainNotifierProviders ??
        configuredProviders(providers, "OnchainNotifier")),
    gasSponsorProviders: !evm
      ? []
      : (config?.gasSponsorProviders ??
        configuredProviders(providers, "GasSponsor")),
  });

  useEffect(() => {
    if (!values.settlementTokenId && tokens[0]) {
      setValues((current) => ({
        ...current,
        settlementTokenId: tokens[0].id,
        usdPeggedTokenId: current.usdPeggedTokenId,
      }));
    }
  }, [tokens, values.settlementTokenId]);

  const save = useMutate(chainsConfigureMutation(), {
    success: "Configuration saved",
  });

  const set =
    (
      key: Exclude<
        keyof typeof values,
        | "x402Enabled"
        | "rpcUrls"
        | "onchainNotifierProviders"
        | "gasSponsorProviders"
      >,
    ) =>
    (event: { target: { value: string } }) =>
      setValues({ ...values, [key]: event.target.value });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const urls = values.rpcUrls.map((url) => url.trim()).filter(Boolean);

    save.mutate({
      path: { id: chain.id },
      body: {
        rpcUrls: urls.length ? urls : null,
        slippageBps: Number(values.slippageBps),
        kiteFactoryAddress: values.kiteFactoryAddress.trim(),
        settlementTokenId: values.settlementTokenId,
        usdPeggedTokenId: values.usdPeggedTokenId || null,
        maxGasPrice: values.maxGasPrice.trim() || null,
        onchainNotifierProviders: values.onchainNotifierProviders,
        gasSponsorProviders: values.gasSponsorProviders,
        x402Enabled: values.x402Enabled,
      },
    });
  };

  const tokenOptions = tokens.map((token) => ({
    value: token.id,
    label: token.symbol,
    icon: token.icon,
  }));
  const setUrl = (index: number, url: string) =>
    setValues({
      ...values,
      rpcUrls: values.rpcUrls.map((item, i) => (i === index ? url : item)),
    });

  return (
    <Card className="max-w-2xl p-6">
      <form className="space-y-5" onSubmit={submit}>
        <Field
          label={gno ? "Kite realm" : "KiteFactory address"}
          hint={
            stellar
              ? "The factory's contract address (C…)."
              : gno
                ? "The realm's path, e.g. gno.land/r/g1…/kite. Gno transfers settle in the token paid, so only the settlement token is offered."
                : undefined
          }
        >
          <Input
            required
            value={values.kiteFactoryAddress}
            onChange={set("kiteFactoryAddress")}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Settlement token"
            hint="What payments are settled in. Add tokens in the Tokens tab first."
          >
            <Picker
              required
              placeholder="Select a token"
              value={values.settlementTokenId}
              onChange={(settlementTokenId) =>
                setValues({ ...values, settlementTokenId })
              }
              options={tokenOptions}
            />
          </Field>
          <Field
            label="USD-pegged token"
            hint="Used to value payments in USD. Leave empty to price the settlement token with CoinGecko instead."
          >
            <Picker
              placeholder="None"
              value={values.usdPeggedTokenId}
              onChange={(usdPeggedTokenId) =>
                setValues({ ...values, usdPeggedTokenId })
              }
              options={tokenOptions}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Slippage (basis points)"
            hint="100 = 1%. Between 0 and 9900."
          >
            <Input
              required
              type="number"
              min={0}
              max={9900}
              value={values.slippageBps}
              onChange={set("slippageBps")}
            />
          </Field>
          {evm && (
            <Field label="Max gas price in wei (optional)">
              <Input
                inputMode="numeric"
                value={values.maxGasPrice}
                onChange={set("maxGasPrice")}
              />
            </Field>
          )}
        </div>

        <div className="flex w-full items-center gap-2.5 justify-between text-sm text-ink mb-10">
          <label
            className="flex items-center gap-1.5 cursor-pointer"
            htmlFor="support-x402-payment"
          >
            Support x402 payments?
            <InfoTip>
              Kite pays the gas of every x402 payment, so turn it on only on
              chains you are willing to support.
            </InfoTip>
          </label>
          <Switch
            id="support-x402-payment"
            checked={values.x402Enabled}
            onCheckedChange={(x402Enabled) =>
              setValues({ ...values, x402Enabled })
            }
          />
        </div>

        <Section title="Additional Configuration">
          {evm && (
            <>
              <ProviderRow
                label="Deposit notifier"
                hint="Watch pay-in addresses and tell the server when deposits land."
                options={providerOptions(providers, "OnchainNotifier")}
                value={values.onchainNotifierProviders}
                onChange={(next) =>
                  setValues({ ...values, onchainNotifierProviders: next })
                }
              />

              <ProviderRow
                label="Gas sponsor"
                hint="Pay gas for the operator's settlement transactions."
                options={providerOptions(providers, "GasSponsor")}
                value={values.gasSponsorProviders}
                onChange={(next) =>
                  setValues({ ...values, gasSponsorProviders: next })
                }
              />

              <hr className="mb-6 border-line" />
            </>
          )}

          <Field
            label="RPC URLs"
            hint="Optional; public RPCs are used as a fallback."
          >
            <div className="space-y-2">
              {values.rpcUrls.map((url, index) => (
                <div key={index} className="flex gap-2">
                  <Input
                    type="url"
                    placeholder="https://"
                    value={url}
                    onChange={(event) => setUrl(index, event.target.value)}
                    aria-label={`RPC URL ${index + 1}`}
                  />
                  {index === values.rpcUrls.length - 1 ? (
                    <Button
                      variant="secondary"
                      size="icon"
                      className="size-9.5 shrink-0"
                      aria-label="Add RPC URL"
                      onClick={() => {
                        if (values.rpcUrls[values.rpcUrls.length - 1].trim()) {
                          setValues({
                            ...values,
                            rpcUrls: [...values.rpcUrls, ""],
                          });
                        }
                      }}
                    >
                      <IconPlus className="size-4" />
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      size="icon"
                      className="size-9.5 shrink-0"
                      aria-label="Remove RPC URL"
                      onClick={() =>
                        setValues({
                          ...values,
                          rpcUrls: values.rpcUrls.filter((_, i) => i !== index),
                        })
                      }
                    >
                      <IconTrash className="size-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Field>
        </Section>

        <div className="flex justify-end">
          <Button type="submit" disabled={save.isPending}>
            Save changes
          </Button>
        </div>
      </form>
    </Card>
  );
};

const IconForm = ({
  id,
  current,
  coingeckoId: currentCoingeckoId,
  chain,
  onClose,
}: {
  id: string;
  current?: string | null;
  coingeckoId?: string | null;
  chain?: boolean;
  onClose: () => void;
}) => {
  const [icon, setIcon] = useState(current ?? "");
  const [coingeckoId, setCoingeckoId] = useState(currentCoingeckoId ?? "");
  const options = {
    success: chain ? "Icon updated" : "Token updated",
    onSuccess: onClose,
  };
  const saveToken = useMutate(tokensUpdateMutation(), options);
  const saveChain = useMutate(chainsUpdateMutation(), options);
  const saving = (chain ? saveChain : saveToken).isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (chain) {
      saveChain.mutate({
        path: { id },
        body: { icon: icon.trim() || null },
      });
    } else {
      saveToken.mutate({
        path: { id },
        body: {
          icon: icon.trim() || null,
          coingeckoId: coingeckoId.trim() || null,
        },
      });
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <Field label="Icon URL">
        <Input
          type="url"
          value={icon}
          onChange={(event) => setIcon(event.target.value)}
        />
      </Field>
      {!chain && (
        <Field
          label="CoinGecko ID"
          hint="Prices this token in USD when the chain has no USD-pegged token"
        >
          <Input
            value={coingeckoId}
            onChange={(event) => setCoingeckoId(event.target.value)}
          />
        </Field>
      )}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          Save
        </Button>
      </div>
    </form>
  );
};

const supportsX402 = (token: TokenWithChain) =>
  token.chain.caip2Id.startsWith("stellar:") ||
  (token.chain.caip2Id.startsWith("gno:") && token.address === "ugnot") ||
  (token.supportsEIP3009 && !!token.version);

const TokensTab = ({
  chainId,
  tokens,
  loading,
}: {
  chainId: string;
  tokens: TokenWithChain[];
  loading: boolean;
}) => {
  const [address, setAddress] = useState("");
  const [deleting, setDeleting] = useState<TokenWithChain | null>(null);
  const [editing, setEditing] = useState<TokenWithChain | null>(null);

  const add = useMutate(
    {
      mutationFn: async (address: string) => {
        const { data } = await tokensGetByAddress({
          path: { chainId, address },
        });

        return data;
      },
    },
    { success: "Token added", onSuccess: () => setAddress("") },
  );

  const remove = useMutate(tokensDeleteMutation(), {
    success: "Token removed",
    onSuccess: () => setDeleting(null),
  });

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <form
          className="flex flex-col md:flex-row md:items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate(address.trim());
          }}
        >
          <div className="flex-1">
            <Field
              label="Add a token by contract address"
              hint="Its name, symbol and decimals are read from the chain."
            >
              <Input
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </Field>
          </div>
          <Button
            type="submit"
            className="h-9.5 px-5"
            disabled={add.isPending || !address.trim()}
          >
            Add token
          </Button>
        </form>
      </Card>

      <SimpleTable
        exportName="tokens"
        rows={tokens}
        loading={loading}
        rowKey={(row) => row.id}
        searchPlaceholder="Search tokens"
        searchText={(row) => `${row.symbol} ${row.name} ${row.address}`}
        empty={{
          icon: IconCoins,
          title: "No tokens on this chain yet",
          description:
            "Add the tokens customers pay with and settle in, by contract address.",
        }}
        columns={[
          {
            header: "Token",
            cell: (row) => (
              <div className="flex items-center gap-2 w-max">
                <SmartImage url={row.icon} />
                <div>
                  <p className="font-medium text-[13px]">{row.symbol}</p>
                  <p className="text-[10px] text-muted">{row.name}</p>
                </div>
              </div>
            ),
          },
          {
            header: "Address",
            exportValue: (row) => row.address,
            cell: (row) => (
              <span className="flex items-center">
                {shortAddress(row.address)}
                <CopyButton value={row.address} />
              </span>
            ),
          },
          { header: "Decimals", cell: (row) => row.decimals },
          {
            header: "Supports x402",
            cell: (row) => (supportsX402(row) ? "Yes" : "No"),
          },
          {
            header: "",
            className: "w-12 text-right",
            cell: (row) => (
              <RowActions
                actions={[
                  {
                    label: "Edit token",
                    icon: <IconPencil className="size-4" />,
                    onSelect: () => setEditing(row),
                  },
                  {
                    label: "Remove",
                    icon: <IconTrash className="size-4" />,
                    danger: true,
                    onSelect: () => setDeleting(row),
                  },
                ]}
              />
            ),
          },
        ]}
      />

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing ? `Edit ${editing.symbol}` : "Edit token"}
      >
        {editing && (
          <IconForm
            id={editing.id}
            current={editing.icon}
            coingeckoId={editing.coingeckoId}
            onClose={() => setEditing(null)}
          />
        )}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Remove token"
        description={`${deleting?.symbol} can no longer be selected. Tokens used by a configuration or a payment cannot be removed.`}
        confirmLabel="Remove token"
        pending={remove.isPending}
        onConfirm={() =>
          deleting && remove.mutate({ path: { id: deleting.id } })
        }
      />
    </div>
  );
};

const noPayoutText = {
  NoPayoutSet: "",
  NoCctpRoute:
    "CCTP doesn't run on this chain, so payments here settle locally.",
  SettlementTokenNotUsdc:
    "The settlement token isn't this chain's native USDC, so payments here settle locally.",
};

const CctpCard = ({ chain }: { chain: ChainWithConfig }) => {
  const reason = chain.cctp ? chain.noPayoutReason : "NoCctpRoute";

  return (
    <Card className="max-w-2xl space-y-3 p-6 py-4 text-sm">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 font-medium">
          CCTP status
          <InfoTip>
            Whether apps can be paid out in USDC on this chain, moved from other
            chains through Circle's Cross-Chain Transfer Protocol.{" "}
            <a
              href="https://developers.circle.com/cctp"
              target="_blank"
              rel="noreferrer"
              className="underline"
            >
              Learn more
            </a>
          </InfoTip>
        </span>

        <Badge
          variant={chain.CCTPPayout ? "success" : "danger"}
          className="pr-1.5 gap-0.75"
        >
          {chain.CCTPPayout ? (
            <>
              <span>Supported</span>
              <IconDiscountCheck strokeWidth={1.5} className="size-4" />
            </>
          ) : (
            <>
              <span>Not supported</span>
              <IconAlertCircle strokeWidth={1.5} className="size-4" />
            </>
          )}
        </Badge>
      </div>

      {reason && <p className="text-red-500">{noPayoutText[reason]}</p>}
    </Card>
  );
};

export const ChainDetail = () => {
  const { chainId } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"configuration" | "tokens">("configuration");
  const [confirming, setConfirming] = useState(false);
  const [editingIcon, setEditingIcon] = useState(false);

  const chains = useQuery(chainsListFullOptions());
  const providers = useQuery(kvListProvidersOptions());
  const supported = useSupportedChains();
  const tokens = useQuery(
    tokensListOptions({ query: { chainId, pageSize: 100 } }),
  );

  const remove = useMutate(chainsDeleteMutation(), {
    success: "Chain removed",
    onSuccess: () => navigate("/chains"),
  });

  const chain = chains.data?.find((row) => row.id === chainId);

  useEffect(() => {
    const name = supported.data?.find(
      (row) => row.caip2Id === chain?.caip2Id,
    )?.name;

    if (name) document.title = `${name} - Kite`;
  }, [chain, supported.data]);

  // Right after a chain is added, the cached list predates it until the
  // refetch lands.
  if (
    chains.isLoading ||
    providers.isLoading ||
    (!chain && chains.isFetching)
  ) {
    return (
      <div aria-busy="true" aria-label="Loading">
        <Skeleton className="mb-4 h-4 w-16 bg-line" />
        <div className="mb-6 space-y-2">
          <Skeleton className="h-6 w-44 bg-line" />
          <Skeleton className="h-3 w-24 bg-line" />
        </div>
        <Skeleton className="mb-6 h-9 w-52 rounded-lg bg-line" />
        <Card className="max-w-2xl space-y-5 p-6">
          {[0, 1, 2, 3].map((field) => (
            <div key={field} className="space-y-2">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-9 w-full rounded-lg" />
            </div>
          ))}
        </Card>
      </div>
    );
  }

  if (!chain) {
    return (
      <EmptyState
        icon={IconBlocks}
        title="Chain not found"
        description="It may have been removed."
        action={
          <Link to="/chains" className="text-sm font-medium text-brand">
            Back to chains
          </Link>
        }
      />
    );
  }

  return (
    <>
      <PageHeader
        title={
          <ChainName
            caip2Id={chain.caip2Id}
            supported={supported.data}
            icon={chain.icon}
          />
        }
        action={
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="h-9.25"
              onClick={() => setEditingIcon(true)}
            >
              <IconPencil className="size-4" />
              Edit icon
            </Button>
            <Button
              variant="danger"
              className="h-9.25"
              onClick={() => setConfirming(true)}
            >
              <IconTrash className="size-4" />
              Remove
            </Button>
          </div>
        }
      />

      <Dialog
        open={editingIcon}
        onOpenChange={setEditingIcon}
        title="Edit chain icon"
      >
        <IconForm
          id={chain.id}
          current={chain.icon}
          chain
          onClose={() => setEditingIcon(false)}
        />
      </Dialog>

      <div className="mb-6 flex w-fit gap-0.5 rounded-full bg-white p-1">
        {(["configuration", "tokens"] as const).map((item) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={cn(
              "rounded-full px-3.5 py-1.5 font-medium capitalize transition-colors text-sm",
              tab === item
                ? "bg-soft text-ink shadow-sm"
                : "text-muted hover:text-ink",
            )}
          >
            {item}
          </button>
        ))}
      </div>

      {tab === "configuration" ? (
        <div className="space-y-6">
          <CctpCard chain={chain} />
          <ConfigurationForm
            key={
              chain.id +
              (chain.config ? "configured" : "new") +
              (tokens.data?.total ?? 0)
            }
            chain={chain}
            tokens={tokens.data?.data ?? []}
            providers={providers.data ?? []}
          />
        </div>
      ) : (
        <TokensTab
          chainId={chain.id}
          tokens={tokens.data?.data ?? []}
          loading={tokens.isLoading}
        />
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Remove chain"
        description="New payments on this chain stop immediately. Existing transfers are kept."
        confirmLabel="Remove chain"
        pending={remove.isPending}
        onConfirm={() => remove.mutate({ path: { id: chain.id } })}
      />
    </>
  );
};
