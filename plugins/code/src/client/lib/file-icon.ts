import {
  mdiBookOpenBlankVariantOutline,
  mdiCodeBraces,
  mdiCodeTags,
  mdiConsole,
  mdiDatabaseOutline,
  mdiDocker,
  mdiFileDocumentOutline,
  mdiFileOutline,
  mdiGit,
  mdiImageOutline,
  mdiLanguageCss3,
  mdiLanguageGo,
  mdiLanguageMarkdownOutline,
  mdiLanguagePython,
  mdiLanguageRust,
  mdiLockOutline,
  mdiPackageVariantClosed,
  mdiReact,
  mdiScaleBalance,
  mdiTuneVariant,
} from "@mdi/js";
import { detectLanguage } from "../../shared/files";

const closedFolder =
  "M2 6a3 3 0 0 1 3-3h4.3c1 0 1.8.4 2.5 1.1L13.7 6H19a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3ZM5 5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-6.1l-2.5-2.5a1.5 1.5 0 0 0-1.1-.5Z";
const openFolder =
  "M1.5 6a3 3 0 0 1 3-3h4.3c1 0 1.8.4 2.5 1.1L13.2 6H18a3 3 0 0 1 3 3h-2a1 1 0 0 0-1-1h-5.6L10 5.5A1.6 1.6 0 0 0 8.8 5H4.5a1 1 0 0 0-1 1v11l2.2-5.3a2 2 0 0 1 1.9-1.2H22a1 1 0 0 1 .95 1.35l-2.5 6.3A3 3 0 0 1 17.7 20H4.5a3 3 0 0 1-3-3Z";

export function folderIcon(open: boolean): string {
  return open ? openFolder : closedFolder;
}

const badge = "M6 2H18Q22 2 22 6V18Q22 22 18 22H6Q2 22 2 18V6Q2 2 6 2Z";
const letterS =
  "M19.6 11.4C18.9 10.3 17.8 9.8 16.3 9.8C14.3 9.8 13 11 13 12.6C13 16 17.8 15.1 17.8 16.9C17.8 18.2 15.1 18.5 14 16.5L12.5 17.6C13.2 19 14.6 19.8 16.4 19.8C18.4 19.8 19.9 18.7 19.9 16.8C19.9 13.4 15.1 14.1 15.1 12.5C15.1 11.3 17.3 11.2 18.1 12.5Z";

const languageIcons: Readonly<Record<string, string>> = {
  bash: mdiConsole,
  css: mdiLanguageCss3,
  go: mdiLanguageGo,
  html: mdiCodeTags,
  javascript: badge + "M9.5 10V16.4C9.5 18.3 7.5 18.5 6.7 16.7L5 17.8C6.6 21.2 11.6 20.2 11.6 16.5V10Z" + letterS,
  json: mdiCodeBraces,
  markdown: mdiLanguageMarkdownOutline,
  python: mdiLanguagePython,
  rust: mdiLanguageRust,
  sql: mdiDatabaseOutline,
  toml: mdiTuneVariant,
  tsx: mdiReact,
  typescript: badge + "M5 10V12H7.5V19.5H9.6V12H12V10Z" + letterS,
  yaml: mdiTuneVariant,
};

export function fileIcon(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "readme" || lower === "readme.md") return mdiBookOpenBlankVariantOutline;
  if (lower.endsWith(".jsx")) return mdiReact;
  if (lower === "dockerfile") return mdiDocker;
  if (lower === "license") return mdiScaleBalance;
  if (lower === "package.json" || lower === "cargo.toml") return mdiPackageVariantClosed;
  if (lower.endsWith(".lock") || lower === "package-lock.json") return mdiLockOutline;
  if (/^\.git(ignore|attributes|modules|config|-.+)$/.test(lower)) return mdiGit;
  if (/\.(png|jpe?g|gif|svg|webp|ico|avif)$/.test(lower)) return mdiImageOutline;
  if (/\.(txt|log)$/.test(lower)) return mdiFileDocumentOutline;
  return languageIcons[detectLanguage(name)] ?? mdiFileOutline;
}
