import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { getTurnstileConfig } from "@/lib/auth/turnstile";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("auth");
  return { title: t("forgotTitle") };
}

export default async function ForgotPasswordPage() {
  await connection(); // read Turnstile env at request time
  return <ForgotPasswordForm turnstileSiteKey={getTurnstileConfig().siteKey} />;
}
