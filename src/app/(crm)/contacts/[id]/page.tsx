import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CaseRecordButton } from "@/components/crm/cases/CaseRecordButton";
import { EmailRecordButton } from "@/components/crm/email/EmailRecordButton";
import { eventsAside } from "@/components/crm/events/events-aside";
import { RecordPage } from "@/components/crm/record/RecordPage";
import { requireCrmAuth } from "@/lib/crm/server/require-crm-auth";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("contacts");
  return { title: t("singular") };
}

/** Contact record page (markViewed is called by RecordPage). */
export default async function ContactPage({ params }: { params: Promise<{ id: string }> }) {
  const { can, supabase } = await requireCrmAuth();
  const { id } = await params;
  return (
    <RecordPage
      object="contact"
      id={id}
      slots={async ({ record }) => ({
        asideSlot: await eventsAside(supabase, can, "contact", id),
        actionSlot:
          <>
            {can("email", "view") && typeof record.email === "string" && record.email ? (
              <EmailRecordButton email={record.email} recordId={id} recordType="contact" />
            ) : null}
            <CaseRecordButton recordId={id} recordType="contact" />
          </>,
      })}
    />
  );
}
