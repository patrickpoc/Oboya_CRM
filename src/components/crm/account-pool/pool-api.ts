"use client";

import { useCallback } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ApiError, apiFetch, useApiErrorMessage } from "@/components/crm/common/api";

const post = (url: string, body: Record<string, unknown> = {}) =>
  apiFetch<{ ok: true }>(url, { method: "POST", body: JSON.stringify(body) });

export const claimAccountApi = (accountId: string) => post(`/api/crm/accounts/${accountId}/claim`);
export const assignAccountApi = (accountId: string, userId: string) => post(`/api/crm/accounts/${accountId}/assign`, { userId });
export const requestReclaimApi = (accountId: string, reason: string) => post("/api/crm/accounts/pool/requests", { accountId, reason });
export const decideRequestApi = (id: string, decision: "approve" | "reject", note: string) =>
  post(`/api/crm/accounts/pool/requests/${id}/decide`, { decision, note });
export const cancelRequestApi = (id: string) => post(`/api/crm/accounts/pool/requests/${id}/cancel`);

/** Medium date for an ISO timestamp (viewer locale). */
export function usePoolDate() {
  const format = useFormatter();
  return useCallback((iso: string | null | undefined) => (iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—"), [format]);
}

/** ApiError -> `accountPool.errors.*`, falling back to the shared record mapper. */
export function usePoolErrorMessage() {
  const t = useTranslations("accountPool.errors");
  const fallback = useApiErrorMessage();
  const date = usePoolDate();
  return useCallback(
    (error: unknown, lockedUntil?: string | null) => {
      if (error instanceof ApiError) {
        switch (error.code) {
          case "not_in_pool":
            return t("notInPool");
          case "reclaim_locked":
            return t("reclaimLocked", { date: date(lockedUntil) });
          case "request_pending":
            return t("requestPending");
          case "rate_limited":
            return t("rateLimited");
          case "not_locked":
            return t("notLocked");
          case "request_not_pending":
            return t("requestNotPending");
          case "invalid_owner":
            return t("invalidOwner");
          case "invalid_reason":
            return t("invalidReason");
          case "invalid_decision":
            return t("invalidDecision");
          case "forbidden":
          case "not_found":
            return t("notAllowed");
        }
      }
      return fallback(error);
    },
    [t, fallback, date]
  );
}
