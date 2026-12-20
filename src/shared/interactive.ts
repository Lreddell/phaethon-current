/**
 * Interactive figures: an ```interactive fence in a reply holds an HTML
 * fragment that the chat runs inside a sandboxed frame (three.js and the `viz`
 * helpers preloaded). The frame is one static document, served at
 * INTERACTIVE_FRAME_PATH by whatever serves the UI; the page hands it the
 * fragment with postMessage. What a model writes there may come from a
 * prompt-injected file or email, so the frame gets no network, no app origin
 * and no way back into the app but the few messages the page validates.
 *
 * A content policy can't refuse everything: WebRTC opens its own sockets, and
 * a dns-prefetch link looks a name up with no request at all. The desktop app
 * closes both for its window (src/desktop/main.ts: no DNS prefetching, WebRTC
 * only through a proxy that isn't there). A page the core serves to an
 * ordinary browser has no such switch, so before that is offered to anyone
 * (today it is only how the tests run), figures need another answer there.
 */

/** The fence's language. */
export const INTERACTIVE_FENCE = "interactive";

/** Where the frame document is served, relative to the app's base URL. */
export const INTERACTIVE_FRAME_PATH = "interactive/frame.html";

/**
 * The frame's own policy: nothing is fetched from anywhere, the app's origin
 * included. Its scripts and styles are inline (the runtime is built into the
 * document), and pictures, fonts and media can only be data: or blob: URLs
 * made inside the frame.
 */
const DIRECTIVES = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "media-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "child-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "manifest-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

/** For the `<meta http-equiv>` inside the frame document: it holds wherever the file is served from. */
export const INTERACTIVE_FRAME_META_CSP = DIRECTIVES.join("; ");

/**
 * For the response header, which a server sends instead of the app's policy
 * (both would be enforced, and the app's forbids inline scripts). `sandbox`
 * gives the document an opaque origin even if it is ever opened outside the
 * chat's sandboxed iframe, so it can never read the app's storage.
 */
export const INTERACTIVE_FRAME_CSP = [...DIRECTIVES, "frame-ancestors 'self'", "sandbox allow-scripts"].join("; ");

/** Whether a request path (as in a URL: leading slash, already decoded) is the frame document. */
export function isInteractiveFramePath(pathname: string): boolean {
  return pathname === `/${INTERACTIVE_FRAME_PATH}`;
}
