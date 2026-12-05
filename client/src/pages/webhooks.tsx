import { useState, type FormEvent } from "react";
import {
  webhooksCreateSystemMutation,
  webhooksDeleteMutation,
  webhooksDeleteSystemMutation,
  webhooksListDeliveriesOptions,
  webhooksListOptions,
  webhooksListSystemDeliveriesOptions,
  webhooksListSystemOptions,
  webhooksCreateMutation,
  webhooksUpdateSystemMutation,
} from "@/api/@tanstack/react-query.gen";
import type { Webhook } from "@/api/types.gen";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyButton } from "@/components/copy-button";
import { DataTable } from "@/components/data-table";
import { CheckboxGroup, Field } from "@/components/field";
import { PageHeader } from "@/components/page-header";
import { RowActions } from "@/components/row-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDateTime, shortId } from "@/lib/format";
import { useAppHeaders, useMutate } from "@/lib/queries";
import {
  IconListDetails,
  IconPencil,
  IconSend,
  IconSettings2,
  IconTrash,
  IconWebhook,
} from "@tabler/icons-react";
import None from "@/components/none";
import { cn } from "@/lib/utils";

type Category = Webhook["categories"][number];

const toOptions = (values: Category[]) =>
  values.map((value) => ({ value, label: value }));

// System webhooks belong to no app and hear about the whole server
const appCategories = toOptions([
  "Transfer",
  "Deposit",
  "Recovery",
  "ExcessRefund",
  "Payout",
]);
const systemCategories = toOptions(["Chain", "App", "PriceFeed", "Fee"]);

const WebhookForm = ({
  system = false,
  webhook,
  onCreated,
  onClose,
}: {
  system?: boolean;
  webhook?: Webhook;
  onCreated: (webhook: { label: string; signingKey: string }) => void;
  onClose: () => void;
}) => {
  const [values, setValues] = useState({
    label: webhook?.label ?? "",
    url: webhook?.url ?? "",
    maxRetries: String(webhook?.maxRetries ?? 3),
    retryIntervalInSeconds: String(webhook?.retryIntervalInSeconds ?? 10),
    timeoutInSeconds: String(webhook?.timeoutInSeconds ?? 30),
  });
  const [selected, setSelected] = useState<Category[]>(
    webhook?.categories ?? [system ? "Chain" : "Transfer"],
  );
  const categories = system ? systemCategories : appCategories;

  const headers = useAppHeaders();
  const createForApp = useMutate(webhooksCreateMutation({ headers }));
  const createSystem = useMutate(webhooksCreateSystemMutation());
  const create = system ? createSystem : createForApp;
  const update = useMutate(webhooksUpdateSystemMutation(), {
    success: "Webhook updated",
    onSuccess: onClose,
  });

  const set =
    (key: keyof typeof values) => (event: { target: { value: string } }) =>
      setValues({ ...values, [key]: event.target.value });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = {
      label: values.label.trim(),
      url: values.url.trim(),
      categories: selected,
      maxRetries: Number(values.maxRetries),
      retryIntervalInSeconds: Number(values.retryIntervalInSeconds),
      timeoutInSeconds: Number(values.timeoutInSeconds),
    };

    if (webhook) {
      update.mutate({ path: { id: webhook.id }, body });
      return;
    }

    create.mutate({ body }, { onSuccess: onCreated });
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <Field label="Label">
        <Input required value={values.label} onChange={set("label")} />
      </Field>
      <Field label="Endpoint URL">
        <Input
          required
          type="url"
          value={values.url}
          onChange={set("url")}
          placeholder="https://"
        />
      </Field>
      <Field label="Events">
        <CheckboxGroup
          options={categories}
          value={selected}
          onChange={setSelected}
        />
      </Field>

      <Field label="Maximum retries">
        <Input
          type="number"
          min={0}
          max={20}
          value={values.maxRetries}
          onChange={set("maxRetries")}
        />
      </Field>
      <Field label="Retry interval (in seconds)">
        <Input
          type="number"
          min={1}
          value={values.retryIntervalInSeconds}
          onChange={set("retryIntervalInSeconds")}
        />
      </Field>
      <Field label="Timeout (in seconds)">
        <Input
          type="number"
          min={1}
          max={120}
          value={values.timeoutInSeconds}
          onChange={set("timeoutInSeconds")}
        />
      </Field>

      <div className="flex justify-end gap-2 pt-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            create.isPending || update.isPending || selected.length === 0
          }
        >
          {webhook ? "Save" : "Create webhook"}
        </Button>
      </div>
    </form>
  );
};

const Deliveries = ({ webhook }: { webhook: Webhook }) => {
  const headers = useAppHeaders();

  return (
    <DataTable
      allowExport={false}
      options={(query) =>
        webhook.appId === null
          ? webhooksListSystemDeliveriesOptions({
              path: { id: webhook.id },
              query,
            })
          : webhooksListDeliveriesOptions({
              path: { id: webhook.id },
              query,
              headers,
            })
      }
      rowKey={(row) => row.id}
      empty={{
        icon: IconSend,
        title: "No deliveries yet",
        description: "Events sent to this endpoint are listed here.",
      }}
      pageSize={8}
      columns={[
        { header: "ID", cell: (row) => `${shortId(row.id)}..` },
        { header: "Event ID", cell: (row) => `${shortId(row.eventId)}..` },
        {
          header: "Http response code",
          cell: (row) =>
            row.httpResponseCode ? (
              <Badge
                variant={row.httpResponseCode < 300 ? "success" : "danger"}
              >
                HTTP {row.httpResponseCode}
              </Badge>
            ) : row.error ? (
              <Badge variant="danger">{row.error}</Badge>
            ) : (
              <Badge variant="pending">In flight</Badge>
            ),
        },
        { header: "Attempt", cell: (row) => row.attempt },
        { header: "Sent", cell: (row) => formatDateTime(row.startedAt) },
        {
          header: "Next retry",
          cell: (row) =>
            row.nextRetryAt ? formatDateTime(row.nextRetryAt) : <None />,
        },
      ]}
    />
  );
};

const WebhookList = ({ system = false }: { system?: boolean }) => {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Webhook | null>(null);
  const [secret, setSecret] = useState<{
    label: string;
    signingKey: string;
  } | null>(null);
  const [viewing, setViewing] = useState<Webhook | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  const headers = useAppHeaders();

  const removeForApp = useMutate(webhooksDeleteMutation({ headers }), {
    success: "Webhook deleted",
    onSuccess: () => setDeleting(null),
  });
  const removeSystem = useMutate(webhooksDeleteSystemMutation(), {
    success: "Webhook deleted",
    onSuccess: () => setDeleting(null),
  });
  const remove = system ? removeSystem : removeForApp;

  return (
    <>
      <DataTable
        exportName={system ? "system-webhooks" : "webhooks"}
        options={(query) =>
          system
            ? webhooksListSystemOptions({ query })
            : webhooksListOptions({ query, headers })
        }
        rowKey={(row) => row.id}
        searchPlaceholder="Search webhooks"
        empty={{
          icon: IconWebhook,
          title: system ? "No system webhooks yet" : "No webhooks yet",
          description: system
            ? "Add an endpoint to receive system events"
            : "Add an endpoint to receive signed events when payments change.",
        }}
        toolbar={
          <Button onClick={() => setCreating(true)}>
            {system ? "New system webhook" : "New webhook"}
          </Button>
        }
        columns={[
          {
            header: "Label",
            cell: (row) => <p className="font-medium">{row.label}</p>,
          },
          {
            header: "Url",
            cell: (row) => (
              <p className="max-w-xs truncate text-sm">{row.url}</p>
            ),
          },
          {
            header: "Events",
            cell: (row) => (
              <div className="flex flex-wrap gap-0.75 space-y-0.5">
                {row.categories.map((category) => (
                  <Badge
                    key={category}
                    className="font-display font-normal"
                    variant="pending"
                  >
                    {category}
                  </Badge>
                ))}
              </div>
            ),
          },
          {
            header: "Signing key",
            cell: (row) => (
              <div className="flex items-center gap-2">
                <span className="text-sm">{row.signingKeyHint}</span>
                <CopyButton value={row.url} />
              </div>
            ),
          },
          {
            header: "Created",
            cell: (row) => (
              <p className="whitespace-nowrap text-sm">
                {formatDateTime(row.createdAt)}
              </p>
            ),
          },
          {
            header: "Action",
            className: "w-12 text-right",
            cell: (row) => (
              <RowActions
                actions={[
                  {
                    label: "Deliveries",
                    icon: <IconListDetails className="size-4" />,
                    onSelect: () => setViewing(row),
                  },
                  {
                    label: "Edit",
                    icon: <IconPencil className="size-4" />,
                    hidden: !system,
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
            ),
          },
        ]}
      />

      <Dialog
        open={creating}
        onOpenChange={setCreating}
        title={system ? "New system webhook" : "New webhook"}
      >
        <WebhookForm
          system={system}
          onClose={() => setCreating(false)}
          onCreated={(webhook) => {
            setCreating(false);
            setSecret(webhook);
          }}
        />
      </Dialog>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title="Edit system webhook"
      >
        {editing && (
          <WebhookForm
            system
            webhook={editing}
            onClose={() => setEditing(null)}
            onCreated={() => setEditing(null)}
          />
        )}
      </Dialog>

      <Dialog
        open={secret !== null}
        onOpenChange={(open) => !open && setSecret(null)}
        title="Save the signing key"
        description="Use it to verify the X-Kite-Signature header. It is shown once."
      >
        {secret && (
          <div className="space-y-4">
            <div className="flex items-center gap-1">
              <Input readOnly className="font-mono" value={secret.signingKey} />
              <CopyButton value={secret.signingKey} />
            </div>
            <div className="flex justify-end">
              <Button onClick={() => setSecret(null)}>I have saved it</Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={viewing !== null}
        onOpenChange={(open) => !open && setViewing(null)}
        title={viewing ? `${viewing.label} deliveries` : "Deliveries"}
        className="max-w-2xl"
      >
        {viewing && <Deliveries webhook={viewing} />}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete webhook"
        description={`${deleting?.label} stops receiving events.`}
        confirmLabel="Delete webhook"
        pending={remove.isPending}
        onConfirm={() =>
          deleting && remove.mutate({ path: { id: deleting.id } })
        }
      />
    </>
  );
};

export const Webhooks = () => {
  const [tab, setTab] = useState<"app" | "system">("app");

  return (
    <>
      <PageHeader title="Webhooks" />

      <div className="mb-6 flex w-fit gap-0.5 rounded-full bg-white p-1">
        {(
          [
            ["app", IconWebhook, "App"],
            ["system", IconSettings2, "System"],
          ] as const
        ).map(([item, Icon, label]) => (
          <button
            key={item}
            type="button"
            onClick={() => setTab(item)}
            className={cn(
              "rounded-full px-3.5 py-1.5 font-medium transition-colors text-sm flex items-center gap-1.5",
              tab === item
                ? "bg-soft text-ink shadow-sm"
                : "text-muted hover:text-ink",
            )}
          >
            <Icon className="size-4" strokeWidth={1.5} />
            {label}
          </button>
        ))}
      </div>

      <WebhookList key={tab} system={tab === "system"} />
    </>
  );
};
