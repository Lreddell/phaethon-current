import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({
  api: {
    touchSpace: vi.fn(async () => {}),
    threads: vi.fn(async () => ({ threads: [], total: 0, hasMore: false, cursor: null })),
  },
}));

// The core's one name for a file: here, the path without a leading "./".
vi.mock("@/features/viewer/api", () => ({ fileViewPath: vi.fn(async (_space: string, p: string) => ({ path: p.replace(/^(\.\/)+/, "") })) }));

const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
  removeItem: (k: string) => void memory.delete(k),
});

const { DRAFT, canCloseTab, canonicalizeSavedTabs, tabId, useNav, viewerAway } = await import("./store");

const SPACE = "space-a";
const nav = () => useNav.getState();
const draftId = tabId({ kind: "chat", space: SPACE, thread: DRAFT });

beforeEach(() => {
  memory.clear();
  useNav.setState({
    tabs: [],
    activeTab: null,
    closedTabs: [],
    open: {},
    activeSpace: SPACE,
    spaces: { loading: false, data: [{ id: SPACE, name: "Space", description: "", hue: 0, educationEnabled: true, lastUsed: null }] },
    // A loaded list, so a new-chat tab decides for its space.
    threads: { [SPACE]: { loading: false, data: [{ id: "t1", title: "One", updated: 1, messages: 2 }] } },
    sidebarOpen: true,
    compact: false,
    peek: false,
    fileTabs: {},
    settings: null,
  });
});

describe("the viewer's file tabs", () => {
  const OTHER = "space-b";
  const paths = () => nav().files.map((f) => f.path);
  beforeEach(() => {
    useNav.setState({
      spaces: {
        loading: false,
        data: [
          { id: SPACE, name: "Space", description: "", hue: 0, educationEnabled: true, lastUsed: null },
          { id: OTHER, name: "Other", description: "", hue: 0, educationEnabled: true, lastUsed: null },
        ],
      },
      threads: { [SPACE]: { loading: false, data: [{ id: "t1", title: "One", updated: 1, messages: 2 }, { id: "t2", title: "Two", updated: 2, messages: 2 }] }, [OTHER]: { loading: false, data: [] } },
    });
    nav().openTab({ kind: "chat", space: SPACE, thread: "t1" });
  });

  it("stay open, with the same one on show, through another chat, another page and Settings", async () => {
    await nav().openFile(SPACE, "notes/a.md");
    await nav().openFile(SPACE, "notes/b.md");
    nav().showFile(nav().files[0]!);
    const before = { files: nav().files, viewer: nav().viewer };
    expect(paths()).toEqual(["notes/a.md", "notes/b.md"]);
    expect(nav().viewer?.path).toBe("notes/a.md");

    nav().openTab({ kind: "chat", space: SPACE, thread: "t2" });
    expect(nav().files).toBe(before.files);
    nav().setView("grades");
    expect(nav().viewer).toBe(before.viewer);
    nav().openSettings();
    nav().closeSettings();
    nav().setView("chat");
    expect(nav().files).toBe(before.files);
    expect(nav().viewer).toBe(before.viewer);
  });

  it("belong to their space: another space shows its own, and coming back restores them", async () => {
    await nav().openFile(SPACE, "notes/a.md");
    await nav().openFile(SPACE, "notes/b.md");
    nav().selectSpace(OTHER);
    expect(nav().activeSpace).toBe(OTHER);
    expect(nav().files).toEqual([]);
    expect(nav().viewer).toBeNull();
    await nav().openFile(OTHER, "x.pdf");
    expect(paths()).toEqual(["x.pdf"]);

    nav().selectSpace(SPACE);
    expect(paths()).toEqual(["notes/a.md", "notes/b.md"]);
    expect(nav().viewer).toEqual({ space: SPACE, path: "notes/b.md" });
    nav().selectSpace(OTHER);
    expect(nav().viewer).toEqual({ space: OTHER, path: "x.pdf" });
  });

  it("are saved as they change, for the next time the app opens", async () => {
    await nav().openFile(SPACE, "a.md");
    await nav().openFile(SPACE, "b.md");
    nav().closeFile({ space: SPACE, path: "a.md" });
    expect(JSON.parse(memory.get("phaethon.fileTabs")!)).toEqual({ [SPACE]: { files: ["b.md"], active: "b.md" } });
    nav().closeAllFiles();
    expect(JSON.parse(memory.get("phaethon.fileTabs")!)).toEqual({});
    expect(nav().viewer).toBeNull();
  });

  it("hold a person's card beside the files, never sent to the core to be named as a file", async () => {
    await nav().openFile(SPACE, "a.md");
    nav().openPerson(SPACE, "morgan-lee");
    expect(paths()).toEqual(["a.md", "person:morgan-lee"]);
    expect(nav().viewer).toEqual({ space: SPACE, path: "person:morgan-lee" });
    const resolve = vi.fn(async (_s: string, p: string) => ({ path: p }));
    await canonicalizeSavedTabs(resolve);
    expect(resolve.mock.calls.map((c) => c[1])).toEqual(["a.md"]);
    nav().closeFile();
    expect(nav().viewer).toEqual({ space: SPACE, path: "a.md" });
  });

  it("close only in the active space when the panel is shut", async () => {
    await nav().openFile(SPACE, "a.md");
    nav().selectSpace(OTHER);
    await nav().openFile(OTHER, "x.pdf");
    nav().closeAllFiles();
    expect(nav().fileTabs).toEqual({ [SPACE]: { files: ["a.md"], active: "a.md" } });
  });
});

describe("where the viewer shows", () => {
  beforeEach(() => {
    useNav.setState({ viewerPages: [] });
    nav().openTab({ kind: "chat", space: SPACE, thread: "t1" });
  });

  it("is put away on Grades and the other pages, keeping its tabs, and is back in a chat and on Files", async () => {
    await nav().openFile(SPACE, "notes/a.md");
    expect(viewerAway(nav())).toBe(false);
    for (const page of ["grades", "study", "plan", "courses"] as const) {
      nav().setView(page);
      expect(viewerAway(nav()), page).toBe(true);
      expect(nav().files.map((f) => f.path)).toEqual(["notes/a.md"]);
    }
    nav().setView("files");
    expect(viewerAway(nav())).toBe(false);
    nav().setView("chat");
    expect(viewerAway(nav())).toBe(false);
    nav().openSettings();
    expect(viewerAway(nav())).toBe(true);
  });

  it("shows on a page a file was opened from, until the space's viewer is shut", async () => {
    nav().setView("courses");
    await nav().openFile(SPACE, "courses/Math/syllabus.md");
    expect(viewerAway(nav())).toBe(false);
    nav().setView("grades");
    expect(viewerAway(nav())).toBe(true);
    nav().setView("courses");
    expect(viewerAway(nav())).toBe(false);
    // Shut, then a file opened again from a chat: Courses no longer shows it.
    nav().closeAllFiles();
    nav().setView("chat");
    await nav().openFile(SPACE, "notes/a.md");
    nav().setView("courses");
    expect(viewerAway(nav())).toBe(true);
  });

  it("opens one tab for a file however it was written", async () => {
    await nav().openFile(SPACE, "notes/a.md");
    await nav().openFile(SPACE, "./notes/a.md");
    await nav().openFile(SPACE, "././notes/a.md");
    expect(nav().files.map((f) => f.path)).toEqual(["notes/a.md"]);
  });
});

describe("closing tabs", () => {
  it("closing the last tab leaves a new chat in the active space, not the conversation just closed", async () => {
    void nav().openThread(SPACE, "t1", { fresh: true });
    const only = nav().tabs[0]!;
    expect(only.id).toBe(tabId({ kind: "chat", space: SPACE, thread: "t1" }));
    nav().closeTab(only.id);
    expect(nav().tabs.map((t) => t.id)).toEqual([draftId]);
    expect(nav().activeTab).toBe(draftId);
    expect(nav().open[SPACE]).toBe(DRAFT);
    expect(nav().view).toBe("chat");
    expect(nav().closedTabs[0]).toEqual({ kind: "chat", space: SPACE, thread: "t1" });
  });

  it("closing the last page leaves a new chat", async () => {
    nav().openTab({ kind: "view", space: SPACE, view: "study" });
    nav().closeTab(nav().tabs[0]!.id);
    expect(nav().tabs.map((t) => t.id)).toEqual([draftId]);
    expect(nav().settings).toBeNull();
  });

  it("Settings isn't a tab: it opens over the tabs, leaves them as they were, and any tab brings you back", async () => {
    void nav().openThread(SPACE, "t1", { fresh: true });
    const before = nav().tabs.map((t) => t.id);
    const active = nav().activeTab;
    nav().openSettings("memory");
    expect(nav().settings).toBe("memory");
    expect(nav().tabs.map((t) => t.id)).toEqual(before);
    expect(nav().activeTab).toBe(active);
    nav().openSettings("people");
    expect(nav().settings).toBe("people");
    nav().closeSettings();
    expect(nav().settings).toBeNull();
    expect(nav().activeTab).toBe(active);
    // Choosing a tab (or opening a page) while Settings is open leaves it.
    nav().openSettings();
    nav().activateTab(active!);
    expect(nav().settings).toBeNull();
    nav().openSettings();
    nav().setView("files");
    expect(nav().settings).toBeNull();
    expect(nav().tabs.some((t) => t.kind === "view" && t.view === "files")).toBe(true);
  });

  it("openSettings normalizes providers and agents to models and tracks settingsTarget", async () => {
    nav().openSettings("providers");
    expect(nav().settings).toBe("models");
    expect(nav().settingsTarget).toBeNull();

    nav().openSettings("agents");
    expect(nav().settings).toBe("models");
    expect(nav().settingsTarget).toEqual({ mode: "subscription" });

    nav().openSettings("models", { brand: "claude", mode: "api" });
    expect(nav().settings).toBe("models");
    expect(nav().settingsTarget).toEqual({ brand: "claude", mode: "api" });

    nav().clearSettingsTarget();
    expect(nav().settingsTarget).toBeNull();

    nav().openSettings("models", { brand: "openai", mode: "subscription" });
    nav().closeSettings();
    expect(nav().settings).toBeNull();
    expect(nav().settingsTarget).toBeNull();
  });

  it("a lone new chat can't be closed: closing it is a no-op that records nothing", async () => {
    void nav().newChat(SPACE);
    expect(canCloseTab(nav().tabs, draftId)).toBe(false);
    const closed = nav().closedTabs.length;
    nav().closeTab(draftId);
    expect(nav().tabs.map((t) => t.id)).toEqual([draftId]);
    expect(nav().closedTabs.length).toBe(closed);
  });

  it("a new chat beside other tabs can be closed", async () => {
    void nav().openThread(SPACE, "t1", { fresh: true });
    void nav().newChat(SPACE);
    expect(canCloseTab(nav().tabs, draftId)).toBe(true);
    nav().closeTab(draftId);
    expect(nav().tabs.map((t) => t.id)).toEqual([tabId({ kind: "chat", space: SPACE, thread: "t1" })]);
  });

  it("close others and close to the right always keep the chosen tab", async () => {
    void nav().openThread(SPACE, "t1", { fresh: true });
    nav().openTab({ kind: "view", space: SPACE, view: "study" });
    nav().openTab({ kind: "view", space: SPACE, view: "grades" });
    const [first, second] = nav().tabs;
    nav().closeTabsToRight(second!.id);
    expect(nav().tabs.map((t) => t.id)).toEqual([first!.id, second!.id]);
    nav().closeOtherTabs(first!.id);
    expect(nav().tabs.map((t) => t.id)).toEqual([first!.id]);
    expect(nav().activeTab).toBe(first!.id);
    // On the last tab, close to the right closes nothing.
    nav().closeTabsToRight(first!.id);
    expect(nav().tabs.map((t) => t.id)).toEqual([first!.id]);
  });
});

describe("a compact window's floating sidebar", () => {
  const OTHER = "space-b";
  const twoSpaces = () =>
    useNav.setState({
      spaces: {
        loading: false,
        data: [
          { id: SPACE, name: "Space", description: "", hue: 0, educationEnabled: true, lastUsed: null },
          { id: OTHER, name: "Other", description: "", hue: 90, educationEnabled: false, lastUsed: null },
        ],
      },
      threads: { [SPACE]: nav().threads[SPACE]!, [OTHER]: { loading: false, data: [{ id: "o1", title: "Elsewhere", updated: 1, messages: 2 }] } },
    });

  it("the toggle brings it out and puts it away, leaving the docked preference alone", async () => {
    nav().setCompact(true);
    nav().toggleSidebar();
    expect(nav().peek).toBe(true);
    nav().toggleSidebar();
    expect(nav().peek).toBe(false);
    expect(nav().sidebarOpen).toBe(true);
    expect(memory.has("phaethon.sidebar")).toBe(false);
  });

  it("choosing a conversation, a page or Settings puts it away", async () => {
    nav().setCompact(true);
    for (const choose of [() => void nav().openThread(SPACE, "t1"), () => nav().setView("grades"), () => nav().openSettings()]) {
      nav().setPeek(true);
      choose();
      expect(nav().peek).toBe(false);
    }
  });

  it("switching space keeps it out, since the new space's list is what you choose from next", async () => {
    twoSpaces();
    nav().setCompact(true);
    nav().openTab({ kind: "chat", space: SPACE, thread: "t1" });
    nav().setPeek(true);
    nav().selectSpace(OTHER);
    expect(nav().activeSpace).toBe(OTHER);
    expect(nav().peek).toBe(true);
  });

  it("opening the palette puts it away, and a window change shuts it", async () => {
    nav().setCompact(true);
    nav().setPeek(true);
    nav().setPalette(true);
    expect(nav().peek).toBe(false);
    nav().setPeek(true);
    nav().setCompact(false);
    expect(nav().peek).toBe(false);
    expect(nav().compact).toBe(false);
  });

  it("in a wide window the toggle docks and hides as before", async () => {
    nav().toggleSidebar();
    expect(nav().sidebarOpen).toBe(false);
    expect(nav().peek).toBe(false);
  });
});

describe("reordering tabs and viewer files", () => {
  it("reorders open page tabs, marks a moved preview tab kept, persists, and ignores out-of-bounds or no-op moves", () => {
    // Open a preview chat tab alongside two page tabs.
    nav().openTab({ kind: "chat", space: SPACE, thread: "t1" });
    nav().openTab({ kind: "view", space: SPACE, view: "study" });
    nav().openTab({ kind: "view", space: SPACE, view: "grades" });
    const ids = () => nav().tabs.map((t) => t.id);
    const [chatId, studyId, gradesId] = ids();
    expect(nav().tabs[0]!.kept).toBe(false);
    expect(nav().activeTab).toBe(gradesId);

    // Forward move promotes the moved preview tab to kept and persists.
    nav().reorderTab(0, 2);
    expect(ids()).toEqual([studyId, gradesId, chatId]);
    expect(nav().tabs[2]!.kept).toBe(true);
    expect(nav().activeTab).toBe(gradesId);
    expect(JSON.parse(memory.get("phaethon.tabs")!).tabs.map((t: { id: string }) => t.id)).toEqual([studyId, gradesId, chatId]);

    // Backward move works too.
    nav().reorderTab(2, 1);
    expect(ids()).toEqual([studyId, chatId, gradesId]);
    expect(JSON.parse(memory.get("phaethon.tabs")!).tabs.map((t: { id: string }) => t.id)).toEqual([studyId, chatId, gradesId]);

    // Same-index and out-of-bounds moves are no-ops and do not rewrite storage.
    memory.delete("phaethon.tabs");
    nav().reorderTab(1, 1);
    nav().reorderTab(-1, 1);
    nav().reorderTab(0, 5);
    nav().reorderTab(5, 0);
    expect(ids()).toEqual([studyId, chatId, gradesId]);
    expect(memory.has("phaethon.tabs")).toBe(false);
  });

  it("reorders viewer file tabs for a space, persists, and ignores out-of-bounds or no-op moves", async () => {
    nav().openTab({ kind: "chat", space: SPACE, thread: "t1" });
    await nav().openFile(SPACE, "a.md");
    await nav().openFile(SPACE, "b.md");
    await nav().openFile(SPACE, "c.md");
    const paths = () => nav().files.map((f) => f.path);
    expect(paths()).toEqual(["a.md", "b.md", "c.md"]);
    expect(nav().viewer?.path).toBe("c.md");

    nav().reorderFile(SPACE, 0, 2);
    expect(paths()).toEqual(["b.md", "c.md", "a.md"]);
    expect(nav().viewer?.path).toBe("c.md");
    expect(JSON.parse(memory.get("phaethon.fileTabs")!)).toEqual({
      [SPACE]: { files: ["b.md", "c.md", "a.md"], active: "c.md" },
    });

    nav().reorderFile(SPACE, 2, 0);
    expect(paths()).toEqual(["a.md", "b.md", "c.md"]);
    expect(JSON.parse(memory.get("phaethon.fileTabs")!)).toEqual({
      [SPACE]: { files: ["a.md", "b.md", "c.md"], active: "c.md" },
    });

    // Out-of-bounds, same-index, and unknown space are no-ops.
    const beforeFiles = nav().files;
    nav().reorderFile(SPACE, 1, 1);
    nav().reorderFile(SPACE, -1, 0);
    nav().reorderFile(SPACE, 0, 9);
    nav().reorderFile("missing-space", 0, 1);
    expect(nav().files).toBe(beforeFiles);
    expect(paths()).toEqual(["a.md", "b.md", "c.md"]);
    expect(JSON.parse(memory.get("phaethon.fileTabs")!)).toEqual({
      [SPACE]: { files: ["a.md", "b.md", "c.md"], active: "c.md" },
    });
  });
});
