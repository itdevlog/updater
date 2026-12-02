"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { translate, type Locale, type Messages, type TranslateValues } from "./config";

export interface I18nContextValue {
  locale: Locale;
  messages: Messages;
  t: (key: string, vars?: TranslateValues) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Messages;
  children: ReactNode;
}) {
  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      messages,
      t: (key, vars) => translate(locale, key, vars ?? {}, messages),
    }),
    [locale, messages],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);

  if (context === null) {
    throw new Error("useI18n must be used inside I18nProvider");
  }

  return context;
}
