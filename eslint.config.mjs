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
    // One-shot scripts and self-checks: not shipped, not held to the app's rules.
    "scripts/**",
  ]),

  // Vendor-response parsing that predates the typed engines. The `any`s there
  // are real debt, tracked as warnings rather than errors so lint can gate the
  // build (Dockerfile) without first rewriting four files.
  {
    files: [
      "src/lib/engines/azureDocumentIntelligence.ts",
      "src/lib/engines/fillFieldsFromText.ts",
      "src/lib/simpleExtraction/consensusMerge.ts",
      "src/lib/simpleExtraction/ocrText.ts",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },

  // The tenancy boundary, enforced rather than remembered.
  //
  // db.ts exports two families: the scoped ones, which take a ReadScope and run
  // the read on the caller's own RLS-bound client, and two *Unscoped ones that
  // run under the service role and see every facility. The unscoped pair exists
  // only for the detached extraction pipeline, which has no session at all —
  // it writes results back tens of seconds after the response has gone out.
  //
  // In a route handler there is always a session, so reaching for an unscoped
  // read there is never right, and it is exactly the mistake that would be
  // invisible in single-facility testing. Autocomplete offers both names side by
  // side; this makes picking the wrong one a lint error instead of a leak.
  {
    files: ["src/app/**/*.ts", "src/app/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@/lib/db",
              importNames: ["getRequisitionUnscoped", "updateRequisitionUnscoped"],
              message:
                "Route handlers must use the scoped getRequisition(scope, id) / updateRequisition(scope, id, patch). The Unscoped variants bypass row level security and exist for the detached extraction pipeline only.",
            },
            {
              name: "@/lib/supabase",
              importNames: ["supabase"],
              message:
                "Route handlers must not reach the service-role client directly — it bypasses row level security. Use @/lib/db with a ReadScope from requireScope().",
            },
          ],
        },
      ],
    },
  },
]);

export default eslintConfig;
