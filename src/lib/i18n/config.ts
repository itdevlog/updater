import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

export const LOCALES = ["ru", "en"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "ru";
export const LOCALE_COOKIE = "updater_locale";

/** Flat dot-separated message keys to translated strings. */
export type Messages = Record<string, string>;

export type TranslateValues = Record<string, string | number>;

const DICTIONARIES: Record<Locale, Messages> = { ru, en };

const pluralRules = new Map<Locale, Intl.PluralRules>();

const PLACEHOLDER = /\{([a-zA-Z0-9_]+)\}/g;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/**
 * Cookie values are untrusted and therefore accepted only when they are an
 * exact supported locale. Otherwise the persisted setting wins, then `ru`.
 */
export function resolveLocale(cookieLocale: unknown, persistedLocale: unknown): Locale {
  if (isLocale(cookieLocale)) {
    return cookieLocale;
  }
  if (isLocale(persistedLocale)) {
    return persistedLocale;
  }
  return DEFAULT_LOCALE;
}

export function getMessages(locale: Locale): Messages {
  return DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
}

/**
 * Flattens nested dictionaries to the dot-separated key form used by the
 * shipped dictionaries. It also accepts already flat dictionaries unchanged.
 */
export function flattenKeys(value: unknown, prefix = ""): string[] {
  if (typeof value === "string") {
    return prefix.length > 0 ? [prefix] : [];
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [];
  }

  return Object.entries(value).flatMap(([key, child]) =>
    flattenKeys(child, prefix.length > 0 ? `${prefix}.${key}` : key),
  );
}

/**
 * Translates a key with `{name}` interpolation. Plural keys use the
 * `zero`/`one`/`few`/`many`/`other` suffixes selected by `Intl.PluralRules`.
 * Missing messages return the key, and missing variables leave their
 * placeholders untouched so the defect is visible instead of rendering
 * `undefined`.
 */
export function t(locale: Locale, key: string, vars: TranslateValues = {}): string {
  return translate(locale, key, vars, getMessages(locale));
}

/** Translator variant used by the client provider with its serialized dictionary. */
export function translate(
  locale: Locale,
  key: string,
  vars: TranslateValues,
  messages: Messages,
): string {
  const template = resolveTemplate(messages, locale, key, vars);

  return interpolate(template, vars);
}

export function formatDate(
  value: Date | number | string,
  locale: Locale,
  timezone: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: timezone }).format(
    value instanceof Date ? value : new Date(value),
  );
}

function resolveTemplate(
  messages: Messages,
  locale: Locale,
  key: string,
  vars: TranslateValues,
): string {
  const count = vars.count;

  if (typeof count === "number" && Number.isFinite(count)) {
    if (count === 0) {
      const zero = readMessage(messages, `${key}.zero`);
      if (zero !== undefined) {
        return zero;
      }
    }

    const category = getPluralRules(locale).select(count);
    const selected = readMessage(messages, `${key}.${category}`);
    if (selected !== undefined) {
      return selected;
    }

    const other = readMessage(messages, `${key}.other`);
    if (other !== undefined) {
      return other;
    }
  }

  return readMessage(messages, key) ?? key;
}

function getPluralRules(locale: Locale): Intl.PluralRules {
  let rules = pluralRules.get(locale);
  if (rules === undefined) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules;
}

function readMessage(messages: unknown, key: string): string | undefined {
  if (messages === null || typeof messages !== "object") {
    return undefined;
  }

  if (Object.hasOwn(messages, key)) {
    const direct = (messages as Record<string, unknown>)[key];
    if (typeof direct === "string") {
      return direct;
    }
  }

  let current: unknown = messages;
  for (const segment of key.split(".")) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  return typeof current === "string" ? current : undefined;
}

function interpolate(template: string, vars: TranslateValues): string {
  return template.replace(PLACEHOLDER, (placeholder, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : placeholder,
  );
}
