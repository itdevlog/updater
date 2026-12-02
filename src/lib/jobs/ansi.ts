import { AnsiUp } from "ansi_up";

/**
 * ANSI escape sequences are rendered to spans only after the surrounding text
 * has been HTML-escaped. Log output is untrusted remote command output, so it
 * must never be inserted into the DOM as markup.
 */
const ANSI_PATTERN = new RegExp(
  [
    // CSI: colors, cursor movement, erase-in-line and other control sequences.
    "\\u001b\\[[0-?]*[ -/]*[@-~]",
    // OSC: window title, hyperlinks and other operating-system commands.
    "\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)",
    // A single- or two-character escape sequence.
    "\\u001b[@-_]",
  ].join("|"),
  "g",
);

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Safe HTML for display; ansi_up escapes all non-ANSI markup itself. */
export function ansiToHtml(text: string): string {
  const ansi = new AnsiUp();
  ansi.escape_html = true;
  ansi.use_classes = false;

  return ansi.ansi_to_html(text);
}

/** Plain text for clipboard and download without terminal control codes. */
export function ansiToPlainText(text: string): string {
  return stripAnsi(text);
}
