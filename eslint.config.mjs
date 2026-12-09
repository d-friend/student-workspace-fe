import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored JSXGraph build (copied by scripts/copy-vendor.mjs).
    "public/vendor/**",
  ]),
  // Layering (docs/architecture.md): app/ -> features/ -> shared/. Imports only point down.
  {
    files: ["src/shared/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["@/features/**", "@/app/**", "**/features/**", "**/app/**"], message: "shared/ must not import from features/ or app/." }] }],
    },
  },
  {
    files: ["src/features/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["@/app/**", "**/app/**"], message: "features/ must not import from app/: routes import features, never the reverse." }] }],
    },
  },
]);

export default eslintConfig;
