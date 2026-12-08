import { createFunctions } from "@tokamaq/sdk";
import schema from "./schema";

export const { action, query, mutation, internalAction, internalQuery, internalMutation } =
  createFunctions(schema);
