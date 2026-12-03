import { useQuery } from "@tanstack/react-query";
import { getWebhookHealthOptions } from "@/api/@tanstack/react-query.gen";
import type { GetWebhookHealthResponse } from "@/api/types.gen";
import { Alert, Badge, Empty, ErrorAlert, KeyValue, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";

type Health = GetWebhookHealthResponse;

const when = (value: string | null): string => (value === null ? "never" : new Date(value).toLocaleString());

/** A status code of GitHub's delivery log. 0 means GitHub got no answer. */
const statusText = (status: number): string => (status === 0 ? "no answer" : String(status));

const success = (status: number): boolean => status >= 200 && status < 300;

/**
 * docs/specs/webhook-recovery.md. Webhook health per source: the last accepted delivery, the secret
 * mismatch state, the failed GitHub deliveries of the last 24 hours and each redelivery with its
 * result, and the Linear warning after 24 hours with no delivery.
 */
export function WebhookHealthSection() {
  const health = useQuery({ ...getWebhookHealthOptions(), refetchInterval: 60_000 });
  return (
    <Section
      title={<PreviewTitle features={["webhook-recovery"]}>Webhook health</PreviewTitle>}
      description="Factoree asks GitHub every 15 minutes which webhook deliveries failed, and has GitHub send each one again. Linear deliveries are only watched."
      className="lg:col-span-2"
    >
      {health.isPending ? <SkeletonRows rows={3} label="Loading webhook health" /> : null}
      <ErrorAlert error={health.error} title="Webhook health did not load" />
      {health.data ? (
        <div className="space-y-6">
          <GitHubHealth github={health.data.github} />
          <LinearHealth linear={health.data.linear} />
        </div>
      ) : null}
    </Section>
  );
}

function GitHubHealth({ github }: { github: Health["github"] }) {
  return (
    <div className="space-y-3">
      <h3 className="t-label text-ink">GitHub</h3>
      {github.secretMismatch ? (
        <Alert tone="danger" title="Webhook secret mismatch">
          GitHub sent a delivery at {when(github.lastUnauthorizedAt)} that the webhook secret did not verify. Factoree sends no redelivery until a
          delivery verifies again. Check the webhook secret of the GitHub App against the one in Install settings.
        </Alert>
      ) : null}
      {github.deliveriesNotReadAt !== null ? (
        <Alert tone="warning" title="Deliveries not read">
          The redelivery pass at {when(github.deliveriesNotReadAt)} stopped at 20 pages. Older failed deliveries of that pass were not read, and
          Factoree does not send them again. Look for them in the advanced settings of the GitHub App.
        </Alert>
      ) : null}
      <KeyValue
        items={[
          { label: "Last accepted delivery", value: when(github.lastAcceptedAt) },
          { label: "Last redelivery pass", value: when(github.lastPassAt) },
        ]}
      />
      <div className="space-y-2">
        <h4 className="t-label text-mute">Failed deliveries, last 24 hours, with the status of the newest attempt</h4>
        {github.failed.length === 0 ? (
          <Empty>No delivery failed.</Empty>
        ) : (
          <ul className="divide-y divide-hairline">
            {github.failed.map((delivery) => (
              <li key={delivery.guid} className="flex flex-wrap items-center gap-2 py-2">
                <Badge tone={success(delivery.lastStatus) ? "success" : "danger"}>{statusText(delivery.lastStatus)}</Badge>
                <span className="min-w-0 flex-1 truncate">
                  {delivery.event}
                  {delivery.action ? `.${delivery.action}` : ""}
                </span>
                <span className="font-mono text-xs text-mute">{delivery.guid}</span>
                <span className="text-xs text-mute">{when(delivery.failedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-2">
        <h4 className="t-label text-mute">Redeliveries</h4>
        {github.redeliveries.length === 0 ? (
          <Empty>Factoree sent no redelivery in the last 3 days.</Empty>
        ) : (
          <ul className="divide-y divide-hairline">
            {github.redeliveries.map((redelivery) => (
              <li key={redelivery.guid} className="flex flex-wrap items-center gap-2 py-2">
                {redelivery.result === null ? (
                  <Badge tone="accent">waiting</Badge>
                ) : (
                  <Badge tone={success(redelivery.result) ? "success" : "danger"}>{statusText(redelivery.result)}</Badge>
                )}
                <span className="min-w-0 flex-1 truncate">
                  {redelivery.event}
                  {redelivery.action ? `.${redelivery.action}` : ""}
                </span>
                <span className="w-full text-xs text-mute sm:w-auto">
                  {redelivery.attempts} of 3 sent, last {when(redelivery.lastAttemptAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function LinearHealth({ linear }: { linear: Health["linear"] }) {
  return (
    <div className="space-y-3">
      <h3 className="t-label text-ink">Linear</h3>
      {linear.secretMismatch ? (
        <Alert tone="danger" title="Webhook secret mismatch">
          Linear sent a delivery at {when(linear.lastUnauthorizedAt)} that the webhook secret did not verify. Check the webhook signing secret of
          the Linear app against the one in Install settings.
        </Alert>
      ) : null}
      {linear.silent ? (
        <Alert tone="warning" title="No Linear delivery in 24 hours">
          Linear retries a failed delivery for about 7 hours and can then disable the webhook of the app. Check that the webhook of the Linear app
          is enabled and points at this install. Factoree does not fetch what Linear did not deliver.
        </Alert>
      ) : null}
      <KeyValue items={[{ label: "Last accepted delivery", value: when(linear.lastAcceptedAt) }]} />
    </div>
  );
}
