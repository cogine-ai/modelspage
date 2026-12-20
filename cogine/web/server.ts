import Index from "../../packages/web/index.html";
import { getRenderedPage, Models, ProvidersV2, CatalogV1, CatalogWithLegacy, SearchIndexJson, renderDocument, AdditionalFiles } from "../../packages/web/src/render.tsx";
import { buildRssFeed } from "../../packages/web/src/rss.ts";
import {
  buildCatalogIndexV2,
  buildProviderShardsV2,
  filterCatalogByModelType,
  filterModelsByModelType,
  filterProvidersByModelType,
  InvalidModelTypeError,
  includedOptIn,
  parseModelTypes,
  providerView,
} from "@models.dev/core";
import path from "path";
import { additionalContentType, siteAssets } from "./site.ts";
import { includesLegacy } from "./catalog-options.ts";

const webSourceDir = path.resolve(import.meta.dir, "../../packages/web/src");
const ShardsV2 = buildProviderShardsV2(ProvidersV2);
const ShardsV2Map = new Map(Object.entries(ShardsV2));
const rssFeed = buildRssFeed(Models);
const rssResponse = () => new Response(rssFeed, {
  headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
});

const assetPort = Number(Bun.env.ASSET_PORT ?? 16000);

Bun.serve({
  port: assetPort,
  routes: {
    "/": Index,
    "/src/*": (req) => {
      const url = new URL(req.url);
      const file = Bun.file(
        path.join(webSourceDir, "..", url.pathname.slice(1)),
      );
      return new Response(file);
    },
    "/favicon.svg": () =>
      new Response(Bun.file(siteAssets.get("/favicon.svg")!), {
        headers: {
          "Content-Type": "image/svg+xml",
        },
      }),
    "/social-share.png": () =>
      new Response(Bun.file(siteAssets.get("/social-share.png")!), {
        headers: {
          "Content-Type": "image/png",
        },
      }),
    "/assets/*": (req) => {
      const file = Bun.file(
        path.join(webSourceDir, new URL(req.url).pathname)
      );
      return new Response(file);
    },
    "/logos/labs/*": async (req) => {
      const url = new URL(req.url);
      const lab = url.pathname.split("/")[3].replace(".svg", "");
      const logoPath = path.join(
        webSourceDir,
        "..",
        "..",
        "..",
        "labs",
        lab,
        "logo.svg"
      );
      const defaultLogoPath = path.join(
        webSourceDir,
        "..",
        "..",
        "..",
        "providers",
        "logo.svg"
      );

      let file = Bun.file(logoPath);
      if (!(await file.exists())) {
        file = Bun.file(defaultLogoPath);
      }

      return new Response(file, {
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=3600",
        },
      });
    },
    "/logos/*": async (req) => {
      const url = new URL(req.url);
      const provider = url.pathname.split("/")[2].replace(".svg", "");
      const logoPath = path.join(
        webSourceDir,
        "..",
        "..",
        "..",
        "providers",
        provider,
        "logo.svg"
      );
      const defaultLogoPath = path.join(
        webSourceDir,
        "..",
        "..",
        "..",
        "providers",
        "logo.svg"
      );

      let file = Bun.file(logoPath);
      if (!(await file.exists())) {
        file = Bun.file(defaultLogoPath);
      }

      return new Response(file, {
        headers: {
          "Content-Type": "image/svg+xml",
          "Cache-Control": "public, max-age=3600",
        },
      });
    },
    "/experimental/v2.0/api.json": (req) =>
      catalogResponse(req, "experimental_v2.0_api"),
    "/experimental/v2.0/index.json": (req) =>
      Response.json(
        buildCatalogIndexV2(providerView(ShardsV2, includedOptIn(new URL(req.url).searchParams))),
        { headers: { "Cache-Control": "public, max-age=3600" } },
      ),
    "/experimental/v2.0/providers/*": (req) => {
      const pathname = new URL(req.url).pathname;
      const prefix = "/experimental/v2.0/providers/";
      const rest = pathname.slice(prefix.length);
      const id = rest.endsWith(".json") ? rest.slice(0, -5) : "";
      const shard = id ? ShardsV2Map.get(id) : undefined;
      if (!shard) {
        return Response.json({ error: "Provider not found" }, { status: 404 });
      }
      return new Response(shard.json, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=3600",
        },
      });
    },
    "/search-index.json": () =>
      new Response(SearchIndexJson, {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=3600",
        },
      }),
    "/rss": rssResponse,
    "/rss.xml": rssResponse,
    "/api.json": (req) => catalogResponse(req, "api"),
    "/models.json": (req) => catalogResponse(req, "models"),
    "/catalog.json": (req) => catalogResponse(req, "catalog"),
  },
});

function catalogResponse(
  req: Request,
  endpoint: "api" | "models" | "catalog" | "experimental_v2.0_api",
) {
  const url = new URL(req.url);
  let filter;
  try {
    filter = parseModelTypes(url.searchParams.getAll("type").join(","));
  } catch (error) {
    if (!(error instanceof InvalidModelTypeError)) throw error;
    return Response.json({ error: error.message }, { status: 400 });
  }

  const catalog = includesLegacy(url) ? CatalogWithLegacy : CatalogV1;
  const value = endpoint === "experimental_v2.0_api"
    ? filterProvidersByModelType(
        providerView(ProvidersV2, includedOptIn(url.searchParams)),
        filter === "default" ? "all" : filter,
      )
    : endpoint === "api"
      ? filterProvidersByModelType(catalog.providers, filter)
      : endpoint === "models"
        ? filterModelsByModelType(catalog.models, filter)
        : filterCatalogByModelType(
            catalog,
            filter,
          );

  return Response.json(value, {
    headers: {
      "Cache-Control": "public, max-age=3600",
    },
  });
}

const server = Bun.serve({
  development: true,
  hostname: "0.0.0.0",
  port: Number(Bun.env.PORT ?? 3000),
  async fetch(req) {
    // Reject WebSocket upgrade requests
    if (req.headers.get("upgrade") === "websocket") {
      return new Response("WebSocket upgrades not supported", {
        status: 426,
        headers: {
          Upgrade: "Required",
        },
      });
    }

    const url = new URL(req.url);
    const siteAsset = siteAssets.get(url.pathname);
    if (siteAsset) return new Response(Bun.file(siteAsset));
    const additionalFile = AdditionalFiles.get(url.pathname);
    if (additionalFile !== undefined) {
      return new Response(additionalFile, {
        headers: { "Content-Type": additionalContentType(url.pathname) },
      });
    }
    const rendered = getRenderedPage(url.pathname);
    if (rendered !== undefined) {
      const shellUrl = new URL(url);
      shellUrl.host = `localhost:${assetPort}`;
      shellUrl.pathname = "/";
      shellUrl.search = "";

      let html = await fetch(shellUrl.toString(), req).then((r) => r.text());
      html = renderDocument(html, rendered, url.pathname, url.origin);
      return new Response(html, {
        headers: {
          "Content-Type": "text/html",
        },
      });
    }

    url.host = `localhost:${assetPort}`;
    return fetch(url.toString(), req);
  },
});

console.log(`Server running at ${server.hostname}:${server.port}`);
