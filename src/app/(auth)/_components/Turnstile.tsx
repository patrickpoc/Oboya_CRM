"use client";

import { useEffect, useImperativeHandle, useRef } from "react";
import { useLocale, useTranslations } from "next-intl";

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loader: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loader ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile"));
    script.onerror = () => reject(new Error("turnstile"));
    document.head.appendChild(script);
  }).catch((err) => {
    loader = null;
    throw err;
  });
  return loader;
}

const LANGUAGES: Record<string, string> = {
  en: "en",
  "pt-BR": "pt-br",
  es: "es",
  "zh-CN": "zh-cn",
};

export type TurnstileHandle = { reset: () => void };

type Props = {
  siteKey: string | null;
  onToken: (token: string | null) => void;
  onError: () => void;
  onExpire?: () => void;
  ref?: React.Ref<TurnstileHandle>;
};

/** Renders nothing without a site key. Tokens are single use: call reset() after every attempt. */
export function Turnstile({ siteKey, onToken, onError, onExpire, ref }: Props) {
  const t = useTranslations("auth");
  const locale = useLocale();
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const callbacks = useRef({ onToken, onError, onExpire });

  useEffect(() => {
    callbacks.current = { onToken, onError, onExpire };
  });

  useImperativeHandle(ref, () => ({
    reset: () => {
      callbacks.current.onToken(null);
      if (widgetId.current !== null) window.turnstile?.reset(widgetId.current);
    },
  }));

  useEffect(() => {
    if (!siteKey || !container.current) return;
    let cancelled = false;
    const el = container.current;
    loadTurnstile()
      .then((api) => {
        if (cancelled) return;
        widgetId.current = api.render(el, {
          sitekey: siteKey,
          language: LANGUAGES[locale] ?? "auto",
          size: "flexible",
          theme: "light",
          callback: (token: string) => callbacks.current.onToken(token),
          "expired-callback": () => {
            callbacks.current.onToken(null);
            callbacks.current.onExpire?.();
          },
          "error-callback": () => {
            callbacks.current.onToken(null);
            callbacks.current.onError();
          },
        });
      })
      .catch(() => {
        if (!cancelled) callbacks.current.onError();
      });
    return () => {
      cancelled = true;
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, locale]);

  if (!siteKey) return null;
  return <div ref={container} role="group" aria-label={t("captchaLabel")} className="w-full" />;
}
