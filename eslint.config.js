import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "**/*.d.ts"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      // AuditLog is append-only: no update/delete anywhere in code.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.property.name='auditLog'][property.name=/^(update|updateMany|delete|deleteMany|upsert)$/]",
          message: "AuditLog is append-only. Do not update or delete audit rows.",
        },
      ],
    },
  },
  {
    // Tests read loosely-typed JSON response bodies.
    files: ["**/test/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["packages/core/src/**/*.ts"],
    rules: {
      // core is pure domain logic: no I/O.
      "no-restricted-imports": [
        "error",
        {
          patterns: ["node:fs", "node:net", "node:http", "fs", "http", "@prisma/*", "pg-boss", "fastify"],
        },
      ],
    },
  },
);
