"use client";

import { useState } from "react";
import { AlertTriangle, Archive, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { UserOption } from "@/lib/crm/objects/types";
import { cn } from "@/lib/utils";
import { AssignDialog } from "./AssignDialog";
import { ClaimDialog } from "./ClaimDialog";
import { ReclaimRequestDrawer } from "./ReclaimRequestDrawer";
import { usePoolDate } from "./pool-api";

export type AccountPoolBannerProps = {
  accountId: string;
  name: string;
  /** warning: owner is close to losing the account; pooled: in the pool; locked: pooled and the viewer cannot reclaim. */
  state: "warning" | "pooled" | "locked";
  /** warning: release date; locked: end of the lock; pooled: date it entered the pool. */
  date: string | null;
  canClaim: boolean;
  canRequest: boolean;
  requestPending: boolean;
  canAssign: boolean;
  users: UserOption[];
};

const STYLE = {
  warning: { icon: AlertTriangle, tone: "border-oboya-yellow-dark/50 bg-oboya-yellow-light/30" },
  pooled: { icon: Archive, tone: "border-oboya-blue-light/50 bg-oboya-blue-light/10" },
  locked: { icon: Lock, tone: "border-oboya-orange/40 bg-oboya-orange/10" },
} as const;

/** Account record banner for the warning, pooled and locked states, with the pool actions. */
export function AccountPoolBanner({ accountId, name, state, date, canClaim, canRequest, requestPending, canAssign, users }: AccountPoolBannerProps) {
  const t = useTranslations("accountPool");
  const formatDate = usePoolDate();
  const [dialog, setDialog] = useState<"claim" | "request" | "assign" | null>(null);
  const { icon: Icon, tone } = STYLE[state];
  const target = { id: accountId, name, lockedUntil: state === "locked" ? date : null };
  const close = () => setDialog(null);

  return (
    <div className={cn("flex flex-wrap items-center gap-3 rounded-xl border p-3 text-sm text-oboya-blue-dark", tone)} role="status">
      <Icon className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">{t(`banner.${state}`, { date: formatDate(date) })}</p>
      {state !== "warning" ? (
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {state === "pooled" && canClaim ? (
            <Button size="sm" className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={() => setDialog("claim")}>
              {t("actions.claim")}
            </Button>
          ) : null}
          {state === "locked" && canRequest ? (
            <Button size="sm" variant="outline" className="rounded-full" disabled={requestPending} onClick={() => setDialog("request")}>
              {t("actions.requestReclaim")}
            </Button>
          ) : null}
          {canAssign ? (
            <Button size="sm" variant="outline" className="rounded-full" onClick={() => setDialog("assign")}>
              {t("actions.assign")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ClaimDialog account={dialog === "claim" ? target : null} onClose={close} />
      <ReclaimRequestDrawer account={dialog === "request" ? target : null} onClose={close} />
      <AssignDialog account={dialog === "assign" ? target : null} users={users} onClose={close} />
    </div>
  );
}
