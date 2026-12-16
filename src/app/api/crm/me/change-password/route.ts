import { NextResponse } from "next/server";
import { z } from "zod";
import { clearMustChangePassword } from "@/lib/crm/server/admin-only/auth-metadata";
import { crmGuard } from "@/lib/crm/server/require-crm-auth";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(200),
  password: z.string().min(8).max(200),
});

export async function POST(request: Request) {
  const guard = await crmGuard(undefined, "view", { allowPasswordChangePending: true });
  if (guard instanceof NextResponse) return guard;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }
  const { currentPassword, password } = parsed.data;
  if (currentPassword === password) {
    return NextResponse.json({ error: "same_password" }, { status: 400 });
  }

  // Checked in the database (bcrypt against the caller's own row, so the
  // cookie-bound session is untouched and no CAPTCHA-gated GoTrue grant is
  // used). It also applies the rate limit: 5 attempts per 15 minutes per user.
  const { data: valid, error: verifyError } = await guard.supabase.rpc(
    "crm_verify_current_password",
    { p_password: currentPassword }
  );
  if (verifyError) {
    if (verifyError.code === "P0429" || verifyError.message.includes("rate_limited")) {
      return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    }
    console.error("crm_verify_current_password failed:", verifyError.message);
    return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
  }
  if (valid !== true) {
    return NextResponse.json({ error: "wrong_current_password" }, { status: 400 });
  }

  // A verified password proves the account has a non-Casdoor way to sign in,
  // which is required before the Casdoor link may be removed.
  const { error } = await guard.supabase.auth.updateUser({
    password,
    data: { has_password: true },
  });
  if (error) {
    console.error("Password update failed:", error.message);
    return NextResponse.json({ error: "update_failed" }, { status: 400 });
  }

  if (guard.user.mustChangePassword) {
    try {
      await clearMustChangePassword(guard.user.id);
    } catch (clearError) {
      console.error("Failed to clear must_change_password:", clearError);
      return NextResponse.json({ error: "update_failed" }, { status: 500 });
    }
  }

  return NextResponse.json({ ok: true });
}
