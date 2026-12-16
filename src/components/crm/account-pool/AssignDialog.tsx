"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import type { UserOption } from "@/lib/crm/objects/types";
import type { PoolTarget } from "./ClaimDialog";
import { assignAccountApi, usePoolErrorMessage } from "./pool-api";

/** Management assigns a pooled account to a user (the RPC checks eligibility and visibility). */
export function AssignDialog({ account, users, onClose }: { account: PoolTarget | null; users: UserOption[]; onClose: () => void }) {
  const t = useTranslations("accountPool");
  const tc = useTranslations("record");
  const router = useRouter();
  const errorMessage = usePoolErrorMessage();
  const [userId, setUserId] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => {
    setUserId("");
    onClose();
  };

  const assign = async () => {
    if (!account || !userId) return;
    setBusy(true);
    try {
      await assignAccountApi(account.id, userId);
      toast.success(t("assign.success", { name: account.name, user: users.find((u) => u.value === userId)?.label ?? "" }));
      close();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={account !== null} onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("assign.title")}</DialogTitle>
          <DialogDescription>{account?.name}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="assign-user">{t("assign.userLabel")}</Label>
          <select
            id="assign-user"
            className="h-9 w-full rounded-md border bg-white px-2 text-sm text-oboya-blue-dark outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
          >
            <option value="" />
            {users
              .filter((u) => u.active)
              .map((u) => (
                <option key={u.value} value={u.value}>
                  {u.label}
                </option>
              ))}
          </select>
        </div>
        <DialogFooter>
          <Button variant="ghost" className="rounded-full" onClick={close} disabled={busy}>
            {tc("actions.cancel")}
          </Button>
          <Button className="rounded-full bg-oboya-blue text-white hover:bg-oboya-blue/90" onClick={assign} disabled={busy || !userId}>
            {t("actions.assign")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
