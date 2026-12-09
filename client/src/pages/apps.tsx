import {
  IconAiAgent,
  IconAlertTriangle,
  IconAppWindow,
  IconEye,
  IconPencil,
  IconPigMoney,
  IconPlus,
  IconRoute,
  IconTrash,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  appsDeleteMutation,
  appsListOptions,
  appsUpdateMutation,
  appsCreateMutation,
  appsListChainsOptions,
  appsIntentsChainsOptions,
  chainsListFullOptions,
  kvListProvidersOptions,
} from "@/api/@tanstack/react-query.gen";
import {
  appsAllowX402Chain,
  appsDisallowX402Chain,
  appsSetX402,
} from "@/api/sdk.gen";
import type { App } from "@/api/types.gen";
import { useQueryClient } from "@tanstack/react-query";
import { chainOption, useSupportedChains } from "./chains";
import { MultiPicker, Picker } from "@/components/ui/picker";
import { Section } from "@/components/section";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DataTable } from "@/components/data-table";
import { Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/lib/format";
import { useMutate } from "@/lib/queries";
import SmartImage from "@/components/smart-image";
import None from "@/components/none";
import { Badge } from "@/components/ui/badge";
import { isTestnet } from "@/components/testnet-banner";

const X402Chains = ({
  allowed,
  onChange,
}: {
  allowed: string[];
  onChange: (allowed: string[]) => void;
}) => {
  const chains = useQuery(chainsListFullOptions());
  const supported = useSupportedChains();

  return (
    <Field
      label="Allowed chains"
      hint="The chains this app may accept x402 on. The app turns it on for each one itself."
    >
      <MultiPicker
        placeholder="Select chains"
        noun="chains"
        options={(chains.data ?? [])
          .filter((chain) => chain.config && chain.status === "Live")
          .map((chain) => ({
            ...chainOption(chain.id, chain.caip2Id, supported.data),
            disabled: !chain.config?.x402Enabled,
          }))}
        value={allowed}
        onChange={onChange}
      />
    </Field>
  );
};

const PayoutFields = ({
  chainId,
  address,
  onChange,
}: {
  chainId: string;
  address: string;
  onChange: (value: { chainId: string; address: string }) => void;
}) => {
  const chains = useQuery(chainsListFullOptions());
  const supported = useSupportedChains();
  const payoutChains = (chains.data ?? []).filter(
    (chain) => chain.status === "Live" && chain.CCTPPayout,
  );

  return (
    <>
      <Field label="Chain">
        <Picker
          required
          placeholder="Select a chain"
          value={chainId}
          onChange={(value) => onChange({ chainId: value, address })}
          options={payoutChains.map((chain) =>
            chainOption(chain.id, chain.caip2Id, supported.data),
          )}
        />
      </Field>
      <Field label="Address">
        <Input
          required
          value={address}
          onChange={(event) =>
            onChange({ chainId, address: event.target.value })
          }
        />
      </Field>
    </>
  );
};

// the app's chains, with its payout chain first: that one skips the payout leg
const NearIntentsField = ({
  app,
  payoutChainId,
  value,
  onChange,
}: {
  app: App;
  payoutChainId: string;
  value: string;
  onChange: (chainId: string) => void;
}) => {
  const chains = useQuery(chainsListFullOptions());
  const accepted = useQuery(
    appsListChainsOptions({ headers: { "x-kite-app-id": app.id } }),
  );
  const providers = useQuery(kvListProvidersOptions());
  const delivers = useQuery({
    ...appsIntentsChainsOptions({ headers: { "x-kite-app-id": app.id } }),
    enabled: !isTestnet,
  });
  const supported = useSupportedChains();
  const keySet = providers.data?.some(
    (item) => item.provider === "NearIntents" && item.configured,
  );
  const options = (accepted.data?.data ?? [])
    .flatMap((item) => {
      const chain = chains.data?.find((c) => c.id === item.chainId);
      if (!chain) return [];
      const option = chainOption(chain.id, chain.caip2Id, supported.data);
      const off = delivers.data?.data.find(
        (row) => row.chainId === chain.id,
      )?.reason;
      const recommended = chain.id === payoutChainId && !off;
      return [
        {
          ...option,
          label: recommended ? `${option.label} (Recommended)` : option.label,
          disabled: !!off,
          rank: recommended ? 0 : off ? 2 : 1,
        },
      ];
    })
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));

  const picked = delivers.data?.data.find(
    (row) => row.chainId === value,
  )?.reason;
  const reason = isTestnet
    ? "NEAR Intents is mainnet only."
    : keySet === false
      ? "Set the NEAR Intents API key on the Providers page first."
      : null;

  return (
    <Field
      label="Chain"
      hint="NEAR Intents delivers USDC to a transfer on this chain."
    >
      <Picker
        required
        disabled={!!reason}
        placeholder="Select a chain"
        value={value}
        onChange={onChange}
        options={options}
      />
      {(reason || picked) && (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-warning">
          <IconAlertTriangle className="size-3.5 shrink-0" />
          {reason ?? `${picked}.`}
        </p>
      )}
    </Field>
  );
};

const AppForm = ({ app, onClose }: { app?: App; onClose: () => void }) => {
  const queryClient = useQueryClient();
  const [x402, setX402] = useState({
    enabled: app?.x402Enabled ?? false,
    allowed: app?.x402Chains ?? [],
  });
  const [payoutOn, setPayoutOn] = useState(!!app?.payoutChainId);
  const [payout, setPayout] = useState({
    chainId: app?.payoutChainId ?? "",
    address: app?.payoutAddress ?? "",
  });
  const [intentsOn, setIntentsOn] = useState(!!app?.nearIntentsChainId);
  const [intentsChainId, setIntentsChainId] = useState(
    app?.nearIntentsChainId ?? "",
  );
  const [appPaysFee, setAppPaysFee] = useState(
    app?.nearIntentsAppPaysFee ?? false,
  );
  const [values, setValues] = useState({
    name: app?.name ?? "",
    icon: app?.icon ?? "",
    websiteUrl: app?.websiteUrl ?? "",
    termsOfServiceUrl: app?.termsOfServiceUrl ?? "",
    privacyPolicyUrl: app?.privacyPolicyUrl ?? "",
  });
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
      payoutChainId: payoutOn ? payout.chainId : null,
      payoutAddress: payoutOn ? payout.address.trim() : null,
    };

    if (app) {
      update.mutate({
        body: {
          ...body,
          nearIntentsChainId: (intentsOn && intentsChainId) || null,
          nearIntentsAppPaysFee: appPaysFee,
        },
        headers: { "x-kite-app-id": app.id },
      });
    } else create.mutate({ body });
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
      <Section
        title="Payout"
        TitleIcon={IconPigMoney}
        hint="Payments on other chains are paid out to this address in USDC through CCTP."
        checked={payoutOn}
        onCheckedChange={setPayoutOn}
      >
        <PayoutFields
          chainId={payout.chainId}
          address={payout.address}
          onChange={setPayout}
        />
      </Section>
      {app && (
        <Section
          title="NEAR Intents"
          TitleIcon={IconRoute}
          hint="Lets payers pay from any chain NEAR Intents supports, settled as a transfer on one of the app's chains."
          checked={intentsOn}
          onCheckedChange={setIntentsOn}
        >
          <NearIntentsField
            app={app}
            payoutChainId={payoutOn ? payout.chainId : ""}
            value={intentsChainId}
            onChange={setIntentsChainId}
          />
          <Field
            label="Fee paid by"
            hint="Who pays NEAR Intents' swap fee. When the app pays, Kite's fees are taken from what arrives."
          >
            <Picker
              value={appPaysFee ? "app" : "customer"}
              onChange={(value) => setAppPaysFee(value === "app")}
              options={[
                { value: "customer", label: "Customer" },
                { value: "app", label: "App" },
              ]}
            />
          </Field>
        </Section>
      )}
      <Section
        title="x402"
        TitleIcon={IconAiAgent}
        hint="Lets the app take x402 payments on the chains allowed here."
        checked={x402.enabled}
        onCheckedChange={(enabled) => setX402({ ...x402, enabled })}
      >
        <X402Chains
          allowed={x402.allowed}
          onChange={(allowed) => setX402({ ...x402, allowed })}
        />
      </Section>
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
            header: "Uses x402?",
            exportValue: (row) => (row.x402Enabled ? "Yes" : "No"),
            cell: (row) =>
              row.x402Enabled ? (
                <Badge variant={"success"} className="text-[11px] py-0.75">
                  Yes
                </Badge>
              ) : (
                <Badge className="text-[11px] py-0.75" variant={"pending"}>
                  No
                </Badge>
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
