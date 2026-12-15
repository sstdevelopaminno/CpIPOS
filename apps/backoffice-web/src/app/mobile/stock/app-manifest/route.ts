export function GET() {
  return Response.json({
    id: "/mobile/stock",
    name: "CpiPOS Stock",
    short_name: "CpiPOS Stock",
    start_url: "/mobile/stock",
    scope: "/",
    display: "standalone",
    background_color: "#f8fafc",
    theme_color: "#0f2a4a",
    icons: [
      { src: "/icons/cpipos-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/cpipos-icon-512.png", sizes: "512x512", type: "image/png" }
    ]
  }, { headers: { "Content-Type": "application/manifest+json" } });
}
