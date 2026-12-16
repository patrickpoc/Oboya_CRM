"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { AuthCard, FormError } from "../_components/AuthCard";
import { Turnstile, type TurnstileHandle } from "../_components/Turnstile";

export function ForgotPasswordForm({
  turnstileSiteKey = null,
}: {
  turnstileSiteKey?: string | null;
}) {
  const t = useTranslations("auth");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    if (!isSupabaseConfigured()) {
      setError(t("unavailable"));
      return;
    }
    setLoading(true);
    const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent("/reset-password")}`;
    // Account existence is not revealed.
    const { error: resetError } = await createClient().auth.resetPasswordForEmail(email.trim(), {
      redirectTo,
      captchaToken: captchaToken ?? undefined,
    });
    turnstile.current?.reset();
    setLoading(false);
    if (resetError?.code === "captcha_failed" || /captcha/i.test(resetError?.message ?? "")) {
      setError(t("captchaFailed"));
      return;
    }
    setSent(true);
  };

  return (
    <AuthCard brand={t("brand")} title={t("forgotTitle")} subtitle={t("forgotSubtitle")}>
      {sent ? (
        <p className="mt-6 text-sm text-oboya-green" role="status">
          {t("forgotSent")}
        </p>
      ) : (
        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">{t("email")}</Label>
            <Input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </div>
          <Turnstile
            ref={turnstile}
            siteKey={turnstileSiteKey}
            onToken={(tok) => {
              setCaptchaToken(tok);
              if (tok) setError((e) => (e === t("captchaFailed") || e === t("captchaExpired") ? null : e));
            }}
            onError={() => setError(t("captchaFailed"))}
            onExpire={() => setError(t("captchaExpired"))}
          />
          <FormError message={error} />
          <Button
            type="submit"
            className="w-full rounded-full"
            disabled={loading || (Boolean(turnstileSiteKey) && !captchaToken)}
          >
            {loading ? t("sending") : t("sendResetLink")}
          </Button>
        </form>
      )}
      <Link
        href="/login"
        className="mt-4 block text-center text-sm text-oboya-green hover:underline"
      >
        {t("backToLogin")}
      </Link>
    </AuthCard>
  );
}
