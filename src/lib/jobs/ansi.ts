import { AnsiUp } from "ansi_up";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
};

/** Escapes every HTML metacharacter before any markup is produced. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

/**
 * Converts ANSI colour sequences to HTML. The whole input is escaped first and
 * `ansi_up` escaping is disabled, so log content can never inject markup while
 * colour spans are still rendered.
 */
export function renderAnsiToHtml(text: string): string {
  if (text === "") {
    return "";
  }

  const ansi = new AnsiUp();
  ansi.escape_html = false;
  return ansi.ansi_to_html(escapeHtml(text));
}
