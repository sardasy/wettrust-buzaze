/** @type {import('dependency-cruiser').IConfiguration} */
const M7_ALLOWED = {
  "excel-io": [],
  "item-master": ["excel-io"],
  approval: [],
  bom: ["item-master", "approval", "excel-io"],
  "supply-rule": ["item-master", "approval"],
  "production-order": [],
  mrp: ["bom", "item-master", "supply-rule", "production-order"],
  consumption: ["mrp", "production-order", "supply-rule", "item-master", "excel-io"],
  "planning-app": ["production-order", "mrp", "consumption", "approval", "bom", "supply-rule", "item-master", "excel-io"],
  release: [],
  "ecount-recon": ["release", "excel-io"],
  recall: ["release"],
  "quality-incident": ["release"],
  "order-intake": [],
};

const M7_BOUNDARY_RULES = Object.keys(M7_ALLOWED).map((m) => {
  const ok = [m, "shared", ...M7_ALLOWED[m]].map((x) => x.replace("-", "\\-")).join("|");
  return {
    name: `m7-boundary-${m}`,
    comment: `M7 FF-06/FF-20: m7/${m}은(는) ${M7_ALLOWED[m].join(", ") || "다른 업무 모듈 없이"}만 의존할 수 있습니다`,
    severity: "error",
    from: { path: `^src/modules/m7/${m}/` },
    to: { path: "^src/modules/m7/", pathNot: `^src/modules/m7/(${ok})/` },
  };
});

module.exports = {
  forbidden: [
    ...M7_BOUNDARY_RULES,
    {
      name: "m7-production-order-imports-nothing",
      comment: "M7 FF-20: m7/production-order는 다른 업무 모듈을 import하지 않습니다(shared 포함 금지)",
      severity: "error",
      from: { path: "^src/modules/m7/production-order/" },
      to: { path: "^src/modules/m7/", pathNot: "^src/modules/m7/production-order/" },
    },
    {
      name: "m7-public-api-only",
      comment: "M7: 다른 모듈은 index.ts(공개 API)로만 접근합니다. infra는 planning-app/infra만 허용",
      severity: "error",
      from: { path: "^src/modules/m7/([^/]+)/", pathNot: "^src/modules/m7/planning-app/infra/" },
      to: {
        path: "^src/modules/m7/([^/]+)/.+",
        pathNot: ["^src/modules/m7/$1/", "^src/modules/m7/[^/]+/index\\.ts$", "^src/modules/m7/shared/"],
      },
    },
    {
      name: "m7-excel-io-no-db",
      comment: "M7 FF-06: excel-io는 DB를 모릅니다",
      severity: "error",
      from: { path: "^src/modules/m7/excel-io/" },
      to: { path: "(@prisma|node_modules/pg/|node_modules/\\.prisma)" },
    },
    {
      name: "m7-domain-no-db-client",
      comment: "M7 계산·검증 모듈은 DB 클라이언트를 import하지 않습니다(어댑터는 infra에)",
      severity: "error",
      from: { path: "^src/modules/m7/(?!.*/infra/)" },
      to: { path: "(@prisma/client|node_modules/pg/)" },
    },
    {
      name: "m7-no-one-imports-planning-app",
      comment: "M7 조립 계층(planning-app)은 내부 하위 모듈이 import하지 않습니다",
      severity: "error",
      from: { path: "^src/modules/m7/(?!planning-app/)" },
      to: { path: "^src/modules/m7/planning-app/" },
    },
    {
      name: "closing-procurement-not-to-m7-mrp-consumption",
      comment: "M7 FF-20: 기존 매입 마감·발주 슬라이스는 m7/mrp·m7/consumption을 직접 import하지 않습니다",
      severity: "error",
      from: { path: "^src/modules/(closing|procurement)/" },
      to: { path: "^src/modules/m7/(mrp|consumption)/" },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies are forbidden across all source modules.",
      from: {},
      to: { circular: true },
    },
    {
      name: "ecount-adapter-encapsulation",
      severity: "error",
      comment:
        "Modules outside ecount-adapter may only import from src/modules/ecount-adapter/index.ts (public API).",
      from: {
        pathNot: "^src/modules/ecount-adapter",
      },
      to: {
        path: "^src/modules/ecount-adapter/(?!index\\.ts$)",
      },
    },
    {
      name: "ecount-adapter-independence",
      severity: "error",
      comment:
        "ecount-adapter must remain completely isolated from domain modules, Prisma, and Next.js app layer so it can be swapped to Open API cleanly.",
      from: {
        path: "^src/modules/ecount-adapter",
      },
      to: {
        path: "^src/(modules/(closing|hometax|master)|app|lib)",
      },
    },
    {
      name: "no-direct-ecount-in-app",
      severity: "error",
      comment:
        "UI and API routes (src/app) must not import ecount-adapter directly; go through domain service (src/modules/closing).",
      from: {
        path: "^src/app",
      },
      to: {
        path: "^src/modules/ecount-adapter",
      },
    },
    {
      name: "hometax-independence",
      severity: "error",
      comment:
        "hometax parser module must not depend on ecount-adapter, closing, app, or Prisma.",
      from: {
        path: "^src/modules/hometax",
      },
      to: {
        path: "^src/(modules/(ecount-adapter|closing)|app|lib)",
      },
    },
    {
      name: "master-independence",
      severity: "error",
      comment:
        "master module must not depend on ecount-adapter, hometax, closing, or app.",
      from: {
        path: "^src/modules/master",
      },
      to: {
        path: "^src/(modules/(ecount-adapter|hometax|closing)|app)",
      },
    },
    {
      name: "closing-only-public-module-imports",
      severity: "error",
      comment:
        "closing module may only import public entry points (index.ts) of master/ecount-adapter/hometax, and strictly readonly.ts for procurement & allocation.",
      from: {
        path: "^src/modules/closing",
      },
      to: {
        path: "^src/modules/(ecount-adapter|hometax|master)/(?!index\\.ts$)",
      },
    },
    {
      name: "closing-no-direct-statement-import",
      severity: "error",
      comment:
        "ADR-001: closing reads ONLY confirmed allocations (via allocation/readonly.ts), never raw statement module directly.",
      from: {
        path: "^src/modules/closing",
      },
      to: {
        path: "^src/modules/statement",
      },
    },
    {
      name: "closing-allocation-readonly",
      severity: "error",
      comment:
        "ADR-001: closing module has strictly READ-ONLY access to confirmed allocations via src/modules/allocation/readonly.ts only.",
      from: {
        path: "^src/modules/closing",
      },
      to: {
        path: "^src/modules/allocation/(?!readonly\\.ts$)",
      },
    },
    {
      name: "closing-procurement-readonly",
      severity: "error",
      comment:
        "closing module has strictly READ-ONLY access to procurement (orders & receipts) via src/modules/procurement/readonly.ts only.",
      from: {
        path: "^src/modules/closing",
      },
      to: {
        path: "^src/modules/procurement/(?!readonly\\.ts$)",
      },
    },
    {
      name: "procurement-independence",
      severity: "error",
      comment:
        "ADR-001: procurement module must not depend on statement, allocation, closing, hometax, or Next.js app layer.",
      from: {
        path: "^src/modules/procurement",
      },
      to: {
        path: "^src/(modules/(statement|allocation|closing|hometax)|app)",
      },
    },
    {
      name: "procurement-only-public-sibling-imports",
      severity: "error",
      comment:
        "procurement may only import public index.ts of master or ecount-adapter.",
      from: {
        path: "^src/modules/procurement",
      },
      to: {
        path: "^src/modules/(master|ecount-adapter)/(?!index\\.ts$)",
      },
    },
    {
      name: "statement-independence",
      severity: "error",
      comment:
        "ADR-001: statement module (procurement <- statement <- allocation <- closing) must not depend on allocation, closing, ecount-adapter, hometax, or app.",
      from: {
        path: "^src/modules/statement",
      },
      to: {
        path: "^src/(modules/(allocation|closing|ecount-adapter|hometax)|app)",
      },
    },
    {
      name: "allocation-independence",
      severity: "error",
      comment:
        "ADR-001: allocation module must not depend on closing, ecount-adapter, hometax, or app.",
      from: {
        path: "^src/modules/allocation",
      },
      to: {
        path: "^src/(modules/(closing|ecount-adapter|hometax)|app)",
      },
    },
    {
      name: "allocation-only-public-sibling-imports",
      severity: "error",
      comment:
        "allocation may only import public index.ts (or readonly.ts) of master, procurement, and statement.",
      from: {
        path: "^src/modules/allocation",
      },
      to: {
        path: "^src/modules/(master|procurement|statement)/(?!(index|readonly)\\.ts$)",
      },
    },
    {
      name: "evidence-no-business-modules",
      severity: "error",
      comment:
        "ADR-002 (5장 #11): evidence module must not import any business domain modules or Next.js app layer.",
      from: {
        path: "^src/modules/evidence",
      },
      to: {
        path: "^src/(modules/(?!evidence)|app)",
      },
    },
    {
      name: "no-upstream-to-billing-request",
      severity: "error",
      comment:
        "ADR-002 (5장 #11): procurement, statement, and allocation must never import billing-request.",
      from: {
        path: "^src/modules/(procurement|statement|allocation)",
      },
      to: {
        path: "^src/modules/billing-request",
      },
    },
    {
      name: "closing-billing-request-readonly",
      severity: "error",
      comment:
        "ADR-002: closing may only access billing-request via src/modules/billing-request/readonly.ts and must not import evidence directly.",
      from: {
        path: "^src/modules/closing",
      },
      to: {
        path: "^src/modules/(billing-request/(?!readonly\\.ts$)|evidence)",
      },
    },
    {
      name: "billing-request-independence",
      severity: "error",
      comment:
        "ADR-002: billing-request must not import closing, ecount-adapter, or Next.js app layer.",
      from: {
        path: "^src/modules/billing-request",
      },
      to: {
        path: "^src/(modules/(closing|ecount-adapter)|app)",
      },
    },
    {
      name: "billing-request-only-public-sibling-imports",
      severity: "error",
      comment:
        "ADR-002: billing-request may only import public index.ts or readonly.ts of sibling modules.",
      from: {
        path: "^src/modules/billing-request",
      },
      to: {
        path: "^src/modules/(evidence|hometax|master|allocation|statement)/(?!(index|readonly)\\.ts$)",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      mainFields: ["main", "types", "typings"],
    },
  },
};
