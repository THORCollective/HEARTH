/**
 * Serve-time cleanup of community-written hunt text before it reaches a
 * user's AI tool. Hidden characters are made visible rather than deleted, so
 * a hunt that is legitimately about them (H186: right-to-left override
 * filenames) still reads correctly, but nothing is invisible to the reader.
 */

// Characters that draw nothing or change layout. Keep in step with HIDDEN in
// scripts/check_hunt_injection.py, which flags the same ones in pull requests:
// C0/C1 controls (except tab, LF, CR), line/paragraph separators, Unicode's
// Default_Ignorable_Code_Point set (zero-width and bidi controls, fillers, ...),
// interlinear annotation marks, the blank braille cell, and Egyptian
// hieroglyph format controls.
const INVISIBLE =
  "[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C" +
  "\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u200B-\\u200F\\u2028-\\u202E" +
  "\\u2060-\\u206F\\u2800\\u3164\\uFEFF\\uFFA0\\uFFF0-\\uFFFB" +
  "\\u{13430}-\\u{1343F}\\u{1BCA0}-\\u{1BCA3}\\u{1D173}-\\u{1D17A}]";

// Variation selectors and Unicode tag characters can spell out whole hidden
// sentences ("ASCII smuggling"). Runs are replaced, not shown.
const SMUGGLED = "[\\uFE00-\\uFE0F\\u{E0000}-\\u{E0FFF}]+";

// Emoji legitimately contain a few of those: one presentation selector after a
// symbol, joiners between symbols, and keycaps. Everything in the symbol
// blocks is itself visible.
const SYMBOL =
  "[\\u00A9\\u00AE\\u203C\\u2049\\u2122\\u2139\\u2190-\\u21FF\\u2300-\\u23FF" +
  "\\u2460-\\u24FF\\u25A0-\\u27BF\\u2900-\\u297F\\u2B00-\\u2BFF\\u3030\\u303D" +
  "\\u3297\\u3299\\u{1F000}-\\u{1FAFF}]";
const EMOJI_UNIT = `${SYMBOL}(?:[\\uFE0E\\uFE0F]|[\\u{1F3FB}-\\u{1F3FF}])?`;
const EMOJI = `${EMOJI_UNIT}(?:\\u200D${EMOJI_UNIT})*|[0-9#*]\\uFE0F\\u20E3`;

// Emoji come first, so their own characters are consumed before the rest match.
const CLEAN = new RegExp(
  `(?<emoji>${EMOJI})|(?<smuggled>${SMUGGLED})|${INVISIBLE}`,
  "gu",
);

export const SHORT_MAX = 2_000;
export const LONG_MAX = 20_000;

/** Fields that legitimately hold long prose or queries. */
const LONG_FIELDS = new Set([
  "why",
  "notes",
  "references",
  "false_positive_notes",
  "query",
  "description",
]);

function codepoint(c: string): string {
  return `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`;
}

export function cleanText(text: string, max: number = SHORT_MAX): string {
  const visible = text.normalize("NFC").replace(CLEAN, (c, ...args) => {
    const { emoji, smuggled } = args.at(-1) as Record<string, string | undefined>;
    if (emoji) return c;
    return smuggled ? "[hidden characters removed]" : codepoint(c);
  });
  const chars = [...visible];
  return chars.length > max
    ? chars.slice(0, max).join("") + " …[truncated]"
    : visible;
}

/** Clean every string in a hunt, capping long prose fields at LONG_MAX. */
export function cleanDeep<T>(value: T, key = ""): T {
  if (typeof value === "string")
    return cleanText(value, LONG_FIELDS.has(key) ? LONG_MAX : SHORT_MAX) as T;
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v, key)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, cleanDeep(v, k)]),
    ) as T;
  return value;
}
