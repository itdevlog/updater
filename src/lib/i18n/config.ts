import en from "@/messages/en.json";
import ru from "@/messages/ru.json";

export const LOCALES = ["ru", "en"] as const;

export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "ru";

/** Cookie that stores the visitor's locale choice. */
export const LOCALE_COOKIE = "updater_locale";

export type Messages = Record<string, string>;

export type MessageVars = Record<string, string | number>;

const MESSAGES: Record<Locale, Messages> = { ru, en };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale];
}

/**
 * Picks the plural form of a message. Dictionary values use `one|few|many`
 * for Russian and `one|other` for English; plain messages have no separator.
 */
function pluralForm(locale: Locale, template: string, count: number): string {
  const forms = template.split("|");
  if (forms.length === 1) {
    return template;
  }

  const absolute = Math.abs(count);

  if (locale === "en") {
    return absolute === 1 ? forms[0] : (forms[1] ?? forms[0]);
  }

  const mod10 = absolute % 10;
  const mod100 = absolute % 100;

  if (mod10 === 1 && mod100 !== 11) {
    return forms[0];
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return forms[1] ?? forms[0];
  }
  return forms[2] ?? forms[1] ?? forms[0];
}

function interpolate(template: string, vars: MessageVars | undefined): string {
  if (vars === undefined) {
    return template;
  }

  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Translates a flat dictionary key for the given locale. Unknown keys fall
 * back to the key itself so missing translations are obvious in development.
 * Messages containing `|` and called with a numeric `count` use plural forms.
 */
export function t(locale: Locale, key: string, vars?: MessageVars): string {
  const template = getMessages(locale)[key] ?? key;

  if (typeof vars?.count === "number") {
    return interpolate(pluralForm(locale, template, vars.count), vars);
  }

  return interpolate(template, vars);
}
