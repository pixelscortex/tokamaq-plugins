import type { Field, Section, Value } from "../contracts";

/** One group per plugin, by name. Two providers of one plugin share a group; the first field with a key wins. */
export function groupSections<T extends Section>(sections: readonly T[]): (T & { fields: readonly Field[] })[] {
  const groups = new Map<string, T>();
  for (const item of sections) {
    const known = groups.get(item.id);
    if (!known) groups.set(item.id, item);
    else groups.set(item.id, {
      ...known, fields: [...known.fields, ...item.fields.filter((field) => !known.fields.some((other) => other.key === field.key))],
    });
  }
  return [...groups.values()].filter((item) => item.fields.length).sort((a, b) => a.name.localeCompare(b.name));
}

/** The value as it is saved; throws a sentence for the person when the field cannot hold it. */
export function checkValue(field: Field, value: Value): Value {
  switch (field.type) {
    case "switch":
      if (typeof value !== "boolean") throw new Error(`${field.title} is on or off.`);
      return value;
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field.title} must be a number.`);
      if (field.min !== undefined && value < field.min) throw new Error(`${field.title} must be at least ${field.min}.`);
      if (field.max !== undefined && value > field.max) throw new Error(`${field.title} must be at most ${field.max}.`);
      return value;
    }
    case "choice":
      if (!field.options.some((option) => option.value === value)) throw new Error(`Choose one of the options for ${field.title}.`);
      return value;
    default: {
      if (typeof value !== "string") throw new Error(`${field.title} must be text.`);
      const text = value.trim();
      if (!text || text.length > 4096 || /[\0\r\n]/.test(text)) throw new Error(`${field.title} must be one line of text.`);
      return text;
    }
  }
}
