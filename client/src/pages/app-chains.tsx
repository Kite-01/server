import { useQuery } from "@tanstack/react-query";
import { IconBlocks, IconPencil } from "@tabler/icons-react";
import { useState, type FormEvent } from "react";
import {
  appsGetOptions,
  appsListChainsOptions,
  appsRemoveChainMutation,
  appsSetChainMutation,
  appsUpdateChainMutation,
  chainsListOptions,
} from "@/api/@tanstack/react-query.gen";
import type { ConfiguredChain } from "@/api/types.gen";
import { CopyButton } from "@/components/copy-button";
import { Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { SimpleTable } from "@/components/simple-table";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { shortAddress } from "@/lib/format";
import { useAppHeaders, useMutate } from "@/lib/queries";
import None from "@/components/none";
import { ChainName, useSupportedChains } from "./chains";

const AddressForm = ({
  chain,
  address,
  onClose,
}: {
  chain: ConfiguredChain;
  address?: string;
  onClose: () => void;
}) => {
  const headers = useAppHeaders();
  const [value, setValue] = useState(address ?? "");
  const save = useMutate(appsSetChainMutation({ headers }), {
    success: "Address saved",
    onSuccess: onClose,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({
      path: { chainId: chain.id },
      body: { address: value.trim() },
    });
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <Field
        label="Address"
        hint={`Payments on ${chain.name} settle here when they aren't paid out, and NEAR Intents refunds come back here.`}
      >
        <Input
          required
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </Field>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || !value.trim()}>
          Save
        </Button>
      </div>
    </form>
  );
};

export const AppChains = () => {
  const headers = useAppHeaders();
  const chains = useQuery(chainsListOptions({ headers }));
  const accepted = useQuery(appsListChainsOptions({ headers }));
  const [editing, setEditing] = useState<ConfiguredChain | null>(null);
  const app = useQuery(appsGetOptions({ headers }));
  const remove = useMutate(appsRemoveChainMutation({ headers }), {
    success: "Payments turned off",
  });
  const setX402 = useMutate(appsUpdateChainMutation({ headers }), {
    success: "x402 updated",
  });

  const supported = useSupportedChains();
  const appChainOf = (chainId: string) =>
    accepted.data?.data.find((row) => row.chainId === chainId);
  const addressOf = (chainId: string) => appChainOf(chainId)?.address;

  // the same reasons the API gives when x402 can't be turned on
  const x402Blocked = (chain: ConfiguredChain) => {
    const row = appChainOf(chain.id);
    if (!row) return "Accept payments on this chain first";
    if (!app.data?.x402Enabled) return "x402 isn't enabled for this app";
    if (!row.x402Allowed) {
      return `This app isn't allowed to accept x402 on ${chain.name}`;
    }
    return null;
  };

  return (
    <>
      <PageHeader title="Chains" />

      <SimpleTable
        exportName="app-chains"
        rows={accepted.data ? chains.data?.data : undefined}
        loading={chains.isLoading || accepted.isLoading}
        error={chains.error ?? accepted.error}
        rowKey={(row) => row.id}
        searchPlaceholder="Search chains"
        searchText={(row) => `${row.name} ${row.caip2Id}`}
        empty={{
          icon: IconBlocks,
          title: "No chains yet",
          description: "Chains show up here once they are configured.",
        }}
        columns={[
          {
            header: "Chain",
            cell: (row) => (
              <p className="font-medium">
                <ChainName caip2Id={row.caip2Id} supported={supported.data} />
              </p>
            ),
          },
          {
            header: "Settlement token",
            cell: (row) => row.settlementToken.symbol,
          },
          {
            header: "Address",
            exportValue: (row) => addressOf(row.id) ?? "",
            cell: (row) => {
              const address = addressOf(row.id);
              return address ? (
                <span className="flex items-center">
                  {shortAddress(address)}
                  <CopyButton value={address} />
                </span>
              ) : (
                <None />
              );
            },
          },
          {
            header: "Accept payments",
            exportValue: (row) => (addressOf(row.id) ? "Yes" : "No"),
            cell: (row) => (
              <Switch
                checked={!!addressOf(row.id)}
                disabled={remove.isPending}
                onCheckedChange={(on) =>
                  on
                    ? setEditing(row)
                    : remove.mutate({ path: { chainId: row.id } })
                }
                aria-label="Accept payments"
              />
            ),
          },
          {
            header: "Accept x402",
            exportValue: (row) =>
              appChainOf(row.id)?.x402Enabled ? "Yes" : "No",
            cell: (row) => {
              const blocked = x402Blocked(row);
              const on = !!appChainOf(row.id)?.x402Enabled;
              const toggle = (
                <Switch
                  checked={on}
                  disabled={setX402.isPending || (!!blocked && !on)}
                  onCheckedChange={(x402Enabled) =>
                    setX402.mutate({
                      path: { chainId: row.id },
                      body: { x402Enabled },
                    })
                  }
                  aria-label="Accept x402"
                />
              );

              return blocked ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">{toggle}</span>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>{blocked}</p>
                  </TooltipContent>
                </Tooltip>
              ) : (
                toggle
              );
            },
          },
          {
            header: "",
            className: "w-12 text-right",
            cell: (row) =>
              addressOf(row.id) ? (
                <RowActions
                  actions={[
                    {
                      label: "Change address",
                      icon: <IconPencil className="size-4" />,
                      onSelect: () => setEditing(row),
                    },
                  ]}
                />
              ) : null,
          },
        ]}
      />

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing ? `Payments on ${editing.name}` : "Payments"}
      >
        {editing && (
          <AddressForm
            chain={editing}
            address={addressOf(editing.id)}
            onClose={() => setEditing(null)}
          />
        )}
      </Dialog>
    </>
  );
};
