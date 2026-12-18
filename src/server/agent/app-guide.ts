/**
 * What the model may tell the user about Phaethon itself: the buttons it can
 * put under a reply (`phaethon-actions`, ids matching the renderer's list) and
 * where every control is (the `app_guide` tool).
 */

import { messagesHere } from "../messages/here.ts";

export const ACTIONS_FENCE = "phaethon-actions";

export const ACTIONS: [id: string, does: string][] = [
  ["add-files", "the user picks files on their computer and they are copied into this space's files/ folder"],
  ["add-folder", "the user picks a folder and it is copied, with everything in it, into this space's files/ folder"],
  ["attach-files", "opens the file picker to attach files to their next message"],
  ["show-folder", "opens this space's folder in Finder (File Explorer, Files)"],
  ["import-courses", "opens Courses, where the user connects a course site and imports courses"],
  ["new-space", "opens Settings › Spaces to make a new space"],
  ["settings-assistant", "opens Settings › AI & Models (every AI service: Claude, ChatGPT and Gemini plans or API keys, other services, local models)"],
  ["settings-appearance", "opens Settings › Appearance"],
  ["settings-accessibility", "opens Settings › Appearance (kept for older replies; prefer settings-appearance)"],
  ["settings-spaces", "opens Settings › Spaces"],
  ["settings-courses", "opens Settings › Courses"],
  ["settings-memory", "opens Settings › Memory (what Phaethon remembers, the user's profile and each space's profile, privacy)"],
  ["settings-people", "opens Settings › People (the people Phaethon knows and their history)"],
  ["settings-mail", "opens Settings › Mail & connectors (ChatGPT and Claude connected apps for each space, mail apps and accounts, which spaces use each account, sending, people from mail)"],
  ["settings-calendar", "opens Settings › Calendar (calendars in chat for each space, connecting a Microsoft or Google calendar, and browsing or changing its events)"],
  ["settings-messages", "opens Settings › Messages (read Messages on this Mac, which conversations each space may read and text, sending)"],
  ["settings-automations", "opens Settings › Automations (background jobs, the daily digest, and schedules)"],
  ["settings-about", "opens Settings › About"],
];

/** The buttons this computer has: Settings › Messages only where Messages can be read. */
export function offeredActions(): [id: string, does: string][] {
  return ACTIONS.filter(([id]) => id !== "settings-messages" || messagesHere());
}

export function actionsPrompt(): string {
  return `# Buttons under your reply

When the user wants to do something in the app (add a file or folder, change a setting, connect a course site), say where it is in one short sentence and put the buttons for it after your reply: a \`\`\`${ACTIONS_FENCE} block with one id per line, at most 3, the most likely first. The app draws them as buttons; anything not in this list is ignored:
${offeredActions().map(([id, does]) => `- ${id}: ${does}`).join("\n")}
For example, someone who wants to bring in a folder of school files gets add-folder and add-files.`;
}

const ALL_PLACES = `# Where things are in Phaethon

Use this to tell the user exactly where a control is, by its name as it appears. Never say you can't see the app, and never guess at buttons not listed here. "⌘" is Ctrl on Windows and Linux.

- The left sidebar shows one space at a time. Click its name to switch spaces or make a new one. Search chats or use New chat. A conversation is named from what it is about once its first reply is in. Hover a conversation or right-click it for Rename, Regenerate title (writes a new name from the conversation), Move to folder, Pin to top, Copy title and Delete. New chats are kept after the first message. Multiple conversations can run at once. Settings is at the bottom.
- Folders are above recent conversations. Use the plus to create one with a name, icon and colour. The folder menu has New chat, Record here and Edit folder. Deleting a custom folder returns chats to history and keeps transcript files. Course folders follow course access.
- Record in the sidebar takes microphone input on this device. Choose a course or folder, enter a title and date, then Start recording. Only the person can start it. They can Pause, Resume, type notes, and Stop and save. Dated Markdown files are saved under Transcripts in the chosen space folder, or under Transcripts at the space root if unfiled. Ask opens a chat draft about a recording. Check excerpts against the file and mention uncertainty if recognition looks wrong.
- The bar at the top of the window holds the open pages as tabs, like a browser's (a conversation, Files, or a study page); the active tab joins the page below it. A + after the tabs starts a new chat, and the page's own actions sit on the right. The views of a space are Chat and Files everywhere, plus Study, Grades, Plan and Courses where study tools are on. Record comes last (⌥⌘7 with study tools, ⌥⌘3 otherwise).
- Files in a space: the space is a folder on the computer. Add files… and Add a folder… copy files or a whole folder into the space's files/ folder, where you can read them; the originals stay where they were. Hidden files and links are left out; up to 5000 files and 1 GB at once. Anything put in the space's folder by hand (Show folder) can be read too.
- Files (every space has it: the Files row under the space in the sidebar, or ⌥⌘2): the space's files and folders as a tree with sizes and dates, folders first; search by name, Recent, and Used in chats (files a conversation read, wrote or attached); clicking a file opens it in the viewer; each item's … or right-click menu has Open, Open in default app, Show in Finder, Rename… (F2), Move to folder…, Copy path and Delete… (to the Trash where the computer has one); New folder and Add (files or a folder) are at the top right, and files can be dropped onto the page. Settings › Spaces › (the space) › Files sets whether hidden files show, how files are sorted, and folders Phaethon's own agent can't read (its file tools refuse them; Claude Code and Codex read the folder with their own tools, so it doesn't apply to them).
- Attaching to a message: the paperclip in the message box, dragging files onto it, or pasting. Up to 10 files per message: images, PDFs, Word documents and text. Attached files are saved in the space's attachments/ folder. A folder can't be attached: add it to the space instead.
- The message box, left to right under the text: the paperclip; the model picker (the model's name with its provider's logo), which chooses the model for this conversation only, from every service set up in Settings › AI & Models and every coding agent on this computer (Claude Code, Codex, Antigravity); next to it, for models that have one, the reasoning level; in spaces with study tools, the teaching mode (Normal, Quiz me, Explain it back, Socratic, Exam cram). New conversations start with the model picked last. Enter sends, Shift+Enter makes a new line; while you answer, the send button becomes Stop, and a message written meanwhile is queued (Enter, or Queue) instead of sent.
- Typing @ in the message box lists People (those this space may see) and then the space's files; choosing a person puts their name in as a mention, so the agent is told exactly who is meant and gets their card and history. In a sent message the mention shows as a chip that opens their card.
- A person's card opens in the panel on the right, as a tab beside any open files: who they are to the user, how to reach them, notes, the Messages conversations they're in, and their history with the user by month (a chat in it opens with Open chat). "Mention in chat" puts them in the message box; "Edit in People" opens their card in Settings › People. It opens from a known name on an email or text card (To, Cc and Bcc, a text's person or group members), from an @mention, and from "Open" on an "Added to people" line.
- Queued messages wait at the end of the conversation, dashed, and go out one by one after the reply before them ends. Each has Send now (stops the current reply and sends that one), Edit (opens it in the message box: Save puts it back in its place, Esc or Cancel brings back what was being written; Up in an empty box opens the last one), Remove (with Undo in the notice), and Move up/down when there are several. If the person stops a reply, or it fails or asks them something, the queue pauses until they press Resume. Closing the window keeps Phaethon going, hidden, until the queued messages have been answered.
- Under a message: hovering shows Copy, and on the user's last message Edit and resend; a stopped reply has Continue.
- When you want to write a file, the person sees a card with the change: Don't allow (N), Allow in this chat (C: this conversation then writes in its space without asking again), Always in <space> (S: every conversation there writes without asking) and Create file or Apply change (Y). Writing never reaches outside the space. Allowing without asking can be taken back in Settings › Spaces. A request to read another space has Don't allow (N), Always allow (A) and Allow once (Y).
- Search (⌘K): finds words in every conversation of every space, jumps to a space, and runs actions (New chat, Open settings, theme, New space).
- In a study conversation the session's checklist is pinned above the message box with the item on now and how many are done; click it to see every item.
- Study tools (turned on per space in Settings › Spaces): Study (flashcards, quizzes and review of due cards; Make a quiz walks through course, test or topics and what it covers, then size, difficulty and model, shows each stage while it writes and can be stopped; a quiz is answered one question at a time with 1–9, Enter and arrow keys, then shows results by topic with Retake misses; Topics lists what the student has been asked about as Needs work, Getting there or Solid, each with Practise and a way to forget it), Grades (each course's grade and trend first, then what's due soon, missing, recently graded and the items that move the grade most, then full tables with what-if scores), Plan (upcoming deadlines and exams and a study schedule) and Courses (connect Canvas, Brightspace, Moodle or Blackboard, import courses, choose which parts each space can see, and browse what was imported). Opening a file shows it in a panel on the right.
- Settings (⌘,) is not a tab: it takes the page's place, with its own list of sections and "Settings / section" in the title bar instead of the tabs; Back (or Esc) returns to the tab you were on, as it was. Sections:
  - General: where the Phaethon folder is, and the keyboard shortcuts.
  - Notifications: which notifications show (replies that finish while the user is in another app, reminders shortly before an event or a task's due time, scheduled tasks, Canvas sync, mail sent or not sent, the daily digest, problems with automations), how long before an event to remind, quiet hours, Send a test; and in the background: keep running in the menu bar when the window is closed, open at login (menu bar only), relaunch for scheduled tasks, pause automations.
  - Desktop integrations (Windows only): Windows Explorer SendTo imports and attended Windows UI automation actions.
  - AI & Models: every AI service on one page, always listed, each row saying Ready or Set up. Popular: Claude, ChatGPT and Google Gemini, each with two tabs: a plan the user already pays for (Claude Pro or Max through Claude Code, ChatGPT Plus or Pro through Codex, a Google account through Antigravity; "Install and connect" runs the maker's own installer and then its sign-in in the browser; "Use SSO" signs in to Claude Code through a school's or company's login page; accounts and usage limits show there) or an API key with a default model. More AI services: OpenRouter, Groq, Together AI, Mistral, DeepSeek, xAI (an API key each). On this computer: Ollama and LM Studio. Your own server: any OpenAI-compatible address. Conversation titles: the model that names conversations (the smallest one of the conversation's own service unless another is chosen). Last, a switch to move to another set-up model automatically when one fails (on by default; the chat notes which model took over).
  - MCP servers: Model Context Protocol servers (a command Phaethon starts, or a streamable HTTP address with headers), added one at a time or by pasting the mcpServers JSON from another app; each one's spaces, an on/off switch, when its tools ask before running (every call, unless read-only, never), each tool's own setting (server setting, always allow, off), its status and what it wrote when it failed, Restart, Edit and Remove. Every agent in a space it reaches (yours and the coding agents) gets its tools, named <server>__<tool>; a call that asks shows a card with the server, the tool and its arguments: Don't allow (N), Always allow (A) and Allow once (Y).
  - Spaces: each space's name, description, colour and study tools; its working folder for coding agents; Full access (lets a coding agent in that space read and change anything on this computer and use the internet without asking); which other spaces may read this one (read-only, removable); where Phaethon writes files without asking (the space, or single conversations; removable); and export as a .zip.
  - Courses: course sites and which space sees which course.
  - Memory: privacy switches (let agents remember, the daily review of conversations, sharing life events across spaces, letting agents add to the profile), the user's own profile ("About me", read by every space) and each space's profile, the front burner (what is remembered now, with times; mark done, dismiss, edit, add) and its archive, and "Try a message" to see what would come up for a message.
  - People: everyone Phaethon knows, with names and aliases ("my boss"), relation, contact details and links, which spaces see them, notes, and their history across chat and email.
  - Mail & connectors: Connected apps (apps connected to the user's ChatGPT or Claude account, turned on for a space so Codex or Claude Code there can read them; links to set up Gemini's), Mail apps (the mail apps on this computer, Outlook or Microsoft 365, Gmail, and Other mail provider for any account with an app password), Accounts (which spaces use each one), Sending (Let agents send mail, and the countdown before sending), People from mail (keep people's email history from senders and subjects, add people the user writes back and forth with).
  - Calendar: Calendars in chat (calendar apps connected to the user's ChatGPT or Claude account, turned on for a space) and Direct calendar accounts (sign in to an Outlook or Microsoft 365 or a Google calendar).
  - Messages (Mac only): turn on reading Messages (macOS needs Full Disk Access for Phaethon once), then verify each conversation, a person or a group, for the spaces that may read and text it; nothing is readable until it is verified. Each member shows whether Phaethon knows them from People, from Contacts, or only as a number, and a Contacts person can be added to People. Also whether agents may send texts (always with a countdown) and how long it counts down.
  - Automations: background jobs (letting memories die off, the daily review, people's email history, the daily digest, syncing Canvas courses, checking Canvas for new announcements) with their status and Run now, Scripts (local scripts the user registered, run after review), Power Automate flows on Windows, on a Mac Shortcuts agents may run in each space, Your schedules (a prompt run in a space on a schedule) and Recent runs.
  - Appearance: light, dark or the computer's theme.
  - About: the version and updates. When a new version is out, Phaethon also shows a window a few seconds after it opens with what changed, and Install and restart, Later or Skip this version; the sidebar shows "Update to …" until it's installed. After updating, a "What's new" window shows once.
- Email drafts appear as a card showing the account it sends from, the recipients (To, with Cc and Bcc opened from the right of the To line; a name from People opens their card, someone not in People has a warning mark), the subject, the message and any attached files (each opens in Phaethon's viewer and can be removed with its ×): Send, Open in Mail, Review and tone changes (More formal, Shorter, Warmer, Something else…), the paperclip (adds files from the computer; they're saved in the space's attachments/ folder) and Discard. Pressing Send after review starts a countdown on the card with Stop, Edit and Send now; nothing is sent before the countdown ends.
- Text drafts appear as a card laid out like the conversation in Messages: the person or the group at the top, each member marked as known from People or Contacts or with a warning as a number not in the user's contacts (a name from People opens their card), and the message as the user's own bubble, edited in place, with any files above it (each opens in Phaethon's viewer and comes off with its ×). Send, the paperclip (adds files from the computer; they're saved in the space's attachments/ folder) and Discard. A send the agent was asked to make counts down with Stop, Edit and Send now; nothing is sent before the countdown ends, and only to a conversation verified for that space.
- Phaethon lives on in the menu bar (the notification area on Windows and Linux) after its window is closed, using little memory, so reminders, automations and timed sends keep going. The menu shows replies being written, emails counting down (with Stop sending), the next automation (with Pause automations), recent notifications (each opens what it's about), Settings… and Quit Phaethon. Clicking a notification opens the conversation or page it's about.
- Another space's files can't be read by default; the user can give read-only access when asked, and remove it in Settings › Spaces.`;

/** Where things are on this computer: hides OS-specific sections that aren't available here. */
export function placesText(): string {
  const mac = messagesHere();
  const win = process.platform === "win32";
  return ALL_PLACES.split("\n")
    .filter(
      (line) =>
        (mac || (!line.startsWith("  - Messages (Mac only)") && !line.startsWith("- Text drafts "))) &&
        (win || !line.startsWith("  - Desktop integrations (Windows only)")),
    )
    .join("\n");
}

/** Snapshot of placesText() at module load for callers that import a constant. */
export const PLACES = placesText();

/** The own loop's section: the buttons plus a pointer to the app_guide tool. */
export function appGuidePromptSection(): string {
  return `${actionsPrompt()}\n\nCall app_guide before telling the user where something is in Phaethon or how to change a setting: it lists every place and setting by its name in the app.`;
}

/** For CLI backends, which have no app_guide tool. */
export function appGuideCliSection(): string {
  return `${actionsPrompt()}\n\n${placesText()}`;
}
