"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { claimAccountApi, usePoolErrorMessage } from "./pool-api";

export type PoolTarget = { id: string; name: string; lockedUntil?: string | null };

/** Confirm claiming a pooled account (contacts and open opportunities move with it). */
export function ClaimDialog({ account, onClose }: { account: PoolTarget | null; onClose: () => void }) {
  const t = useTranslations("accountPool");
  const tc = useTranslations("record");
  const router = useRouter();
  const errorMessage = usePoolErrorMessage();
  const [busy, setBusy] = useState(false);

  const claim = async () => {
    if (!account) return;
    setBusy(true);
    try {
      await claimAccountApi(account.id);
      toast.success(t("claim.success", { name: account.name }));
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error, account.lockedUntil));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={account !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("claim.confirmTitle")}</DialogTitle>
          <DialogDescription>{t("claim.confirmBody", { name: account?.name ?? "" })}</DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">{t("claim.transferNote")}</p>
        <DialogFooter>
          <Button variant="ghost" className="rounded-full" onClick={onClose} disabled={busy}>
            {tc("actions.cancel")}
          </Button>
          <Button className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={claim} disabled={busy}>
            {t("actions.claim")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
