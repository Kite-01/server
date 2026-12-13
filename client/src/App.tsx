import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useEffect } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useParams,
} from "react-router-dom";
import { appsGetOptions } from "@/api/@tanstack/react-query.gen";
import { Shell } from "@/components/shell";
import { AppScope } from "@/lib/queries";
import { useSession } from "@/lib/session";

const ApiKeys = lazy(() =>
  import("@/pages/api-keys").then((module) => ({ default: module.ApiKeys })),
);

const Apps = lazy(() =>
  import("@/pages/apps").then((module) => ({ default: module.Apps })),
);

const AppChains = lazy(() =>
  import("@/pages/app-chains").then((module) => ({
    default: module.AppChains,
  })),
);

const ChainDetail = lazy(() =>
  import("@/pages/chain-detail").then((module) => ({
    default: module.ChainDetail,
  })),
);

const Chains = lazy(() =>
  import("@/pages/chains").then((module) => ({ default: module.Chains })),
);

const Customers = lazy(() =>
  import("@/pages/customers").then((module) => ({
    default: module.Customers,
  })),
);

const Dashboard = lazy(() =>
  import("@/pages/dashboard").then((module) => ({
    default: module.Dashboard,
  })),
);

const Fees = lazy(() =>
  import("@/pages/fees").then((module) => ({ default: module.Fees })),
);

const Kv = lazy(() =>
  import("@/pages/kv").then((module) => ({ default: module.Kv })),
);

const Login = lazy(() =>
  import("@/pages/login").then((module) => ({ default: module.Login })),
);

const PaymentLinks = lazy(() =>
  import("@/pages/payment-links").then((module) => ({
    default: module.PaymentLinks,
  })),
);

const PriceFeeds = lazy(() =>
  import("@/pages/price-feeds").then((module) => ({
    default: module.PriceFeeds,
  })),
);

const Providers = lazy(() =>
  import("@/pages/providers").then((module) => ({ default: module.Providers })),
);

const Quotes = lazy(() =>
  import("@/pages/quotes").then((module) => ({ default: module.Quotes })),
);

const Transfers = lazy(() =>
  import("@/pages/transfers").then((module) => ({ default: module.Transfers })),
);

const Webhooks = lazy(() =>
  import("@/pages/webhooks").then((module) => ({ default: module.Webhooks })),
);

// Split out so its wallet code isn't loaded with the dashboard.
const Pay = lazy(() => import("@/pages/pay").then((m) => ({ default: m.Pay })));

const AppRoute = () => {
  const { appId } = useParams();
  const { data, error } = useQuery(
    appsGetOptions({ headers: { "x-kite-app-id": appId! } }),
  );

  if (error) return <Navigate to="/apps" replace />;

  return (
    <AppScope.Provider value={{ appId, name: data?.name, icon: data?.icon }}>
      <Shell />
    </AppScope.Provider>
  );
};

const pageTitles: Record<string, string> = {
  "/": "Overview",
  "/apps": "Apps",
  "/chains": "Chains",
  "/fees": "Fees",
  "/price-feeds": "Price feeds",
  "/providers": "Providers",
  "/kv": "KV store",
  "/openapi": "API reference",
  "/login": "Sign in",
};

const appTitles: Record<string, string> = {
  "": "Overview",
  chains: "Chains",
  fees: "Fees",
  customers: "Customers",
  "api-keys": "API keys",
  "payment-links": "Payment links",
  quotes: "Quotes",
  transfers: "Transfers",
  webhooks: "Webhooks",
};

export const App = () => {
  const { status } = useSession();
  const { pathname } = useLocation();

  useEffect(() => {
    const isCheckout = pathname.startsWith("/pay/");
    let robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (isCheckout) {
      robots?.remove();
      return;
    }

    if (!robots) {
      robots = document.createElement("meta");
      robots.name = "robots";
      document.head.appendChild(robots);
    }

    robots.content = "noindex, nofollow";

    const seg = pathname.split("/").filter(Boolean);
    let label: string | undefined;

    if (seg[0] === "apps" && seg[1])
      label = appTitles[seg.slice(2).join("/")] ?? "App";
    else if (seg[0] === "chains" && seg[1]) return;
    else label = pageTitles[pathname];

    document.title = label ? `${label} - Kite` : "Kite";
  }, [pathname]);

  if (pathname.startsWith("/pay/")) {
    return (
      <Suspense fallback={null}>
        <Routes>
          <Route path="/pay/:id" element={<Pay />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    );
  }

  if (status === "loading") return null;
  if (status === "signed-out") {
    return (
      <Suspense fallback={null}>
        <Login />
      </Suspense>
    );
  }

  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Dashboard />} />
        <Route path="chains" element={<Chains />} />
        <Route path="chains/:chainId" element={<ChainDetail />} />
        <Route path="fees" element={<Fees />} />
        <Route path="apps" element={<Apps />} />
        <Route path="providers" element={<Providers />} />
        <Route path="kv" element={<Kv />} />
        <Route path="price-feeds" element={<PriceFeeds />} />
      </Route>

      <Route path="apps/:appId" element={<AppRoute />}>
        <Route index element={<Dashboard />} />
        <Route path="chains" element={<AppChains />} />
        <Route path="fees" element={<Fees />} />
        <Route path="customers" element={<Customers />} />
        <Route path="api-keys" element={<ApiKeys />} />
        <Route path="payment-links" element={<PaymentLinks />} />
        <Route path="quotes" element={<Quotes />} />
        <Route path="transfers" element={<Transfers />} />
        <Route path="webhooks" element={<Webhooks />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
};
