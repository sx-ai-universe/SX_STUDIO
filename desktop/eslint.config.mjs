// Only one rule on purpose: React hooks must run in the same order on every render.
// Breaking it crashes a page with "Minified React error #310" (e.g. a hook after an early `return`).
// `npm run build` runs this first, so such a page cannot be shipped again.
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { "react-hooks": reactHooks },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules: { "react-hooks/rules-of-hooks": "error" },
  },
];
