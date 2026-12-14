"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { PoolTarget } from "./ClaimDialog";
import { requestReclaimApi, usePoolErrorMessage } from "./pool-api";

/** Drawer where the locked former owner asks management for a reclaim (reason required). */
export function ReclaimRequestDrawer({ account, onClose }: { account: PoolTarget | null; onClose: () => void }) {
  const t = useTranslations("accountPool");
  const tc = useTranslations("record");
  const router = useRouter();
  const errorMessage = usePoolErrorMessage();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => {
    setReason("");
    onClose();
  };

  const submit = async () => {
    if (!account || !reason.trim()) return;
    setBusy(true);
    try {
      await requestReclaimApi(account.id, reason.trim());
      toast.success(t("request.submitted"));
      close();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error, account.lockedUntil));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={account !== null} onOpenChange={(open) => !open && !busy && close()}>
      <SheetContent className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("request.title")}</SheetTitle>
          <SheetDescription>{account?.name}</SheetDescription>
        </SheetHeader>
        <div className="space-y-2 px-4">
          <Label htmlFor="reclaim-reason">{t("request.reasonLabel")}</Label>
          <Textarea
            id="reclaim-reason"
            rows={5}
            maxLength={1000}
            value={reason}
            placeholder={t("request.reasonPlaceholder")}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <SheetFooter>
          <Button variant="ghost" className="rounded-full" onClick={close} disabled={busy}>
            {tc("actions.cancel")}
          </Button>
          <Button
            className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90"
            onClick={submit}
            disabled={busy || !reason.trim()}
          >
            {t("actions.requestReclaim")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
