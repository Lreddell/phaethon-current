/**
 * What a turn streams to the renderer over `agent_send`'s `onEvent` Channel.
 * Every backend (Phaethon's own loop and the CLIs) speaks this. The first
 * twelve kinds are exactly the old Tauri `AgentEvent` JSON; the rest are new
 * in the TypeScript core.
 */

export type ToolCategory = "read" | "list" | "search" | "command" | "write" | "other";
export type ToolStatus = "success" | "failed" | "cancelled" | "incomplete";
export type AccessAnswer = "once" | "always" | "deny";

export type ErrorCode =
  | "missingCli"
  | "notLoggedIn"
  | "busy"
  | "invalidSpace"
  | "cli"
  | "noApiKey"
  | "apiKey"
  | "provider"
  | "billing"
  | "rateLimit"
  | "unavailable"
  | "badRequest"
  | "network"
  | "declined"
  | "storage"
  | "attachment";

/** A conversation record as the UI sees it (the saved block without `type`). */
export type UiRecord =
  | { kind: "tool"; id: string; category: ToolCategory; label: string; status: ToolStatus | "running"; target?: string; detail?: string }
  | { kind: "approval"; path: string; action: "create" | "replace"; allowed: boolean; /** Written without asking: allowed for this conversation or its space. */ auto?: "conversation" | "space" }
  | { kind: "access"; space: string; path: string; answer: AccessAnswer }
  | { kind: "read"; space: string; path: string; tool: "read" | "list" | "search"; query?: string }
  | { kind: "stopped" }
  | { kind: "lessonPlan"; id: string; goal: string; map: string; nodes: { id: string; label: string }[] }
  | { kind: "check"; id: string; question: string; answered?: boolean; correct?: boolean; confidence?: number; /** The plan item it was about, its topic and its role, so the plan can show progress. */ nodeId?: string; topic?: string; role?: QuestionRole }
  /** The session's checklist as the model last set it (`study_plan`); the newest one in a conversation is pinned above it. */
  | { kind: "studyPlan"; id: string; title: string; items: StudyPlanItem[] }
  /** Something the assistant recorded about how the student stands on a topic (`note_learning`). */
  | { kind: "learning"; topic: string; noteKind: "strength" | "weakness" | "misconception" | "resolved"; text: string }
  /** A progress note the model wrote between tool calls (saved so a reload shows what was streamed). */
  | { kind: "progress"; text: string }
  /** Something the agent remembered, changed or closed on the front burner (Undo dismisses it). */
  | { kind: "memory"; action: "saved" | "updated" | "closed"; id: string; text: string; memoryKind: string; scope: "space" | "vault"; when?: number; until?: number; status?: string; outcome?: string }
  /** A person card the agent made or added to. */
  | { kind: "person"; action: "created" | "updated"; id: string; name: string; detail?: string }
  /** A line the agent added to a profile. */
  | { kind: "profile"; scope: "vault" | "space"; text: string }
  /** An email draft; the card reads its live state from the outbox. */
  | { kind: "mailDraft"; id: string; intent: "draft" | "send" }
  | { kind: "textDraft"; id: string; intent: "draft" | "send" }
  /** A change to mail the agent asked for (move, save an attachment); the card reads its live state and nothing happens until the person approves. */
  | { kind: "mailAction"; id: string }
  /** A schedule the agent suggested; off until the person turns it on. */
  | { kind: "schedule"; id: string; title: string; when: string }
  /** A calm note shown when Phaethon automatically handed the turn to another ready model. */
  | { kind: "handoff"; from: string; to: string; reason: string };

export type QuestionRole = "probe" | "predict" | "check";

/** todo: not reached; doing: the one being worked on; done: the student showed they hold it; weak: covered but missed, to come back to; skipped: left out. */
export type StudyPlanStatus = "todo" | "doing" | "done" | "weak" | "skipped";
export type StudyPlanItem = { id: string; label: string; status: StudyPlanStatus; note?: string };

/** A graded question the model asked with the `check` tool; the turn ends until it's answered. */
export type CheckQuestion = {
  id: string;
  /** "probe" measures what the user already knows before a plan, "predict" asks before teaching (no wrong answer), "check" tests what was just taught. */
  role: QuestionRole;
  question: string;
  options: { value: string; label: string }[];
  multiSelect: boolean;
};

/** A free-recall prompt from the `explain_back` tool. */
export type ExplainBackQuestion = { id: string; question: string };

/** The student's answer, sent with `lesson_answer`. */
export type LessonAnswer = {
  /** Chosen option values (check) — empty with `dontKnow`. */
  answers?: string[];
  /** Free text (explain_back). */
  text?: string;
  dontKnow?: boolean;
  /** 0–100, how sure they were. */
  confidence?: number;
  /** Their own reasoning, in their words. */
  thinking?: string;
};

export type AgentEvent =
  | { kind: "text"; delta: string }
  | { kind: "tool"; label: string }
  | { kind: "toolStart"; id: string; category: ToolCategory; label: string; target?: string }
  | { kind: "toolEnd"; id: string; status: ToolStatus; detail?: string }
  | { kind: "error"; code: ErrorCode; message: string; retryAfterSecs?: number }
  | { kind: "approval"; id: string; summary: string; detail: string; action: "create" | "replace"; path: string; space: string; before: string | null; truncated: boolean }
  | { kind: "record"; record: UiRecord }
  | { kind: "approvalDone"; id: string; allowed: boolean }
  | { kind: "accessRequest"; id: string; space: string; path: string; reason: string }
  | { kind: "accessRequestDone"; id: string; answer: AccessAnswer }
  // An MCP server's tool waiting for the person (Settings › MCP servers › approval); answered with `agent_tool_approve`.
  // `shortcut`: an Apple Shortcut the space allows, reviewed before each run (the input is its text, not JSON).
  | { kind: "toolApproval"; id: string; server: string; tool: string; title?: string; description?: string; input: string; readOnly?: boolean; destructive?: boolean; shortcut?: boolean }
  | { kind: "toolApprovalDone"; id: string; allowed: boolean }
  | { kind: "cancelled" }
  | { kind: "end"; sessionId: string | null }
  // New: progress the model narrates between tool calls (Claude "update" thinking blocks, send_to_user).
  | { kind: "progress"; text: string }
  // New: the model's visible reasoning summary, when the provider returns one.
  | { kind: "thinking"; delta: string }
  // New: lesson tools. The turn ends after a question; the answer arrives through `lesson_answer`.
  | { kind: "check"; question: CheckQuestion }
  | { kind: "explainBack"; question: ExplainBackQuestion }
  // Automatic model fallback: notifies the renderer that the conversation switched to a working model.
  | {
      kind: "modelSwitch";
      from: { backend: string; model: string | null };
      to: { backend: "phaethon" | "claude-cli" | "codex-cli" | "gemini-cli"; model: string | null; effort: string | null };
      fromLabel: string;
      toLabel: string;
      reason: string;
    };

/** A message as `thread_load` returns it. */
export type UiMessage = {
  role: "user" | "assistant";
  text: string;
  attachments: { name: string; path: string; mediaType: string }[];
  index: number;
  records: UiRecord[];
  at?: number;
  /** New: an unanswered question this message ends with (lesson tools). */
  pending?: { kind: "check"; question: CheckQuestion } | { kind: "explainBack"; question: ExplainBackQuestion };
};
