"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ErrorState, FormSkeleton } from "@/components/crm/common/states";
import { Field, apiFetch, useErrorMessage, useSetupData } from "@/components/crm/setup/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useCrm } from "@/contexts/CrmContext";
import type { AccountPoolSettings } from "@/lib/crm/account-pool/types";
import { SwitchRow } from "./shared";

const API = "/api/crm/automation/account-pool";
type Response = { settings: AccountPoolSettings } | AccountPoolSettings;
const unwrap = (r: Response) => ("settings" in r ? r.settings : r);

export function AccountPoolTab() {
  const { data, error, loading, reload } = useSetupData<Response>(API);
  const errorMessage = useErrorMessage();
  if (error && !data) return <ErrorState message={errorMessage(error)} onRetry={() => void reload()} />;
  if (loading && !data) return <FormSkeleton sections={2} fields={3} />;
  if (!data) return null;
  const settings = unwrap(data);
  return <PoolForm key={settings.updated_at ?? "initial"} settings={settings} onSaved={() => void reload()} />;
}

function PoolForm({ settings, onSaved }: { settings: AccountPoolSettings; onSaved: () => void }) {
  const t = useTranslations("automation");
  const errorMessage = useErrorMessage();
  const { can } = useCrm();
  const canEdit = can("automation", "edit");
  const [enabled, setEnabled] = useState(settings.enabled);
  const [warn, setWarn] = useState(settings.warn_after_months);
  const [release, setRelease] = useState(settings.release_after_months);
  const [lock, setLock] = useState(settings.lock_months);
  const [notifyManager, setNotifyManager] = useState(settings.notify_manager_on_release);
  const [since, setSince] = useState(settings.active_since ? settings.active_since.slice(0, 10) : "");
  const [saving, setSaving] = useState(false);

  const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const orderOk = warn < release;
  const valid = inRange(warn, 1, 35) && inRange(release, 2, 36) && inRange(lock, 0, 36) && orderOk;

  const save = async () => {
    setSaving(true);
    try {
      await apiFetch(API, {
        method: "PATCH",
        body: JSON.stringify({
          enabled,
          warn_after_months: warn,
          release_after_months: release,
          lock_months: lock,
          notify_manager_on_release: notifyManager,
          active_since: since ? new Date(`${since}T00:00:00Z`).toISOString() : null,
        }),
      });
      toast.success(t("accountPool.saved"));
      onSaved();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const num = (id: string, label: string, value: number, set: (n: number) => void, min: number, max: number, invalid = false) => (
    <Field label={label} htmlFor={id}>
      <Input
        id={id}
        className="h-9"
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        disabled={!canEdit}
        aria-invalid={invalid || !inRange(value, min, max)}
        value={Number.isNaN(value) ? "" : value}
        onChange={(e) => set(e.target.value === "" ? Number.NaN : Number(e.target.value))}
      />
    </Field>
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-oboya-blue-dark">{t("accountPool.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("accountPool.description")}</p>
      </div>
      {!canEdit ? <p className="text-xs text-muted-foreground">{t("common.readOnly")}</p> : null}

      <section className="space-y-4 rounded-xl border border-border/60 bg-white p-4 sm:p-5">
        <SwitchRow id="pool-enabled" label={t("accountPool.enabled")}>
          <Switch id="pool-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={!canEdit} />
        </SwitchRow>
        <div className="grid gap-4 sm:grid-cols-3">
          {num("pool-warn", t("accountPool.warnAfterMonths"), warn, setWarn, 1, 35, !orderOk)}
          {num("pool-release", t("accountPool.releaseAfterMonths"), release, setRelease, 2, 36, !orderOk)}
          {num("pool-lock", t("accountPool.lockMonths"), lock, setLock, 0, 36)}
        </div>
        {!orderOk ? (
          <p role="alert" className="text-xs text-oboya-orange">
            {t("accountPool.validation.warnBeforeRelease")}
          </p>
        ) : null}
        <Field label={t("accountPool.activeSince")} htmlFor="pool-since" hint={t("accountPool.activeSinceHint")}>
          <Input
            id="pool-since"
            className="h-9 sm:max-w-xs"
            type="date"
            disabled={!canEdit}
            value={since}
            onChange={(e) => setSince(e.target.value)}
          />
        </Field>
        <SwitchRow id="pool-notify-manager" label={t("accountPool.notifyManager")}>
          <Switch id="pool-notify-manager" checked={notifyManager} onCheckedChange={setNotifyManager} disabled={!canEdit} />
        </SwitchRow>
        {canEdit ? (
          <Button type="button" onClick={save} disabled={!valid || saving} className="min-h-11 md:min-h-8">
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        ) : null}
      </section>

      <p className="rounded-xl bg-oboya-soft-white p-4 text-sm text-oboya-blue-dark">{t("accountPool.activityDefinition")}</p>
    </div>
  );
}
