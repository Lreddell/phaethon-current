import { useEffect } from "react";
import { trackPageView } from "./analytics.ts";
import { detectPlatform } from "./format.ts";
import type { Snapshot } from "./github.ts";
import { Shell, useLive, type Route } from "./layout.tsx";
import { DownloadPage } from "./pages/download.tsx";
import { HomePage } from "./pages/home.tsx";
import { IuPage } from "./pages/iu.tsx";
import { StatusPage } from "./pages/status.tsx";
import { reveal } from "./reveal.ts";

/**
 * The site's pages. Each is its own HTML file at the site root (index.html,
 * download.html, status.html, iu.html: Cloudflare serves them at /, /download,
 * /status and /iu); the build fills in its head from here and prerenders its body.
 */
export const routes: Record<Route, { file: string; path: string; title: string; description: string; image?: string }> = {
  home: {
    file: "index.html",
    path: "/",
    title: "Phaethon",
    description: "A free, open-source app that puts the AI you choose in one place, with each part of your life in its own space, saved as files you keep. For macOS, Windows and Linux.",
  },
  download: {
    file: "download.html",
    path: "/download",
    title: "Download Phaethon",
    description: "Phaethon for macOS, Windows and Linux, or built from source.",
  },
  status: {
    file: "status.html",
    path: "/status",
    title: "Status · Phaethon",
    description: "Where Phaethon stands: the latest release, whether the latest code passes its checks, recent changes and the roadmap.",
  },
  iu: {
    file: "iu.html",
    path: "/iu",
    title: "Phaethon for IU",
    description: "Connect IU Canvas, IU REALLMS and your IU ChatGPT Edu plan in one free, local workspace built for Indiana University coursework.",
    image: "/og-iu.jpg",
  },
};

export function routeFor(file: string): Route {
  const found = (Object.keys(routes) as Route[]).find((r) => routes[r].file === file);
  if (!found) throw new Error(`No route for ${file}`);
  return found;
}

export function App({ route, built }: { route: Route; built: Snapshot }) {
  const live = useLive(built);
  useEffect(reveal, []);
  useEffect(() => {
    trackPageView(routes[route].path as "/" | "/iu" | "/download" | "/status", detectPlatform());
  }, [route]);
  return (
    <Shell route={route} stars={live.snap.stars} bleed={route === "home" || route === "iu"}>
      {route === "home" ? <HomePage {...live} /> : route === "download" ? <DownloadPage {...live} /> : route === "iu" ? <IuPage {...live} /> : <StatusPage {...live} />}
    </Shell>
  );
}
