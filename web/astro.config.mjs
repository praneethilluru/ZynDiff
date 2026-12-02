import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

const fontHref =
  "https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap";

// https://astro.build/config
export default defineConfig({
  site: "https://zyndiff.dev",
  integrations: [
    starlight({
      title: "ZynDiff",
      description: "Local-first Git diff review workbench and stdio MCP server with deterministic risk scoring.",
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/praneethilluru/ZynDiff" }],
      customCss: ["./src/styles/zyndiff.css"],
      components: {
        SiteTitle: "./src/components/SiteTitle.astro",
      },
      head: [
        { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.googleapis.com" } },
        { tag: "link", attrs: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: true } },
        { tag: "link", attrs: { rel: "stylesheet", href: fontHref } },
        { tag: "link", attrs: { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" } },
        { tag: "link", attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" } },
      ],
      sidebar: [
        { label: "Getting started", items: [{ autogenerate: { directory: "getting-started" } }] },
        { label: "Concepts", items: [{ autogenerate: { directory: "concepts" } }] },
        { label: "Guides", items: [{ autogenerate: { directory: "guides" } }] },
        { label: "Reference", items: [{ autogenerate: { directory: "reference" } }] },
      ],
    }),
  ],
});
