import type { HostCookie, HostEventBody, HostOp, SignInPage } from "#shared/host.ts";
import type { Host } from "../../host.ts";

/**
 * Tests only: the desktop shell's sign-in window, without Electron. It loads
 * pages from the fake sites over real HTTP, follows their redirects, keeps
 * their cookies in one jar that outlives a window (as the sign-in partition
 * does), and answers the window operations the core uses. A test plays the
 * person with `submit` and `follow`.
 */
type Win = { url: string | null; html: string; shown: boolean; stop: AbortController };

export class FakeBrowser implements Host {
  readonly available = true;
  ops: HostOp[] = [];
  jar: HostCookie[] = [];
  windows = new Map<number, Win>();
  private listeners = new Set<(e: HostEventBody) => void>();
  private next = 1;

  call<T>(op: HostOp): Promise<T> {
    this.ops.push(op);
    switch (op.op) {
      case "windowOpen": {
        const id = this.next++;
        this.windows.set(id, { url: null, html: "", shown: op.show !== false, stop: new AbortController() });
        void this.load(id, op.url);
        return Promise.resolve(id as T);
      }
      case "windowCookies":
        if (!this.windows.has(op.window)) return Promise.reject(new Error("That sign-in window is closed."));
        return Promise.resolve(this.jar.map((c) => ({ ...c })) as T);
      case "windowInspect": {
        const w = this.windows.get(op.window);
        if (!w) return Promise.reject(new Error("That sign-in window is closed."));
        const page: SignInPage = {
          password: /type="password"/.test(w.html),
          username: /name="username"/.test(w.html),
          duo: /id="duo_iframe"/.test(w.html),
          frames: [],
        };
        return Promise.resolve(page as T);
      }
      case "windowShow": {
        const w = this.windows.get(op.window);
        if (w) w.shown = true;
        return Promise.resolve(null as T);
      }
      case "windowClose":
        this.close(op.window);
        return Promise.resolve(null as T);
      case "notify":
        return Promise.resolve({ shown: true } as T);
      default:
        return Promise.resolve(null as T);
    }
  }

  on(listener: (e: HostEventBody) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: HostEventBody): void {
    for (const l of [...this.listeners]) l(e);
  }

  /** The person closes the window. */
  close(id: number): void {
    const w = this.windows.get(id);
    if (!w) return;
    w.stop.abort();
    this.windows.delete(id);
    this.emit({ kind: "windowClosed", window: id });
  }

  /** How many windows were opened so far. */
  get opened(): number {
    return this.ops.filter((o) => o.op === "windowOpen").length;
  }

  /** The windows the person can see. */
  get shown(): number[] {
    return [...this.windows].filter(([, w]) => w.shown).map(([id]) => id);
  }

  /** Waits for a window the person can see, on a page matching `on`. */
  async visible(on: RegExp, ms = 5000): Promise<number> {
    const end = Date.now() + ms;
    for (;;) {
      const found = [...this.windows].find(([, w]) => w.shown && on.test(w.html));
      if (found) return found[0];
      if (Date.now() > end) throw new Error(`no visible window showing ${on}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  /** The person fills in the page's form and sends it. */
  async submit(id: number, fields: Record<string, string>): Promise<void> {
    const w = this.windows.get(id);
    const action = w && /<form[^>]*action="([^"]+)"/.exec(w.html)?.[1];
    if (!w || !w.url || !action) throw new Error("no form in that window");
    await this.load(id, new URL(action.replace(/&amp;/g, "&"), w.url).href, new URLSearchParams(fields).toString());
  }

  /** The person follows the page's link with this id. */
  async follow(id: number, linkId: string): Promise<void> {
    const w = this.windows.get(id);
    const href = w && new RegExp(`<a id="${linkId}" href="([^"]+)"`).exec(w.html)?.[1];
    if (!w || !w.url || !href) throw new Error("no such link in that window");
    await this.load(id, new URL(href.replace(/&amp;/g, "&"), w.url).href);
  }

  private cookiesFor(u: URL): string {
    return this.jar
      .filter((c) => c.domain === u.hostname)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }

  private keep(u: URL, lines: string[]): void {
    for (const line of lines) {
      const [pair, ...attrs] = line.split(";").map((p) => p.trim());
      const eq = pair.indexOf("=");
      if (eq < 1) continue;
      const cookie: HostCookie = { name: pair.slice(0, eq), value: pair.slice(eq + 1), domain: u.hostname, path: "/", secure: false, httpOnly: attrs.some((a) => /^httponly$/i.test(a)) };
      this.jar = [...this.jar.filter((c) => !(c.name === cookie.name && c.domain === cookie.domain)), cookie];
    }
  }

  /** Loads `url` in the window as a browser would: cookies sent and kept, redirects followed. */
  private async load(id: number, url: string, post?: string): Promise<void> {
    const w = this.windows.get(id);
    if (!w) return;
    let at = new URL(url);
    let body = post;
    try {
      for (let hop = 0; hop < 12; hop++) {
        const cookie = this.cookiesFor(at);
        const res = await fetch(at, {
          method: body === undefined ? "GET" : "POST",
          redirect: "manual",
          signal: w.stop.signal,
          headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
          body,
        });
        this.keep(at, res.headers.getSetCookie());
        const to = res.headers.get("location");
        if (res.status >= 300 && res.status < 400 && to) {
          await res.arrayBuffer();
          at = new URL(to, at);
          body = undefined;
          continue;
        }
        const text = await res.text();
        if (!this.windows.has(id)) return;
        w.url = at.href;
        w.html = text;
        this.emit({ kind: "windowNavigated", window: id, url: at.href });
        return;
      }
    } catch {
      // The window closed while a page was loading.
    }
  }
}
