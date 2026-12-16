/** Rule codes raised by the account-pool RPCs/triggers (exact message match, P0001/P0002). */
export const POOL_ERROR_CODES = ["not_in_pool", "reclaim_locked", "request_pending",
  "rate_limited",
  "not_locked",
  "request_not_pending",
  "invalid_owner",
  "invalid_reason",
  "invalid_decision",
] as const;
export type PoolErrorCode = (typeof POOL_ERROR_CODES)[number];

export type PoolErrorInfo = { status: number; code: PoolErrorCode; messageKey: string };

/** HTTP status and `accountPool.errors.*` key per rule code. */
export const POOL_ERRORS: Record<PoolErrorCode, PoolErrorInfo> = {
  not_in_pool: { status: 409, code: "not_in_pool", messageKey: "errors.notInPool" },
  reclaim_locked: { status: 409, code: "reclaim_locked", messageKey: "errors.reclaimLocked" },
  request_pending: { status: 409, code: "request_pending", messageKey: "errors.requestPending" },
  rate_limited: { status: 429, code: "rate_limited", messageKey: "errors.rateLimited" },
  not_locked: { status: 409, code: "not_locked", messageKey: "errors.notLocked" },
  request_not_pending: { status: 409, code: "request_not_pending", messageKey: "errors.requestNotPending" },
  invalid_owner: { status: 422, code: "invalid_owner", messageKey: "errors.invalidOwner" },
  invalid_reason: { status: 422, code: "invalid_reason", messageKey: "errors.invalidReason" },
  invalid_decision: { status: 422, code: "invalid_decision", messageKey: "errors.invalidDecision" },
};

/** Matches only our own codes; never echoes other server text. */
export function poolErrorFromMessage(message: string | null | undefined): PoolErrorInfo | null {
  const m = (message ?? "").trim();
  return (POOL_ERROR_CODES as readonly string[]).includes(m) ? POOL_ERRORS[m as PoolErrorCode] : null;
}
