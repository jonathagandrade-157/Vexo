import nextConfig from "eslint-config-next";

/**
 * JON-222 rev4b — o servidor roda em UTC: data formatada sem fuso sai 3
 * horas adiantada (e no dia seguinte depois das 21h). Toda data para a
 * pessoa passa por `formatBrasilia` (lib/date/brasilia.ts). Estas regras
 * pegam as formas diretas; `tests/unit/brasilia-date-guard.test.ts` pega
 * as indiretas (variável com Date chamando toLocaleString sem moeda).
 */
const DATE_FORMAT_MESSAGE = "Formate datas com formatBrasilia (lib/date/brasilia.ts): o servidor roda em UTC.";

const eslintConfig = [
  ...nextConfig,
  {
    ignores: ["deliverables/**", "supabase/.branches/**", "supabase/.temp/**"],
  },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "features/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    ignores: ["lib/date/brasilia.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.property.name=/^toLocale(Date|Time)String$/]", message: DATE_FORMAT_MESSAGE },
        {
          selector: "CallExpression[callee.property.name='toLocaleString'][callee.object.type='NewExpression'][callee.object.callee.name='Date']",
          message: DATE_FORMAT_MESSAGE,
        },
        { selector: "NewExpression[callee.object.name='Intl'][callee.property.name='DateTimeFormat']", message: DATE_FORMAT_MESSAGE },
      ],
    },
  },
];

export default eslintConfig;
