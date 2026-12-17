export function GET() {
  return Response.json({
    id: "/mobile-counter",
    name: "CpiPOS Mobile Counter",
    short_name: "CpiPOS Mobile",
    lang: "th",
    start_url: "/mobile-counter",
    scope: "/mobile-counter",
    display: "standalone",
    background_color: "#f5f7fa",
    theme_color: "#102b49",
    icons: [
      { src: "/icons/cpipos-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/cpipos-icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  }, { headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-store" } });
}
