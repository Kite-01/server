import { useQuery } from "@tanstack/react-query";
import {
  IconBlocks,
  IconInfoCircle,
  IconPlus,
  IconSettings,
  IconTrash,
} from "@tabler/icons-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  chainsDeleteMutation,
  chainsListFullOptions,
  chainsListSupportedOptions,
  chainsUpdateMutation,
  chainsCreateMutation,
} from "@/api/@tanstack/react-query.gen";
import type { ChainWithConfig, SupportedChain } from "@/api/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { SimpleTable } from "@/components/simple-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Picker } from "@/components/ui/picker";
import { Switch } from "@/components/ui/switch";
import { useMutate } from "@/lib/queries";
import None from "@/components/none";
import SmartImage from "@/components/smart-image";
import { LowGasBadge, useLowGas } from "@/components/low-gas";

export const useSupportedChains = () => useQuery(chainsListSupportedOptions());

type CustomSupportedChains = (Pick<
  SupportedChain,
  "name" | "icon" | "caip2Id"
> & { beta?: boolean })[];

export const chainIcon = (caip2Id: string, supported?: CustomSupportedChains) =>
  supported?.find((chain) => chain.caip2Id === caip2Id)?.icon;

export const chainName = (caip2Id: string, supported?: CustomSupportedChains) =>
  supported?.find((chain) => chain.caip2Id === caip2Id)?.name ?? caip2Id;

const isBeta = (caip2Id: string, supported?: CustomSupportedChains) =>
  !!supported?.find((chain) => chain.caip2Id === caip2Id)?.beta;

export const BetaBadge = () => (
  <Badge variant="pending" className="text-[10px] px-2 py-0.5">
    Beta
  </Badge>
);

/** A chain as a picker option, with its icon and Beta badge. */
export const chainOption = (
  value: string,
  caip2Id: string,
  supported?: CustomSupportedChains,
) => ({
  value,
  label: chainName(caip2Id, supported),
  icon: chainIcon(caip2Id, supported),
  extra: isBeta(caip2Id, supported) && <BetaBadge />,
});

export const ChainName = ({
  caip2Id,
  supported,
  icon,
}: {
  caip2Id: string;
  supported?: CustomSupportedChains;
  icon?: string | null;
}) => (
  <span className="flex w-max items-center gap-1.75">
    <SmartImage
      src={icon ?? chainIcon(caip2Id, supported)}
      className="size-7"
    />
    <span className="inline-flex items-center gap-1.5">
      {chainName(caip2Id, supported)}
      {isBeta(caip2Id, supported) && <BetaBadge />}
    </span>
  </span>
);

export const Chains = () => {
  const navigate = useNavigate();
  const chains = useQuery(chainsListFullOptions());
  const supported = useSupportedChains();
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState("");
  const [deleting, setDeleting] = useState<ChainWithConfig | null>(null);
  const lowGas = useLowGas();

  const create = useMutate(chainsCreateMutation(), {
    success: "Chain added",
    onSuccess: (chain) => {
      setAdding(false);
      navigate(`/chains/${chain.id}`);
    },
  });

  const toggle = useMutate(chainsUpdateMutation());

  const remove = useMutate(chainsDeleteMutation(), {
    success: "Chain removed",
    onSuccess: () => setDeleting(null),
  });

  const taken = new Set(chains.data?.map((chain) => chain.caip2Id));
  const available = supported.data?.filter(
    (chain) => !taken.has(chain.caip2Id),
  );

  return (
    <>
      <PageHeader title="Chains" />

      <SimpleTable
        exportName="chains"
        rows={chains.data}
        loading={chains.isLoading}
        error={chains.error}
        rowKey={(row) => row.id}
        searchPlaceholder="Search chains"
        searchText={(row) =>
          `${chainName(row.caip2Id, supported.data)} ${row.caip2Id}`
        }
        empty={{
          icon: IconBlocks,
          title: "No chains yet",
          description:
            "Add a network payments can settle on, then configure it.",
        }}
        toolbar={
          <Button
            onClick={() => {
              setSelected(available?.[0]?.caip2Id ?? "");
              setAdding(true);
            }}
          >
            <IconPlus className="size-4" />
            Add chain
          </Button>
        }
        columns={[
          {
            header: "Chain",
            cell: (row) => (
              <p className="font-medium">
                <ChainName
                  caip2Id={row.caip2Id}
                  supported={supported.data}
                  icon={row.icon}
                />
              </p>
            ),
          },
          {
            header: "Status",
            exportValue: (row) => (row.config ? row.status : "Unconfigured"),
            cell: (row) => {
              const gas = lowGas.find((item) => item.chainId === row.id);
              return !row.config ? (
                <Badge variant="warning">Needs configuration</Badge>
              ) : (
                <span className="flex w-max items-center gap-1.5">
                  <Badge variant={row.status === "Live" ? "success" : "danger"}>
                    {row.status === "Live" ? "Active" : "Inactive"}
                  </Badge>
                  {gas && <LowGasBadge gas={gas} />}
                </span>
              );
            },
          },
          {
            header: "CCTP payout",
            exportValue: (row) => (row.CCTPPayout ? "Yes" : "No"),
            cell: (row) => (row.CCTPPayout ? "Yes" : "No"),
          },
          {
            header: "Supports x402",
            exportValue: (row) => (row.config?.x402Enabled ? "Yes" : "No"),
            cell: (row) => (row.config?.x402Enabled ? "Yes" : "No"),
          },
          {
            header: "Settlement token",
            cell: (row) => row.config?.settlementToken.symbol ?? <None />,
          },
          {
            header: "Active",
            exportValue: (row) => (row.isActive ? "Yes" : "No"),
            cell: (row) => (
              <Switch
                checked={row.isActive}
                disabled={toggle.isPending}
                onCheckedChange={(isActive) =>
                  toggle.mutate({ path: { id: row.id }, body: { isActive } })
                }
                aria-label="Active"
              />
            ),
          },
          {
            header: "",
            className: "w-12 text-right",
            cell: (row) => (
              <RowActions
                actions={[
                  {
                    label: "Manage",
                    icon: <IconSettings className="size-4" />,
                    onSelect: () => navigate(`/chains/${row.id}`),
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

      <Dialog open={adding} onOpenChange={setAdding} title="Add chain">
        <div className="space-y-4">
          <Field label="Network">
            <Picker
              placeholder="Select a network"
              value={selected}
              onChange={setSelected}
              options={(available ?? []).map((chain) => ({
                value: chain.caip2Id,
                label: chain.name,
                icon: chain.icon,
                extra: chain.beta && <BetaBadge />,
              }))}
            />
          </Field>

          {available?.length === 0 && (
            <p className="text-xs flex items-center gap-0.5 text-muted">
              <IconInfoCircle className="size-4" strokeWidth={1.5} />
              <span>Every supported network has been added</span>
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button
              disabled={!selected || create.isPending}
              onClick={() => create.mutate({ body: { caip2Id: selected } })}
            >
              Add chain
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Remove chain"
        description="New payments on this chain stop immediately. Existing transfers are kept."
        confirmLabel="Remove chain"
        pending={remove.isPending}
        onConfirm={() =>
          deleting && remove.mutate({ path: { id: deleting.id } })
        }
      />
    </>
  );
};
