import type {} from "@tokamaq/sdk/web";
import type { Company } from "./addresses";
import { claude } from "./claude";
import type { SignInCompany } from "./company";
import { google } from "./google";
import { openai } from "./openai";

/** Each company's sign-in by the name stored in `subscriptions.company` and `signIns.company`. */
export const companies: Record<Company, SignInCompany> = { anthropic: claude, openai, google };
