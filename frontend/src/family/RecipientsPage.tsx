import { queryOptions, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

import { api, type Schemas } from "@/api/client";
import { formatAgo } from "@/lib/time";
import { Button, ButtonLink } from "@/ui/Button";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

type Recipient = Schemas["RecipientListItem"];

const recipientsQuery = queryOptions({
  queryKey: ["recipients"],
  queryFn: async ({ signal }) => {
    const { data, error } = await api.GET("/api/recipients", { signal });
    if (error || !data) throw new Error("recipients");
    return data;
  },
});

/** `/family`: список подопечных — главное действие — открыть близкого; вторичное — добавить нового. */
export function RecipientsPage() {
  const { t } = useTranslation();
  const query = useQuery(recipientsQuery);
  const add = (
    <ButtonLink to="/family/new" variant={query.data?.length ? "secondary" : "primary"}>
      {t("family.recipients.add")}
    </ButtonLink>
  );
  return (
    <section aria-labelledby="recipients-title">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 id="recipients-title" className="font-display text-2xl font-semibold sm:text-3xl">
          {t("family.recipients.title")}
        </h1>
        {query.data && query.data.length > 0 && add}
      </div>
      <div className="mt-6">
        {query.isPending ? (
          <LoadingState nested text={t("common.loading")} />
        ) : query.isError ? (
          <ErrorState
            message={t("family.recipients.loadError")}
            actions={<Button onClick={() => void query.refetch()}>{t("common.retry")}</Button>}
          />
        ) : query.data.length === 0 ? (
          <EmptyState text={t("family.recipients.empty")} action={add} />
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {query.data.map((r) => (
              <li key={r.id}>
                <RecipientCard recipient={r} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function RecipientCard({ recipient: r }: { recipient: Recipient }) {
  const { t, i18n } = useTranslation();
  const index =
    r.support_level === "supervised"
      ? t("family.recipients.indexOff")
      : r.index_value == null
        ? t("family.recipients.indexPending")
        : null;
  return (
    <Link
      to={`/family/${r.id}`}
      className="flex h-full flex-col gap-3 rounded-md border border-line bg-paper p-4 hover:border-ink motion-safe:transition-colors motion-safe:duration-150 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 wrap-anywhere">
          <h2 className="text-xl font-semibold">{r.display_name}</h2>
          <p className="text-ink-muted">{r.full_name}</p>
        </div>
        {r.unread_alerts > 0 && (
          <span className="rounded-full bg-apricot-soft px-3 py-1 text-sm font-semibold text-ink">
            {t("family.recipients.unread", { count: r.unread_alerts })}
          </span>
        )}
      </div>
      <p className="text-sm text-ink-muted">
        {r.last_seen_at
          ? t("family.recipients.lastSeen", { time: formatAgo(new Date(r.last_seen_at), i18n.language) })
          : t("family.recipients.neverSeen")}
      </p>
      <p className="mt-auto flex items-baseline gap-2">
        <span className="text-ink-muted">{t("family.recipients.index")}</span>
        {index ? (
          <span>{index}</span>
        ) : (
          <span className="font-display text-2xl font-semibold">{Math.round(r.index_value ?? 0)}</span>
        )}
      </p>
      <p className="text-sm text-ink-muted">{t(r.role === "owner" ? "family.recipients.owner" : "family.recipients.member")}</p>
    </Link>
  );
}
