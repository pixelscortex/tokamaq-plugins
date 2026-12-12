import { createFunctions } from "@tokamaq/sdk";
import schema from "./schema";
export const { action, query, internalAction, internalMutation, internalQuery } =
  createFunctions(schema);
