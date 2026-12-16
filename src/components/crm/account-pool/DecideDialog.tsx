"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { decideRequestApi, usePoolErrorMessage } from "./pool-api";

export type DecideTarget = { id: string; accountName: string; requesterName: string; reason: string };

/** Approve / reject a reclaim request with an optional note. */
export function DecideDialog({ request, onClose }: { request: DecideTarget | null; onClose: () => void }) {
  const t = useTranslations("accountPool");
  const tc = useTranslations("record");
  const router = useRouter();
  const errorMessage = usePoolErrorMessage();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const close = () => {
    setNote("");
    onClose();
  };

  const decide = async (decision: "approve" | "reject") => {
    if (!request) return;
    setBusy(true);
    try {
      await decideRequestApi(request.id, decision, note.trim());
      toast.success(t(decision === "approve" ? "decide.approved" : "decide.rejected", { name: request.accountName }));
      close();
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("decide.title")}</DialogTitle>
          <DialogDescription>
            {request?.accountName} · {request?.requesterName}
          </DialogDescription>
        </DialogHeader>
        <p className="rounded-lg bg-oboya-soft-white p-3 text-sm break-words text-oboya-blue-dark">{request?.reason}</p>
        <div className="space-y-2">
          <Label htmlFor="decide-note">{t("decide.noteLabel")}</Label>
          <Textarea id="decide-note" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="ghost" className="rounded-full" onClick={close} disabled={busy}>
            {tc("actions.cancel")}
          </Button>
          <Button
            variant="outline"
            className="rounded-full text-oboya-orange hover:text-oboya-orange"
            onClick={() => decide("reject")}
            disabled={busy}
          >
            {t("actions.reject")}
          </Button>
          <Button className="rounded-full bg-oboya-green text-white hover:bg-oboya-green/90" onClick={() => decide("approve")} disabled={busy}>
            {t("actions.approve")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
