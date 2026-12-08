import { validate, type JsonValue, type ValidatorDescription } from "@tokamaq/sdk";

export function isThreadId(shape: ValidatorDescription): boolean {
  return (shape.kind === "id" && (shape.table === "threads" || shape.table === "chat.threads")) ||
    (shape.kind === "ref" && shape.table === "chat.threads");
}

export function threadArgument(name: string, shape: ValidatorDescription): ValidatorDescription {
  if (name !== "thread" && name !== "threadId") return shape;
  if (shape.kind === "optional") return { kind: "optional", inner: threadArgument(name, shape.inner) };
  return shape.kind === "string" ? { kind: "id", table: "threads" } : shape;
}

function threadShape(shape: ValidatorDescription, optional: boolean): ValidatorDescription {
  if (isThreadId(shape)) return { kind: "id", table: "threads" };
  switch (shape.kind) {
    case "object":
      return { kind: "object", fields: Object.fromEntries(Object.entries(shape.fields).map(([name, field]) =>
        [name, optional && isThreadId(field) ? { kind: "optional", inner: threadShape(field, optional) } : threadShape(field, optional)])) };
    case "array":
      return { kind: "array", item: threadShape(shape.item, optional) };
    case "optional":
      return { kind: "optional", inner: threadShape(shape.inner, optional) };
    case "union":
      return { kind: "union", members: shape.members.map((member) => threadShape(member, optional)) };
    default:
      return shape;
  }
}

function matches(shape: ValidatorDescription, value: JsonValue) {
  try {
    validate(threadShape(shape, true), value);
    return true;
  } catch {
    return false;
  }
}

function bind(shape: ValidatorDescription, value: JsonValue | undefined, threadId: string): JsonValue | undefined {
  if (isThreadId(shape)) {
    if (value !== undefined && value !== threadId) throw new Error("Tool arguments name another thread.");
    return threadId;
  }
  switch (shape.kind) {
    case "optional":
      return bind(shape.inner, value, threadId);
    case "object":
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(Object.entries(shape.fields).flatMap(([name, field]) => {
        const updated = bind(field, Object.hasOwn(value, name) ? value[name] : undefined, threadId);
        return updated === undefined ? [] : [[name, updated]];
      }));
    case "array":
      return Array.isArray(value) ? value.map((entry) => bind(shape.item, entry, threadId)!) : value;
    case "union": {
      if (value === undefined) return value;
      const candidates = shape.members.filter((member) => matches(member, value));
      // Overlapping branches may not bypass a thread restriction from another matching branch.
      const bound = candidates.map((member) => bind(member, value, threadId));
      if (bound.length > 1 && bound.some((entry) => JSON.stringify(entry) !== JSON.stringify(bound[0])))
        throw new Error("Tool arguments match conflicting thread scopes.");
      return bound[0] ?? value;
    }
    default:
      return value;
  }
}

export function bindThreadArguments(shape: ValidatorDescription, args: JsonValue, threadId: string): JsonValue {
  if (shape.kind === "object") {
    shape = { kind: "object", fields: Object.fromEntries(Object.entries(shape.fields).map(
      ([name, field]) => [name, threadArgument(name, field)],
    )) };
  }
  validate(threadShape(shape, true), args);
  const bound = bind(shape, args, threadId)!;
  validate(threadShape(shape, false), bound);
  return bound;
}
