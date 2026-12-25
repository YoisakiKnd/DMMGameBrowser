const path = require("path");

/**
 * Metro config supporting monorepo workspace package `@dgb/shared-ts`.
 */
module.exports = {
  watchFolders: [path.resolve(__dirname, "../../packages/shared-ts")],
  resolver: {
    extraNodeModules: {
      "@dgb/shared-ts": path.resolve(__dirname, "../../packages/shared-ts/src"),
    },
  },
};
