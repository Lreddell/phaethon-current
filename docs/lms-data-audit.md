# What Phaethon keeps from a course site

An audit of the Canvas sync: what it reads, what the Canvas REST API offers a
student's own session beyond that, and what is left for later. The other
adapters (Moodle, Blackboard, Brightspace) share the same types
(`src/server/lms/types.ts`), so the notes on shape apply to them too.

Everything is read with the student's own signed-in session, with `GET`
requests only, and lands as plain Markdown and JSON in the vault. Endpoint
shapes are from <https://canvas.instructure.com/doc/api/>; the tests run
against fixtures built from those pages, never a real account.

## Read before this change

| Data | Endpoint | Lands in |
| --- | --- | --- |
| Courses and term | `/courses?include[]=term` | the course list |
| Syllabus, front page | `/courses/:id?include[]=syllabus_body`, `/front_page` | `syllabus.md`, `README.md` |
| Menu | `/courses/:id/tabs` | decides which sections exist |
| Files and folders | `/courses/:id/folders`, `/files` | `files/…` |
| Pages | `/courses/:id/pages`, `/pages/:url` | `files/…` as Markdown |
| Assignments | `/courses/:id/assignments` | `assignments.md`, due dates |
| Announcements, discussions | `/courses/:id/discussion_topics` | `announcements.md` |
| Quizzes (description only) | `/courses/:id/quizzes` | `assignments.md` |
| Modules and their items | `/courses/:id/modules?include[]=items,content_details` | `README.md` outline, linked files |
| Course grade | `/courses/:id/enrollments?user_id=self` | `grades.md` |
| Assignment groups | `/courses/:id/assignment_groups` | `grades.md` |
| Score per assignment, comment text | `/courses/:id/students/submissions?student_ids[]=self&include[]=assignment,submission_comments` | `grades.md` |

Missing: anything about the submission itself (what was handed in, when, how
many times, the score of each attempt), rubrics, comment authors and
attachments, how the grade moved, grading periods, and the outside tools a
course uses.

## Added

| Data | How | Lands in |
| --- | --- | --- |
| Submission state, time, attempt number, late/missing/excused, seconds late, points deducted, late policy | fields of the same submissions request | `feedback.md`, `.phaethon/grades.json` |
| Every attempt with its own score and grade | `include[]=submission_history` | `feedback.md` |
| Text entries and submitted addresses | `body`, `url` of each attempt | `feedback.md` |
| The student's own submitted files | `attachments` of each attempt, fetched from Canvas's own file addresses | `submissions/<assignment>/attempt-N/<name>` |
| Comments with author, time, attempt and attachments (as links) | `include[]=submission_comments` | `feedback.md` |
| Rubric as marked: criteria, ratings, points, comments | `include[]=rubric_assessment` with the assignment's `rubric` | `feedback.md` |
| Grade over time | written on each read | `grades-history.jsonl` |
| Grade per grading period | `/courses/:id/grading_periods`, then enrollments with `grading_period_id` | `grades.md`, history |
| Connected apps: name, where they appear, the Canvas page that opens them, the documented launch call | `/courses/:id/tabs`, module items and assignments of type external tool, `/courses/:id/external_tools?include_parents=true` when allowed | `apps.md`, a line in `README.md` |

### Files in a course folder

- `grades.md`: the grade now, by grading period where the course has them, and each assignment's score.
- `grades-history.jsonl`: one JSON object per line, only ever added to. A line is written when the course grade, a period's grade or an assignment's score differs from the line before, so the file grows with the grades and not with how often they are read.
- `feedback.md`: per assignment, the attempts, lateness, comments and rubric, written for an agent to read.
- `submissions/<assignment>/attempt-N/`: the files handed in, each with a text copy (`name.pdf.md`) where one can be made, like the course's other files. Files are skipped when already there and unchanged (size, version, hash), when over the per-file size limit, and past 500 per course.
- `apps.md`: the outside tools the course uses, grouped by tool, with what each is usually for.

### Access

Two new parts join the six in `<vault>/.phaethon/course-access.json`:
`submissions` (`feedback.md`, `submissions/`) and `apps` (`apps.md`).
`grades-history.jsonl` belongs to `grades`. A space granted before the parts
existed gets `submissions` where it had `grades` and `apps` where it had
`overview`, once, when the file is upgraded (`"_version": 2`); after that the
parts are independent. A space without `submissions` gets grades without the
submission details, and the lines in other files that describe outside tools
are left out for a space without `apps`.

## Connected apps (LTI)

What a student session can list: the tool's name, where it sits in the course
(menu, module item, assignment), and its Canvas page. Listing every installed
tool (`external_tools`) is often refused for students (401); the sync then
works from the menu, modules and assignments alone.

Canvas documents `GET /courses/:id/external_tools/sessionless_launch`
(by tool `id`, `url`, `assignment_id` or `module_item_id`), which returns a
one-use address that opens the tool signed in as the student. Phaethon writes
that call down next to each tool and **does not make it**: what comes back is
the tool's own session, and reading a tool's pages with it would be scraping a
third party. The docs give no lifetime for the address and say LTI 1.3 tools
may behave differently. No tool key or secret is read, kept or needed.

What comes through Canvas itself, and so is already covered:

- A tool that reports a grade back does so as a normal submission: score, comments and timing arrive with the other grades.
- A tool placed as an assignment is listed with its due date and points.

What stays inside the tools and is not fetched:

| Tool | Holds | A route later |
| --- | --- | --- |
| Gradescope | scanned submissions, per-question rubric marks, regrade requests | the student's own export from the tool; no student API |
| Piazza, Ed Discussion, InScribe | course Q&A | the tool's own export or sign-in by the student |
| Top Hat, iClicker, Poll Everywhere | attendance, in-class answers | only the grade synced back to Canvas |
| McGraw Hill Connect, Pearson MyLab, Cengage, WebAssign, zyBooks | homework, e-text, attempts | only the grade synced back |
| Panopto, Kaltura, YuJa, Zoom | lecture recordings, captions | captions where the tool offers the student a download |
| Turnitin | similarity reports | the report link on the submission, opened by the student |

Any of these would need the student's own sign-in to that tool and its
published way of exporting; none is attempted.

## Offered by the API and not read yet

- Quiz results per question (`/quizzes/:id/submissions`, New Quizzes has no student API).
- Discussion replies and the student's own posts (`/discussion_topics/:id/view`).
- Calendar events that are not assignments (`/calendar_events`), and the planner (`/planner/items`).
- Inbox conversations (`/conversations`).
- Peer reviews (`/assignments/:id/peer_reviews`), groups (`/users/self/groups`).
- Class statistics per assignment (`include[]=score_statistics`), when the teacher shows them.
- Learning outcomes (`/courses/:id/outcome_rollups`).
- Annotated copies of a submission (DocViewer): only a preview address, no API.
- Attachments on comments are linked, not downloaded.

## Limits found

- Throttling: the docs now describe `429` for a spent quota; older Canvas sends `403` with "Rate Limit Exceeded". The adapter waits and retries on both.
- `attachments`, `submission_history`, `rubric_assessment`, and a comment's `attempt` and `attachments` appear in real responses but not in the documented object examples, so every field is optional when parsed.
- File addresses in responses carry a `verifier` token. It is used in memory for the download and removed from anything written to disk or sent to the interface.
- Grading periods cost one enrollments request each (at most 12).
- A grade a teacher has hidden stays hidden; the history then records no percentage for that read.
- History starts when the feature first runs; earlier movement is estimated in the Grades page from due dates.
- Caps: 500 submitted files a course, 20,000 characters of a text entry, 300 apps.
- Refreshing grades updates `grades.md`, `feedback.md` and the history; submitted files are downloaded on import and sync.
