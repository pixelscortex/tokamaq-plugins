export type Session = {
  readonly url: string;
  readonly token: string;
  readonly grant: string;
};

function secretForms(session?: Session, extra: readonly string[] = []) {
  const secrets = session ? [session.token, session.grant, ...extra] : extra;
  return [...new Set(secrets.filter(Boolean).flatMap((value) => [
    value, JSON.stringify(value).slice(1, -1),
  ]))].sort((a, b) => b.length - a.length);
}

function patternFor(values: string[], flags = "gu") {
  if (!values.length) return undefined;
  return new RegExp(values.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), flags);
}

export function mcpRedactor(session?: Session, extra?: readonly string[]) {
  const pattern = patternFor(secretForms(session, extra));
  return (text: string) => pattern ? text.replace(pattern, "[redacted]") : text;
}

export function mcpStreamRedactor(session?: Session, extra?: readonly string[]) {
  const forms = secretForms(session, extra);
  const pattern = patternFor(forms);
  const atCursor = patternFor(forms, "yu");
  const longest = forms[0]?.length ?? 0;
  let pending = "";
  return {
    push(piece: string) {
      const joined = pending + piece;
      // A report may end halfway through a surrogate pair.
      const end = /[\uD800-\uDBFF]$/.test(joined) ? joined.length - 1 : joined.length;
      const text = joined.slice(0, end);
      if (!atCursor) {
        pending = joined.slice(end);
        return text;
      }
      let output = "";
      let start = 0;
      let i = 0;
      while (i < end) {
        // Decide from the left: an incomplete longer match must take priority
        // over every complete match within it, including one at this position.
        if (end - i < longest) {
          const suffix = text.slice(i);
          if (forms.some((secret) => secret.length > suffix.length && secret.startsWith(suffix))) break;
        }
        atCursor.lastIndex = i;
        if (atCursor.test(text)) {
          output += text.slice(start, i) + "[redacted]";
          i = atCursor.lastIndex;
          start = i;
        } else {
          i += text.codePointAt(i)! > 0xFFFF ? 2 : 1;
        }
      }
      pending = joined.slice(i);
      return output + text.slice(start, i);
    },
    finish() {
      const remaining = pending;
      pending = "";
      return pattern ? remaining.replace(pattern, "[redacted]") : remaining;
    },
  };
}
