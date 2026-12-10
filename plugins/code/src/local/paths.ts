/// <reference types="node" />
import path from "node:path";
import { localPaths } from "./paths-core";

export const { ancestors, gitPath, gitRelativePath, isFullLocalPath, join, nativePath,
  parentsWithin, pathKey, readWorktree, resolveGitPath, samePath } = localPaths(() => path);
