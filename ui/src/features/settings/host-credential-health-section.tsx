import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getHostCredentialHealthOptions } from "@/api/@tanstack/react-query.gen";
import { Alert, ErrorAlert, KeyValue, Section, SkeletonRows } from "@/components/layout";
import { PreviewTitle } from "@/components/preview-badge";

const when = (value: string | null): string => (value === null ? "never" : new Date(value).toLocaleString());

/**
 * docs/specs/host-credential-health.md. The host credentials that their hosts refuse, over the products
 * the caller sees. Every run of such a product fails at its next restore.
 */
export function HostCredentialHealthSection() {
  const health = useQuery({ ...getHostCredentialHealthOptions(), refetchInterval: 60_000 });
  return (
    <Section
      title={<PreviewTitle features={["host-credential-health"]}>Host credential health</PreviewTitle>}
      description="Factoree tests the registry logins and the header credentials of each product every 6 hours."
      className="lg:col-span-2"
    >
      {health.isPending ? <SkeletonRows rows={2} label="Loading the host credential health" /> : null}
      <ErrorAlert error={health.error} title="The host credential health did not load" />
      {health.data ? (
        <div className="space-y-3">
          {health.data.refused.map((entry) => (
            <Alert key={`${entry.productId}:${entry.host}`} tone="danger" title={`${entry.host} refuses the credential of ${entry.productName}`}>
              <p>
                Refused since {when(entry.refusedAt)}. Last test {when(entry.testedAt)}: {entry.answer}. Runs that need this host fail.
              </p>
              <p>
                Replace the secret on the{" "}
                <Link to="/products/$productId" params={{ productId: entry.productId }} search={{ ws: entry.linearWorkspaceId }} className="link">
                  product page
                </Link>
                .
              </p>
            </Alert>
          ))}
          <KeyValue
            items={[
              { label: "Refused credentials", value: String(health.data.refused.length) },
              { label: "Last test", value: when(health.data.lastTestAt) },
            ]}
          />
        </div>
      ) : null}
    </Section>
  );
}
