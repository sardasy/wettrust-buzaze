"use client";

import React, { useEffect, useState } from "react";
import {
  BarChart3,
  ChevronDown,
  ChevronRight,
  Factory,
  FileSearch,
  Globe,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Package,
  ShieldCheck,
  ShoppingCart,
  Truck,
  X,
} from "lucide-react";

export type NavKey =
  | "executive"
  | "sales-orders"
  | "sales-report"
  | "prod-orders"
  | "prod-schedule"
  | "prod-delays"
  | "purch-orders"
  | "purch-unreceived"
  | "purch-consigned"
  | "purch-closing"
  | "logi-transfer"
  | "logi-shipments"
  | "logi-stock-diff"
  | "export-invoice"
  | "export-packing"
  | "qa-pending"
  | "qa-lot"
  | "docs-search";

export interface NavCounts {
  orders?: number;
  overdue?: number;
  closingMatched?: number;
  closingTotal?: number;
  bomCount?: number;
  prodOrderCount?: number;
  pendingPostings?: number;
  openIssues?: number;
}

interface NavLeaf {
  key: NavKey;
  label: string;
  planned?: boolean;
  badge?: (c: NavCounts) => string | number | null;
}

interface NavGroup {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  key?: NavKey; // standalone leaf when no children
  children?: NavLeaf[];
}

export const NAV_TREE: NavGroup[] = [
  {
    id: "executive",
    label: "경영현황",
    icon: LayoutDashboard,
    key: "executive",
  },
  {
    id: "sales",
    label: "영업관리",
    icon: BarChart3,
    children: [
      { key: "sales-orders", label: "주문현황" },
      { key: "sales-report", label: "매출보고", planned: true },
    ],
  },
  {
    id: "production",
    label: "생산관리",
    icon: Factory,
    children: [
      {
        key: "prod-orders",
        label: "생산발주현황",
        badge: (c) => (c.bomCount ? `BOM ${c.bomCount}` : null),
      },
      {
        key: "prod-schedule",
        label: "생산일정",
        badge: (c) => (c.prodOrderCount ? c.prodOrderCount : null),
      },
      {
        key: "prod-delays",
        label: "납기지연현황",
        badge: (c) => (c.overdue ? c.overdue : null),
      },
    ],
  },
  {
    id: "purchasing",
    label: "구매관리",
    icon: ShoppingCart,
    children: [
      {
        key: "purch-orders",
        label: "부자재 발주",
        badge: (c) => (c.orders ? c.orders : null),
      },
      {
        key: "purch-unreceived",
        label: "미입고현황",
        badge: (c) => (c.overdue ? c.overdue : null),
      },
      {
        key: "purch-consigned",
        label: "사급재고 대조",
        badge: (c) => (c.pendingPostings ? c.pendingPostings : null),
      },
      {
        key: "purch-closing",
        label: "매입마감",
        badge: (c) => (c.closingTotal ? `${c.closingMatched ?? 0}/${c.closingTotal}` : null),
      },
    ],
  },
  {
    id: "logistics",
    label: "물류관리",
    icon: Truck,
    children: [
      { key: "logi-transfer", label: "창고이동 (세종→제조소)" },
      { key: "logi-shipments", label: "출하보고 변환" },
      {
        key: "logi-stock-diff",
        label: "월말 재고대조",
        badge: (c) => (c.openIssues ? c.openIssues : null),
      },
    ],
  },
  {
    id: "export",
    label: "수출관리",
    icon: Globe,
    children: [
      { key: "export-invoice", label: "인보이스", planned: true },
      { key: "export-packing", label: "패킹리스트", planned: true },
    ],
  },
  {
    id: "quality",
    label: "품질관리",
    icon: ShieldCheck,
    children: [
      { key: "qa-pending", label: "입고·검사 수신기록" },
      { key: "qa-lot", label: "LOT 추적" },
    ],
  },
  {
    id: "docs",
    label: "문서검색",
    icon: FileSearch,
    key: "docs-search",
  },
];

export function getNavMeta(active: NavKey): { group: string; label: string; planned?: boolean } {
  for (const g of NAV_TREE) {
    if (g.key === active) return { group: "Wettrust 업무관리 시스템", label: g.label };
    const leaf = g.children?.find((c) => c.key === active);
    if (leaf) return { group: g.label, label: leaf.label, planned: leaf.planned };
  }
  return { group: "Wettrust 업무관리 시스템", label: "경영현황" };
}

export interface ShellAuthState {
  checked: boolean;
  authenticated: boolean;
  userId: string | null;
}

interface Props {
  activeNav: NavKey;
  onSelectNav: (key: NavKey) => void;
  counts: NavCounts;
  headerRight?: React.ReactNode;
  onAuthChange?: (auth: ShellAuthState) => void;
  children: React.ReactNode;
}

export function WettrustAppShell({
  activeNav,
  onSelectNav,
  counts,
  headerRight,
  onAuthChange,
  children,
}: Props) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [authState, setAuthState] = useState<{
    checked: boolean;
    authenticated: boolean;
    userId: string | null;
    demoLoginEnabled: boolean;
    passwordLoginEnabled: boolean;
  }>({
    checked: false,
    authenticated: false,
    userId: null,
    demoLoginEnabled: false,
    passwordLoginEnabled: false,
  });
  const [loginId, setLoginId] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const meta = getNavMeta(activeNav);

  useEffect(() => {
    onAuthChange?.({
      checked: authState.checked,
      authenticated: authState.authenticated,
      userId: authState.authenticated ? authState.userId : null,
    });
  }, [authState.checked, authState.authenticated, authState.userId, onAuthChange]);

  useEffect(() => {
    let active = true;
    fetch("/api/m7/auth/session", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (s) => {
        if (!active || !s) return;
        if (s.authenticated) {
          setAuthState({
            checked: true,
            authenticated: true,
            userId: s.userId ?? null,
            demoLoginEnabled: Boolean(s.demoLoginEnabled),
            passwordLoginEnabled: Boolean(s.passwordLoginEnabled),
          });
          return;
        }
        if (s.demoLoginEnabled) {
          const demoRes = await fetch("/api/m7/auth/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
          if (active && demoRes.ok) {
            const d = await demoRes.json();
            setAuthState({
              checked: true,
              authenticated: true,
              userId: d.userId,
              demoLoginEnabled: true,
              passwordLoginEnabled: Boolean(s.passwordLoginEnabled),
            });
            return;
          }
        }
        if (active) {
          setAuthState({
            checked: true,
            authenticated: false,
            userId: null,
            demoLoginEnabled: Boolean(s.demoLoginEnabled),
            passwordLoginEnabled: Boolean(s.passwordLoginEnabled),
          });
        }
      })
      .catch(() => {
        if (active) {
          setAuthState((prev) => ({ ...prev, checked: true }));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await fetch("/api/m7/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: loginId.trim(), password: loginPassword }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoginError(json.message ?? "로그인에 실패했습니다.");
        return;
      }
      setLoginPassword("");
      setAuthState((prev) => ({
        ...prev,
        checked: true,
        authenticated: true,
        userId: json.userId ?? loginId.trim(),
      }));
    } catch {
      setLoginError("서버와 통신할 수 없습니다.");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/m7/auth/session", { method: "DELETE" }).catch(() => {});
    setAuthState((prev) => ({ ...prev, authenticated: false, userId: null }));
  };

  const toggleGroup = (id: string) =>
    setCollapsedGroups((prev) => ({ ...prev, [id]: !prev[id] }));

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-slate-900 text-slate-200">
      {/* Brand Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-4">
        <button
          type="button"
          onClick={() => {
            onSelectNav("executive");
            setMobileOpen(false);
          }}
          className="flex items-center gap-2.5 text-left"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-500 text-white shadow-xs">
            <Package className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-bold tracking-wide text-white">Wettrust</p>
            <p className="text-[11px] font-medium text-slate-400">업무관리 시스템</p>
          </div>
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
          aria-label="메뉴 닫기"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation Tree */}
      <nav className="flex-1 space-y-1 overflow-y-auto px-2.5 py-3">
        {NAV_TREE.map((group) => {
          const Icon = group.icon;
          if (group.key) {
            const isActive = activeNav === group.key;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => {
                  onSelectNav(group.key!);
                  setMobileOpen(false);
                }}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  isActive
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-300 hover:bg-slate-800 hover:text-white"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{group.label}</span>
              </button>
            );
          }

          const hasActiveChild = group.children?.some((c) => c.key === activeNav);
          const isCollapsed = collapsedGroups[group.id] && !hasActiveChild;

          return (
            <div key={group.id} className="pt-1">
              <button
                type="button"
                onClick={() => toggleGroup(group.id)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  hasActiveChild
                    ? "text-white"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{group.label}</span>
                </span>
                {isCollapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                )}
              </button>

              {!isCollapsed && (
                <div className="mt-0.5 ml-4 space-y-0.5 border-l border-slate-800 pl-2.5">
                  {group.children?.map((leaf) => {
                    const isActive = activeNav === leaf.key;
                    const badgeVal = leaf.badge ? leaf.badge(counts) : null;
                    return (
                      <button
                        key={leaf.key}
                        type="button"
                        onClick={() => {
                          onSelectNav(leaf.key);
                          setMobileOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          isActive
                            ? "bg-indigo-600 font-semibold text-white shadow-xs"
                            : leaf.planned
                              ? "text-slate-500 hover:bg-slate-800/60 hover:text-slate-300"
                              : "text-slate-300 hover:bg-slate-800 hover:text-white"
                        }`}
                      >
                        <span className="truncate">{leaf.label}</span>
                        {badgeVal !== null && badgeVal !== undefined ? (
                          <span
                            className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                              isActive
                                ? "bg-indigo-500 text-white"
                                : "bg-slate-800 text-indigo-300"
                            }`}
                          >
                            {badgeVal}
                          </span>
                        ) : leaf.planned ? (
                          <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-medium text-slate-500">
                            예정
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {/* Footer Governance Note */}
      <div className="border-t border-slate-800 px-4 pt-3 pb-12 text-[10px] leading-relaxed text-slate-500">
        <p className="font-semibold text-slate-400">시스템 역할 원칙</p>
        <p>ECOUNT: 수량·금액 원본</p>
        <p>SCM 화면: 진행 상태·대조·변환</p>
      </div>
    </div>
  );

  if (!authState.checked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4 text-slate-700">
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 text-xs font-medium shadow-xs">
          인증 세션을 확인하는 중입니다...
        </div>
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 p-4 text-slate-900">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold text-indigo-600">Wettrust SCM</p>
              <h1 className="text-base font-bold text-slate-900">업무관리 시스템 로그인</h1>
            </div>
          </div>

          {authState.passwordLoginEnabled ? (
            <form onSubmit={handlePasswordLogin} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">담당자 ID</label>
                <input
                  type="text"
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  required
                  autoComplete="username"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  placeholder="MASTER 계정 아이디"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">비밀번호</label>
                <input
                  type="password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                  placeholder="비밀번호 입력"
                />
              </div>
              {loginError && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {loginError}
                </div>
              )}
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {loginBusy ? "확인 중..." : "로그인"}
              </button>
            </form>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              운영 환경 로그인 계정(`M7_USERS`)이 설정되지 않았습니다. 관리자에게 `.env` 설정을 요청하세요.
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Fixed Sidebar */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 border-r border-slate-800 lg:block">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 shadow-xl">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur-xs lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="메뉴 열기"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <p className="text-[11px] font-semibold text-indigo-600">{meta.group}</p>
              <h1 className="text-base font-bold text-slate-900 lg:text-lg">{meta.label}</h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {headerRight}
            {authState.authenticated && authState.userId && (
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700">
                <span className="font-semibold">{authState.userId}</span>
                {!authState.demoLoginEnabled && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="ml-1 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-500 hover:bg-slate-200 hover:text-slate-900"
                    title="로그아웃"
                  >
                    <LogOut className="h-3 w-3" />
                    로그아웃
                  </button>
                )}
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 lg:p-6">{children}</main>
      </div>
    </div>
  );
}
