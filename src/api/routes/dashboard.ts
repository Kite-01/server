import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { Elysia, type AnyElysia } from "elysia";
import { app, paymentLink } from "../../db/schema";
import { HttpError } from "../../shared/errors";
import { common } from "../../shared/common";
import { env } from "../../shared/env";
import { db } from "../../db";
import { eq } from "drizzle-orm";

const readAsset = async (relative: string) => {
  const root = resolve(process.cwd(), "client/dist");
  const absolute = resolve(root, `.${relative}`);
  if (!absolute.startsWith(root + sep)) {
    return null;
  }

  try {
    if (!(await stat(absolute)).isFile()) {
      return null;
    }

    return {
      absolute,
      body: await readFile(absolute),
    };
  } catch {
    return null;
  }
};

const respond = (
  asset: {
    absolute: string;
    body: Buffer;
  },
  immutable: boolean,
) => {
  const ContentTypes: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".map": "application/json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".ttf": "font/ttf",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
  };

  return new Response(new Uint8Array(asset.body), {
    headers: {
      "content-type":
        ContentTypes[extname(asset.absolute)] ?? "application/octet-stream",
      "cache-control": immutable
        ? "public, max-age=31536000, immutable"
        : "no-cache",
    },
  });
};

const markNetwork = (html: string) => {
  return env.KITE_IS_TESTNET
    ? html.replace("</head>", '<meta name="kite-testnet" /></head>')
    : html;
};

export type CheckoutMeta = {
  title: string;
  appName: string;
  amount: string;
  currency: string;
  path: string;
};

export const withCheckoutMeta = (html: string, meta: CheckoutMeta) => {
  const heading = `${meta.title} - ${meta.appName}`;
  const amount = meta.amount.includes(".")
    ? meta.amount.replace(/0+$/, "").replace(/\.$/, "")
    : meta.amount;
  const description = `Pay ${amount} ${meta.currency} to ${meta.appName}`;
  const url = `${env.KITE_PUBLIC_BASE_URL}${meta.path}`;
  const tags = [
    `<meta name="description" content="${common.escapeHtml(description)}" />`,
    `<meta property="og:title" content="${common.escapeHtml(heading)}" />`,
    `<meta property="og:description" content="${common.escapeHtml(description)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:url" content="${common.escapeHtml(url)}" />`,
    `<meta name="twitter:card" content="summary" />`,
  ].join("");

  return html
    .replace(
      /<title>[^<]*<\/title>/,
      `<title>${common.escapeHtml(heading)}</title>`,
    )
    .replace("</head>", `${tags}</head>`);
};

const checkoutMeta = async (pathname: string): Promise<CheckoutMeta | null> => {
  const match = /^\/pay\/([^/]+)$/.exec(pathname);
  if (!match) return null;

  try {
    const [link] = await db
      .select({
        title: paymentLink.title,
        amount: paymentLink.amount,
        currency: paymentLink.currency,
        appName: app.name,
      })
      .from(paymentLink)
      .innerJoin(app, eq(app.id, paymentLink.appId))
      .where(eq(paymentLink.id, match[1]))
      .limit(1);

    return link ? { ...link, path: pathname } : null;
  } catch {
    return null;
  }
};

const withMeta = async (html: string, pathname: string) => {
  const meta = /\/pay\//.test(pathname) ? await checkoutMeta(pathname) : null;
  return meta ? withCheckoutMeta(html, meta) : html;
};

const notFound = () => new Response("Not found", { status: 404 });

// The checkout is a page of the same app, so it stays up with the dashboard off.
const isCheckout = (pathname: string) => pathname.startsWith("/pay/");

const serve = async (request: Request, dashboard: boolean) => {
  let pathname: string;

  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return notFound();
  }

  if (pathname === "/api" || pathname.startsWith("/api/")) {
    throw new HttpError(404, "NotFound", "Route not found");
  }

  const page = !extname(pathname) || pathname === "/index.html";
  if (!page) {
    const asset = await readAsset(pathname);
    return asset ? respond(asset, pathname.startsWith("/assets/")) : notFound();
  }

  if (!dashboard && !isCheckout(pathname)) return notFound();

  const index = await readAsset("/index.html");
  if (!index) return notFound();

  const html = await withMeta(markNetwork(index.body.toString()), pathname);
  return respond(
    {
      ...index,
      body: Buffer.from(html),
    },
    false,
  );
};

export const clientRoutes = (options: { dashboard: boolean }) =>
  new Elysia()
    .get("/", ({ request }) => serve(request, options.dashboard), {
      detail: { hide: true },
    })
    .get("/*", ({ request }) => serve(request, options.dashboard), {
      detail: { hide: true },
    });

export const dashboardDevRoutes = async (
  openApiSpec: () => Promise<Response>,
) => {
  const root = resolve(process.cwd(), "client");
  const spec = await openApiSpec();

  if (spec.ok) {
    const specPath = resolve(root, "node_modules/.kite/openapi.json");
    await mkdir(dirname(specPath), {
      recursive: true,
    });

    await writeFile(specPath, await spec.text());

    process.env.KITE_OPENAPI_SPEC_PATH = specPath;
  }

  const { vite } = await import("elysia-vite-server");
  const plugin = await vite({
    mode: "development",
    static: false,
    vite: {
      root,
      appType: "custom",
      configLoader: "native",
      clearScreen: false,
    },
  });

  const server = plugin.decorator.vite;

  return new Elysia({ name: "DashboardDev" }).use(plugin as AnyElysia).get(
    "/*",
    async ({ request }) => {
      const url = new URL(request.url);
      if (
        url.pathname === "/api" ||
        url.pathname.startsWith("/api/") ||
        extname(url.pathname)
      ) {
        throw new HttpError(404, "NotFound", "Route not found");
      }

      const html = await readFile(resolve(root, "index.html"), "utf8");
      const transformed = await server.transformIndexHtml(request.url, html);
      const marked = await withMeta(markNetwork(transformed), url.pathname);
      return new Response(marked, {
        headers: {
          "content-type": "text/html; charset=utf-8",
        },
      });
    },
    { detail: { hide: true } },
  );
};
