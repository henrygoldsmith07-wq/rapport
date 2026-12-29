import type { MetadataRoute } from "next";

// The manifest is what makes the app installable, and an installed app is the
// only path back to it that a local-first product can offer without a server:
// the icon is on the user's home screen, so a lapsed user has something to tap
// instead of having to remember a URL. The service worker already precaches the
// shell, so the offline route works once installed.
//
// Nothing here reaches the network. `start_url` is the app root, not a remote
// origin, because there is no remote origin.

export default function manifest(): MetadataRoute.Manifest {
  const base = process.env.APP_BASE_PATH || "";
  return {
    name: "Rapport — social skills training",
    short_name: "Rapport",
    description:
      "A personal training system for practical communication skills: assess, learn, rehearse, practise for real, reflect, adapt.",
    start_url: `${base}/`,
    scope: `${base}/`,
    display: "standalone",
    orientation: "portrait",
    background_color: "#f6f5fb",
    theme_color: "#f6f5fb",
    icons: [
      {
        src: `${base}/apple-touch-icon.png`,
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `${base}/logo.svg`,
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
  };
}
