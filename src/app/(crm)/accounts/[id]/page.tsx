import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AccountPoolBanner } from "@/components/crm/account-pool/AccountPoolBanner";
import { CaseRecordButton } from "@/components/crm/cases/CaseRecordButton";
import { EmailRecordButton } from "@/components/crm/email/EmailRecordButton";
import { eventsAside } from "@/components/crm/events/events-aside";
import { RecordPage } from "@/components/crm/record/RecordPage";
import { getInactivity, getPoolSettings, inactivityState, releaseDate } from "@/lib/crm/account-pool/inactivity";
import { getPooledState } from "@/lib/crm/account-pool/repository";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("accounts");
  return { title: t("singular") };
}

/** Account record page (markViewed is called by RecordPage). */
export default async function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  const { supabase, user, can } = await requireCrmAuth();
  const { id } = await params;
  return (
    <RecordPage
      object="account"
      id={id}
      slots={async ({ record, lookups }) => {
        const banner = {
          accountId: id,
          name: record._display?._name ?? "",
          canClaim: can("account_pool", "create") && can("accounts", "edit"),
          canRequest: can("account_pool", "create"),
          canAssign: can("account_pool", "edit"),
          users: lookups.users,
        };
        let pathSlot: React.ReactNode = null;
        if (typeof record.pooled_at === "string") {
          const state = await getPooledState(supabase, id, user.id).catch(() => null);
          if (state) {
            pathSlot = (
              <AccountPoolBanner
                {...banner}
                state={state.lockedUntil ? "locked" : "pooled"}
                date={state.lockedUntil ?? record.pooled_at}
                requestPending={state.pendingRequestId !== null}
              />
            );
          }
        } else if (record.owner_id === user.id) {
          // Warning banner from the clock (needs the policy to be readable: automation.view).
          const [inactivity, settings] = await Promise.all([getInactivity(supabase, [id]).catch(() => null), getPoolSettings(supabase)]);
          const row = inactivity?.get(id);
          const date = releaseDate(row, settings);
          if (date && inactivityState(row, settings) === "warning") {
            pathSlot = <AccountPoolBanner {...banner} state="warning" date={date} requestPending={false} />;
          }
        }
        return {
          pathSlot,
          asideSlot: await eventsAside(supabase, can, "account", id),
          actionSlot: (
            <>
              {can("email", "view") && typeof record.email === "string" && record.email ? (
                <EmailRecordButton email={record.email} recordId={id} recordType="account" />
              ) : null}
              <CaseRecordButton recordId={id} recordType="account" />
            </>
          ),
        };
      }}
    />
  );
}
