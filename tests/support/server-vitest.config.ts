import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [],
    fileParallelism: false,
    disableConsoleIntercept: true,
  },
});
