import {
  IconAppWindow,
  IconChevronDown,
  IconEye,
  IconPencil,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Collapsible } from "radix-ui";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  appsDeleteMutation,
  appsListOptions,
  appsUpdateMutation,
  appsCreateMutation,
  chainsListFullOptions,
  overviewInfoOptions,
  tokensListPayoutsOptions,
} from "@/api/@tanstack/react-query.gen";
import {
  appsAllowX402Chain,
  appsDisallowX402Chain,
  appsSetX402,
} from "@/api/sdk.gen";
import type { App, ChainWithConfig } from "@/api/types.gen";
import { useQueryClient } from "@tanstack/react-query";
import { Switch } from "@/components/ui/switch";
import { ChainName, useSupportedChains } from "./chains";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DataTable } from "@/components/data-table";
import { Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { formatDate } from "@/lib/format";
import { useMutate } from "@/lib/queries";
import SmartImage from "@/components/smart-image";
import None from "@/components/none";
import { Badge } from "@/components/ui/badge";

// Why x402 can't run on a chain whatever the app's settings, or null
const chainX402Note = (chain: ChainWithConfig) => {
  if (!chain.config) return "Not configured yet";
  if (chain.status !== "Live") return chain.status;
  if (!chain.config.x402Enabled) return "x402 is off on this chain";
  return null;
};

const X402Access = ({
  enabled,
  allowed,
  onChange,
}: {
  enabled: boolean;
  allowed: string[];
  onChange: (value: { enabled: boolean; allowed: string[] }) => void;
}) => {
  const chains = useQuery(chainsListFullOptions());
  const supported = useSupportedChains();

  return (
    <div className="space-y-3">
      <label className="flex items-center gap-3 text-sm">
        <Switch
          checked={enabled}
          onCheckedChange={(value) => onChange({ enabled: value, allowed })}
          aria-label="Let this app use x402"
        />
        {enabled ? "This app may use x402" : "x402 is off for this app"}
      </label>
      <div className="space-y-1.5">
        <p className="text-xs text-muted">
          Chains the app may accept x402 on. The app turns x402 on for each one
          itself.
        </p>
        <div className="divide-y divide-line rounded-lg border border-line">
          {(chains.data ?? []).map((chain) => {
            const note = chainX402Note(chain);
            const checked = allowed.includes(chain.id);

            return (
              <label
                key={chain.id}
                className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-ink"
                    checked={checked}
                    onChange={() =>
                      onChange({
                        enabled,
                        allowed: checked
                          ? allowed.filter((id) => id !== chain.id)
                          : [...allowed, chain.id],
                      })
                    }
                  />
                  <ChainName
                    caip2Id={chain.caip2Id}
                    supported={supported.data}
                  />
                </span>
                {note && <span className="text-xs text-muted">{note}</span>}
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const AppForm = ({ app, onClose }: { app?: App; onClose: () => void }) => {
  const queryClient = useQueryClient();
  const info = useQuery(overviewInfoOptions());
  const [x402, setX402] = useState({
    enabled: app?.x402Enabled ?? false,
    allowed: app?.x402Chains ?? [],
  });
  const [values, setValues] = useState({
    name: app?.name ?? "",
    icon: app?.icon ?? "",
    websiteUrl: app?.websiteUrl ?? "",
    termsOfServiceUrl: app?.termsOfServiceUrl ?? "",
    privacyPolicyUrl: app?.privacyPolicyUrl ?? "",
    payoutAsset: app?.payoutAsset ?? "",
    payoutAddress: app?.payoutAddress ?? "",
    payoutMinAmount: app?.payoutMinAmount
      ? String(Number(app.payoutMinAmount))
      : "",
  });
  const payoutTokens = useQuery(tokensListPayoutsOptions());
  const tokens = [...(payoutTokens.data?.data ?? [])].sort(
    (a, b) =>
      a.blockchain.localeCompare(b.blockchain) ||
      a.symbol.localeCompare(b.symbol),
  );
  const tokensByChain = Object.entries(
    tokens.reduce<Record<string, typeof tokens>>((groups, token) => {
      (groups[token.blockchain] ??= []).push(token);
      return groups;
    }, {}),
  );

  // the root-only x402 switches go through their own endpoints
  const saveX402 = async (saved: App) => {
    try {
      if (saved.x402Enabled !== x402.enabled) {
        await appsSetX402({
          path: { appId: saved.id },
          body: { enabled: x402.enabled },
        });
      }
      for (const chainId of x402.allowed) {
        if (!saved.x402Chains.includes(chainId)) {
          await appsAllowX402Chain({ path: { appId: saved.id, chainId } });
        }
      }
      for (const chainId of saved.x402Chains) {
        if (!x402.allowed.includes(chainId)) {
          await appsDisallowX402Chain({ path: { appId: saved.id, chainId } });
        }
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not save x402 access",
      );
    }

    void queryClient.invalidateQueries();
    onClose();
  };

  const create = useMutate(appsCreateMutation(), {
    success: "App created",
    onSuccess: saveX402,
  });

  const update = useMutate(appsUpdateMutation(), {
    success: "App updated",
    onSuccess: saveX402,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const nullable = (value: string) => value.trim() || null;

    const body = {
      name: values.name.trim(),
      icon: nullable(values.icon),
      websiteUrl: nullable(values.websiteUrl),
      termsOfServiceUrl: nullable(values.termsOfServiceUrl),
      privacyPolicyUrl: nullable(values.privacyPolicyUrl),
      payoutAsset: nullable(values.payoutAsset),
      payoutAddress: nullable(values.payoutAddress),
      payoutMinAmount: nullable(values.payoutMinAmount),
    };

    if (app) update.mutate({ body, headers: { "x-kite-app-id": app.id } });
    else create.mutate({ body });
  };

  const set =
    (key: keyof typeof values) => (event: { target: { value: string } }) =>
      setValues({ ...values, [key]: event.target.value });

  return (
    <form className="space-y-4" onSubmit={submit}>
      <Field label="Name">
        <Input required value={values.name} onChange={set("name")} />
      </Field>
      <Field label="Icon URL">
        <Input type="url" value={values.icon} onChange={set("icon")} />
      </Field>
      <Field label="Website">
        <Input
          type="url"
          value={values.websiteUrl}
          onChange={set("websiteUrl")}
        />
      </Field>
      <Field label="Terms of service URL">
        <Input
          type="url"
          value={values.termsOfServiceUrl}
          onChange={set("termsOfServiceUrl")}
        />
      </Field>
      <Field label="Privacy policy URL">
        <Input
          type="url"
          value={values.privacyPolicyUrl}
          onChange={set("privacyPolicyUrl")}
        />
      </Field>
      <Collapsible.Root
        defaultOpen={
          !!(app?.payoutAsset || app?.payoutAddress || app?.payoutMinAmount)
        }
        className="rounded-lg border border-line"
      >
        <Collapsible.Trigger className="group flex w-full items-center justify-between px-3 py-2.5 text-sm font-medium text-ink">
          Additional information
          <IconChevronDown className="size-4 text-muted transition-transform group-data-[state=open]:rotate-180" />
        </Collapsible.Trigger>
        <Collapsible.Content className="space-y-4 border-t border-line p-3">
          <Field
            label="Payout token (optional)"
            hint="Payments are converted to this token through NEAR Intents and sent to the payout address. Where there's no route, they settle to the app's address on the paying chain."
          >
            <Select value={values.payoutAsset} onChange={set("payoutAsset")}>
              <option value="">None</option>
              {values.payoutAsset &&
                !tokens.some(
                  (token) => token.assetId === values.payoutAsset,
                ) && (
                  <option value={values.payoutAsset}>
                    {values.payoutAsset}
                  </option>
                )}
              {tokensByChain.map(([blockchain, items]) => (
                <optgroup key={blockchain} label={blockchain}>
                  {items.map((token) => (
                    <option key={token.assetId} value={token.assetId}>
                      {token.symbol}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </Field>
          <Field
            label="Payout address"
            hint="An address on the payout token's chain."
          >
            <Input
              value={values.payoutAddress}
              onChange={set("payoutAddress")}
            />
          </Field>
          <Field
            label="Minimum to pay out (USD)"
            hint="Smaller payments settle to the app's address on the chain they were paid on."
          >
            <Input
              inputMode="decimal"
              pattern="[0-9]+(\.[0-9]{1,6})?"
              placeholder={
                info.data ? `${info.data.payoutMinUsd} (Kite's floor)` : ""
              }
              value={values.payoutMinAmount}
              onChange={set("payoutMinAmount")}
            />
          </Field>
        </Collapsible.Content>
      </Collapsible.Root>
      <Collapsible.Root
        defaultOpen={!!app?.x402Enabled}
        className="rounded-lg border border-line"
      >
        <Collapsible.Trigger className="group flex w-full items-center justify-between px-3 py-2.5 text-sm font-medium text-ink">
          x402
          <IconChevronDown className="size-4 text-muted transition-transform group-data-[state=open]:rotate-180" />
        </Collapsible.Trigger>
        <Collapsible.Content className="border-t border-line p-3">
          <X402Access
            enabled={x402.enabled}
            allowed={x402.allowed}
            onChange={setX402}
          />
        </Collapsible.Content>
      </Collapsible.Root>
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={create.isPending || update.isPending || !values.name.trim()}
        >
          {app ? "Save" : "Create app"}
        </Button>
      </div>
    </form>
  );
};

export const Apps = () => {
  const navigate = useNavigate();
  const [editing, setEditing] = useState<App | "new" | null>(null);
  const [deleting, setDeleting] = useState<App | null>(null);

  const remove = useMutate(appsDeleteMutation(), {
    success: "App deleted",
    onSuccess: () => setDeleting(null),
  });

  return (
    <>
      <PageHeader title="Apps" />

      <DataTable
        exportName="apps"
        options={(query) => appsListOptions({ query })}
        rowKey={(row) => row.id}
        searchPlaceholder="Search apps"
        empty={{
          icon: IconAppWindow,
          title: "No apps yet",
          description:
            "Create an app for each product or business taking payments.",
        }}
        toolbar={
          <Button onClick={() => setEditing("new")}>
            <IconPlus className="size-4" />
            New app
          </Button>
        }
        onRowClick={(row) => navigate(`/apps/${row.id}`)}
        columns={[
          {
            header: "App",
            cell: (row) => (
              <div className="flex items-center gap-3 w-max">
                <SmartImage url={row.icon} />
                <span className="font-medium">{row.name}</span>
              </div>
            ),
          },
          { header: "Website", cell: (row) => row.websiteUrl ?? <None /> },
          {
            header: "Uses Near Intents?",
            cell: (row) =>
              !!row.payoutAddress && !!row.payoutAsset ? (
                <Badge variant={"success"} className="text-[11px] py-0.75">
                  Yes
                </Badge>
              ) : (
                <Badge className="text-[11px] py-0.75" variant={"pending"}>
                  No
                </Badge>
              ),
          },
          {
            header: "x402",
            exportValue: (row) =>
              row.x402Enabled ? `${row.x402Chains.length} chains` : "Off",
            cell: (row) =>
              row.x402Enabled ? (
                <Badge variant="pending" className="text-[11px] py-0.75">
                  {row.x402Chains.length}{" "}
                  {row.x402Chains.length === 1 ? "chain" : "chains"}
                </Badge>
              ) : (
                <None />
              ),
          },
          { header: "Created", cell: (row) => formatDate(row.createdAt) },
          {
            header: "",
            className: "w-12 text-right",
            cell: (row) => (
              <div onClick={(event) => event.stopPropagation()}>
                <RowActions
                  actions={[
                    {
                      label: "View app",
                      icon: <IconEye className="size-4" />,
                      onSelect: () => navigate(`/apps/${row.id}`),
                    },
                    {
                      label: "Edit",
                      icon: <IconPencil className="size-4" />,
                      onSelect: () => setEditing(row),
                    },
                    {
                      label: "Delete",
                      icon: <IconTrash className="size-4" />,
                      danger: true,
                      onSelect: () => setDeleting(row),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing === "new" ? "New app" : "Edit app"}
      >
        {editing !== null && (
          <AppForm
            app={editing === "new" ? undefined : editing}
            onClose={() => setEditing(null)}
          />
        )}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete app"
        description={`${deleting?.name} will stop working. Its API keys are rejected from now on.`}
        confirmLabel="Delete app"
        pending={remove.isPending}
        onConfirm={() =>
          deleting &&
          remove.mutate({ headers: { "x-kite-app-id": deleting.id } })
        }
      />
    </>
  );
};
