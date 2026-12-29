import { useEffect } from "react";
import { Icon, type IconName } from "./Icon";

// The longer companion to the quick tour — one scrollable page describing
// each tab and the small language Nowspace uses (priorities, horizons,
// tokens), with annotated screenshots. Opened from the ? help menu or the
// tour's last step. Screenshots live in public/help/ (regenerate from a
// staged demo vault with hover icons forced visible).

/** A help line: an icon from the app's set, or a short text label (a
 *  priority badge, a key) where the thing being explained is text. */
type Item = { icon?: IconName; label?: string; text: string };

const TASK_ICONS: Item[] = [
  { icon: "task-open", text: "The circle marks a task done (and undone). Done tasks stay on the day — they are your history." },
  { label: "A1", text: "The priority badge: A–D plus an order number. Click it for the quick menu — change priority, move the task to another weekday, or park it back in the bucket (plain or at a horizon)." },
  { icon: "waiting", text: "Mark the task as waiting on someone. A waiting task shows the hourglass in front of its name until you clear it." },
  { icon: "timer-start", text: "Start the time tracker on this task (pauses whatever was running)." },
  { icon: "pin", text: "Pin — only with contexts enabled: keeps a personal or volunteer task visible while Work is selected." },
  { icon: "focus", text: "Focus: bolds the task, and offers two ways to settle into it. Ultra focus curtains every other task off the day — no clock, lift it when you're done. Or give it a pomodoro, 15 or 30 minutes, and curtain the rest from the timer if you want both." },
  { icon: "steps", text: "Break the task into steps, or expand existing ones. An amber count means the task is an epic — ticking a step then records it as its own completed task for today." },
  { icon: "notes", text: "Tap to open the task's linked note. Hold it (or right-click) to manage the links instead — open, remove one that no longer applies, or point it at a different note. A small number shows how many notes are linked; with more than one, a tap opens the list." },
  { icon: "move-to-group", text: "Move the task to another group — the same gesture as the time tracker's sub-project picker, and for the same reason: filing something under a name you chose." },
  { icon: "delete", text: "Delete the task." },
];

const CORNER_ICONS: Item[] = [
  { icon: "vault", text: "Vault browser — a side panel with your vault's folders and notes. Search by name, open any note in the built-in editor, drag one onto a task to link it, and make a new note, call note or folder in whichever folder you have open — anywhere in the vault, not just your starred ones. Every row carries a + that drops a [[link]] into what you're writing, and, while the day's notes hold a selection, a scissors button that moves that text into the note. It sits in the Plan, Bucket and Notes tabs." },
  { icon: "carry-over", text: "Carry forward — the badge counts open tasks from earlier days. Open it to pull them into the day you're planning, mark them done after the fact, or send them to the bucket. A second carry-forward button appears when last week left tasks behind." },
  { icon: "bucket", text: "Bucket panel — a slice of your bucket beside the plan (the badge is its size). Horizon chips filter it (n by default); tap a task to add it to the day, or drag it onto the plan." },
];

const SECTIONS: { id?: string; title: string; img?: string; imgAlt?: string; imgClass?: string; items?: Item[]; body: string[]; diagram?: "funnel" }[] = [
  {
    title: "Your vault — plain files you own",
    body: [
      "Everything in Nowspace is stored as readable markdown files in your vault folder: a week plan, a bucket list, habits, a time log, notes and diary entries. You can open the same folder in Obsidian or any editor — Nowspace reads and writes the exact same files, and nothing is locked in.",
    ],
  },
  {
    title: "Plan — the week, one day at a time",
    img: "/help/plan.png",
    imgAlt: "The Plan tab: day view with grouped tasks, notes panel and toolbar",
    body: [
      "The compass in the top-left corner is home: from any tab it opens the Plan on today, in the Day view. The Plan tab is for the days around now: it opens the multi-day view you used last (Full week the first time). With the weekly review switched on, the compass opens the Slate instead.",
      "The Plan tab shows one day (or a grid of days) with tasks grouped the way you group them. One row carries it all. On the left: the week arrows, the week (press it for a calendar), and a chip with today's date that takes you back to today \u2014 solid while you are on today, outlined when you are anywhere else. Then the week as seven round day buttons; a small dot under a day means it has open tasks, and the count is in its tooltip. In the Day view the day you are on is solid; in a multi-day view the days on screen sit in a tinted band and today stays solid. On the right, the toolbar filters by context (Tag) and by group (Filter), and View is one chip showing the current view that opens a short menu of the others. The row stays one line at any width: when it runs out of room, Tag and Filter fold to chips, and whatever still does not fit moves into a More menu (\u22ef) at the end of the row \u2014 on a phone, where the week reads \u201cW50\u201d, that is usually all of the toolbar. The week's goals are a Goals chip at the start of that toolbar rather than a banner of their own \u2014 it carries the count, and opens the panel underneath when you press it. The habits chip has moved too: it sits on the day's own line beside Notes. That line measures itself rather than the window \u2014 opening the notes panel halves the column it lives in \u2014 and gives up \u201con track\u201d first, then the weekday badge, rather than drop Notes and Diary onto a second line. It takes them back as the column widens. Press a cluster's label to fold it away to a chip and the chip to bring it back \u2014 what you fold is remembered. The toolbar keeps to one line: open a cluster that will not fit and another folds to its chip to make room — Filter gives way first, then View, and Tag is the last to go. The one you just opened is never the one that gives way. A fold the width forced is for this window only: it is not written to your settings or carried to your other installations, and it is given back \u2014 widen the window and the clusters it closed reopen on their own, most protected first, until the row is as full as it will go. A fold you pressed for stays folded however much room there is. Bucket and Time hold their toolbars the same way — in Bucket, Stage is the first to give way. Tick the circle to complete a task; click its text to edit it, right where you clicked; double-click a task to add a new one right below it, or empty space to add one there; while editing, double-click a word to select it; drag to reorder or move between days. In the multi-day views a narrow column holds each task to two lines; hover for the rest.",
      "Carry forward brings unfinished tasks along from earlier days whenever you're ready. Notes and a per-day diary live beside the task list.",
      "Press the week number itself for a calendar. Weeks run down the left, days across, and pressing either goes there — a week number keeps the weekday you were on, a date opens that day. It steps back by month or by year as far as your archive goes, and greys out the weeks with no file so looking for an old note is reading rather than guessing. It only looks back: next week is as far forward as a week file goes.",
      "The day strip stays whatever View you choose, and lights the days that View is showing: Mon-Fri lights Mon to Fri, Weekend lights Sat and Sun, Full week lights all seven, and in Day, 2 Day or 3 Day the lights move with the ‹ › arrows. Those three are windows you move through the week; Mon-Fri, Full week and Weekend are spans and always show exactly the days they are named after — a screen too narrow for them scrolls sideways rather than quietly dropping a day. Pressing a day in a span opens that day. Today is outlined rather than filled, so it stays legible as today whether or not the View is showing it. Each day carries its date — Mon 6 — the way the week file writes it.",
      "The day's notes are a notepad — write in them during a call and sort it out afterwards. To file a piece of them where it belongs, select the lines, open the vault browser and press the scissors on the note's row: the text becomes a dated entry at the top of that note's log, and a [[link]] is left where it was. The scissors are only there while something is selected, and it never takes you out of the day you are in — the confirmation offers to open the note rather than opening it.",
      "A line in a vault note that starts with \"AP\" is an action point. Link that note from the day's notes and the action-point strip offers them: whatever you take on is marked AP→ in the note, so it is never offered twice. Pick them and send them where they belong: the bucket button puts them in the bucket, or press a day — Mo Tu We Th Fr Sa Su — to put them straight onto that day of the week you are looking at, for the ones a call already decided. The newest call is picked for you; All and None change that, and the close button retires the ones that were never going to happen, marking them AP ✗ where they were written rather than routing them through the bucket just to discard them. The note's link travels with the task, so completing it writes AP ✓ back into the call — the note ends up reading as the record of what came of it.",
      "Long task that turned out to be a project? Break it into steps with the steps icon (the white elephant), then mark it as an epic in the badge menu: from then on, ticking a step records it as its own completed task for today, and the epic completes itself when the last step is done.",
      "A group header carries the controls for the group as a whole. The plus under a line adds a task at the top and the plus over a line adds one at the bottom — what arrives in a group is often the thing to look at first, and the foot of a long group is where it goes to be forgotten. The play button puts the clock on the group itself, for the hour that belongs to all of Rotary rather than to one task in it: it logs as \"Rotary: general\", so the Time tab counts it against Rotary like any other entry, and you no longer need a stand-in task to hang it on. While it runs the play button becomes a square and pressing it stops the clock. The arrow moves the whole group to another day, and the grip handle drags it up or down the day.",
    ],
  },
  {
    title: "Anatomy of a task",
    img: "/help/task-row.png",
    imgAlt: "A task row with all its action icons visible",
    items: TASK_ICONS,
    body: [
      "Every task row carries the same small toolkit, split in two. What the task already is — its steps, a note it links to, focus, a pin — sits straight after its name at full strength, with the waiting hourglass in front of it. Those are facts, so they stay put however narrow the row gets.",
      "What you can do to the task is the other half: the icons appear across the row when there is room for them, and fold behind a ⋯ after the name when there isn't — a phone, or a day column in a multi-day view. Same set either way.",
    ],
  },
  {
    title: "Moving tasks — drag, or tap",
    items: [
      { icon: "drag", text: "Drag a task up or down to reorder the day, or drop it on another group to refile it. Groups themselves reorder by their grip handle. First and last are bands rather than hairlines: the strip above the first task — the “+ Add task” row included — means “put it at the top”, and everything below the last task means “put it at the bottom”. The list no longer shifts under the pointer when a drag starts, so where you let go is where it lands." },
      { icon: "plan", text: "In the multi-day views (3 Day, Mon–Fri, Full week), drag tasks straight between day columns. In Day view, the badge menu's weekday row makes the same jump — tap the badge, tap a day." },
      { icon: "forward", text: "Something that won't happen this week? In the badge menu, tap \u2192 before a day and the same seven buttons mean next week instead. The task lands on that day of next week's plan, and this week keeps a ticked line with an hourglass — the record that it moved on rather than finished. Next week's plan becomes the live week by itself when the week turns, so nothing needs remembering and nothing goes through the bucket. The arrow then flips to \u2190 \u2014 press it again and the days mean this week once more. From next week it points back the other way and pulls a task into this week, leaving nothing behind: a week that hasn't started has no history to keep. Carried work joins the group it belongs to rather than landing at the end of the day." },
      { icon: "bucket", text: "Drag a task onto the bucket button in the corner to send it back to the bucket. The badge menu does the same with more control: park it plain, or at a horizon (n / nw / m), in two taps." },
      { icon: "carry-over", text: "From the carry-forward and bucket panels, drag an item onto any day button in the week strip to file it into that exact day — or simply tap it to add it to the day you're viewing." },
      { icon: "steps", text: "Drag a step out of an elephant breakdown to promote it to a full task (the up arrow does the same on touch); drop a task onto another task's steps to demote it into one." },
      { icon: "notes", text: "Drag a note from the vault browser onto a task to link it, or into the notes area to insert a [[wiki link]]." },
    ],
    body: [
      "Where a task lives — its position, day, group, or whether it's in the plan at all — can always be changed two ways: by dragging on a computer, or through the priority-badge menu, which works everywhere and is the path on phones and tablets. Nothing is drag-only.",
    ],
  },
  {
    title: "The corner buttons",
    img: "/help/corner.png",
    imgAlt: "The floating buttons in the bottom-right corner",
    imgClass: "max-w-[220px]",
    items: CORNER_ICONS,
    body: [
      "The floating buttons in the bottom-right corner of the Plan tab open side panels. The bar along the very bottom shows autosave state, undo/redo, and the running timer with its stop button.",
    ],
  },
  {
    title: "Basic or Advanced",
    body: [
      "Settings › How you work decides how much of Nowspace is switched on. Basic is plain GTD: groups, priorities, horizons (n / nw / m) and weekdays — capture something, give it a priority, put it on a day.",
      "Advanced doesn't switch anything on by itself — it reveals the Funnel switch, with a ? that opens the right part of this guide. The Funnel adds stages, the shaping question, t-shirt sizes, the weekly review and the Slate: a way of refusing to schedule work you haven't thought about yet, since nothing reaches a weekday until it's Ready.",
      "With the Funnel off — whether you're on Basic, or on Advanced without it — none of its marks are written into your vault, and marks already there are never touched. Your stages, sizes and shaping questions stay in the files, ignored; switch the Funnel back on and they're as you left them.",
    ],
  },
  {
    title: "Bucket — everything for later",
    body: [
      "The bucket holds anything you might do someday, organised into groups. Add quickly from the top bar (\"Group: task\" files it under the group), set priorities, and give tasks a horizon: n means this week, nw next week, m next month — written into the file as nA:, nwB:, mC: prefixes.",
      "The Board view lays the same tasks out as horizon columns — This week, Next week, Next month, Someday — so you can sweep through and park things where they belong. Tasks show how long they've been in the bucket; nothing leaves until you pick a weekday in a task's badge menu.",
      "Steps under a bucket task can be promoted to standalone tasks with the up arrow, inheriting the parent's group, priority and horizon.",
      "When you've set up tags (Work / Volunteer / Personal in Settings), the bucket splits into a lane per tag — a hairline, the tag's name, and how much sits under it — so you can review one area at a time. Clicking a lane's bar folds every group in it. Groups with no tag land under Personal.",
      "Each group header carries a grip handle: drag it onto another group to reorder, or onto a tag's bar to move the whole group to that tag (which updates the group's tag in Settings, so the Plan tab agrees). \"Sort by tag\" then reorders the file so the groups sit in lane order — task order inside a group is left alone.",
    ],
  },
  {
    id: "funnel",
    title: "Bucket stages — the funnel",
    diagram: "funnel",
    body: [
      "The funnel is optional: Settings › How you work › Advanced, then the Funnel switch. With it off, the Bucket is plain GTD and none of what follows appears — nor is any of it written into your vault.",
      "Everything you capture lands in Captured. Nothing is judged there and nothing is required — capture stays fast on purpose, because an inbox you hesitate to use is an inbox you stop trusting.",
      "Once a week you promote a few items into Shaping. This is the small set of topics you're actively carrying — at most four, because the limit is what makes it a priority list rather than a pile. Each one holds a question rather than a title, since your mind works on questions and ignores nouns.",
      "Ready means bounded: the item has a size (s/m/l), and steps if it needed breaking down — a task that is itself the action just gets a size (on a captured item, tapping a size in the badge menu marks it Ready in one tap). Only Ready items can be scheduled in the Plan tab. This is deliberate: an unbounded topic can't be scheduled honestly, and pretending otherwise is how weeks quietly fail.",
      "Dormant is a decision, not a failure. A dormant item has a wake date and stays silent until then. Parking something on purpose feels completely different from carrying it undecided, and most of the weight you feel in a task list comes from items in the second category.",
      "Discarded items record why they were dropped — no agency, already decided, or not yours. The reason is what stops the same topic reappearing next month.",
      "The Stage chips filter the bucket by stage. \"Open\" is the one you'll sit in: Captured plus Ready — everything actually in play. It leaves out Shaping (which has its own strip above the list), Dormant (silent until its wake date) and Discarded (kept only as a record). The other chips are for when you want exactly one stage: what's waiting to be judged, what's parked, what you dropped and why.",
    ],
  },
  {
    title: "Notes — several open at once",
    body: [
      "Opening a note from a task's note icon, or from a [[link]], adds it to the Notes tab as a sub-tab. Tap a sub-tab to read that note; the tabs stay put while you work in Plan or Bucket, so you can carry a few notes through a session instead of losing one each time you open another.",
      "Settings decides how many stay open — five by default. Past that, opening another closes the note you've left unread longest. The pin keeps a note open so it's never the one closed, which means pinning more than the limit simply grows the strip. Drag a sub-tab to reorder, × closes one, and \"Clear all\" closes everything including the pinned ones.",
      "The open set lives in the shared settings file, so the same notes are open on the Mac app, the mini and your phone.",
      "The vault button opens the vault beside what you're reading: browse or search, and anything you open joins the strip as another sub-tab. New notes and folders can be made in whatever folder you're looking at, which is how a call note gets filed somewhere you hadn't set up in advance.",
    ],
  },
  {
    title: "Solve and rehearse — the Slate",
    body: [
      "Shaping items are marked solve or rehearse. Solve items are open problems: they generate loops, so the Slate shows them in the morning and hides them after your evening cutoff. Rehearse items are practice on things you already know — a question you got wrong, a form you keep misusing. They resolve nothing and start nothing, which makes them safe to look at before sleep.",
      "One rule worth keeping: don't take rehearse items to an AI chat. The value is in the effort of recalling; being handed the answer removes the part that makes it stick.",
      "The Slate opens from the Nowspace compass in the top-left corner — tap the logo, at any hour; tap it again to leave. It has no tab on purpose: it's a pause, not a destination. After your evening cutoff a small half-moon appears beside the logo — a quiet state signal, never a badge.",
      "The Slate also has a capture box, so the pre-sleep ritual becomes read-then-write: glance at what you're rehearsing, put down whatever surfaced, let it go. If you like a morning trigger, add an \"open the slate\" habit — opening it may be tracked; thinking may not.",
    ],
  },
  {
    title: "The weekly review",
    body: [
      "Five minutes, once a week — the Review button on the Bucket tab. You reconcile what slipped, check whether your Shaping items produced anything new, refill empty slots, and set one line for the week.",
      "If an item slips three weeks running, you'll be asked one question: was it too big, or was it not actually important? Too big sends it back to Shaping to be re-scoped. Not important sends it to Dormant. Those are the only two honest answers, and the system would rather you gave one than carried it a fourth week.",
    ],
  },
  {
    id: "handoff",
    title: "Handing work to an agent",
    body: [
      "Only where it's already in use: Settings › How you work › Advanced shows the Agent handoff switch when handoff is on or agent areas are set up. It isn't offered otherwise.",
      "A Bucket item can be handed to an agent for the area it belongs to (the Handoff button, or \"agent\" in an item's badge menu). You attach the notes the agent should read, name what you expect back — a diagnosis, a patch, some options, a critique — and Nowspace checks that everything you named stays inside that one area.",
      "If a note reaches outside the area, through a link or an embed, the handoff isn't available. That isn't strictness for its own sake: the whole point of separating areas is that one customer's material never reaches an agent working for another, and a check you can click past isn't a check.",
      "Captured items can't be handed off. Neither can rehearse items — the value of practice is the effort of recalling, and an answer removes it.",
      "What comes back arrives in the Returned lane and lands in your inbox as Captured, exactly like anything else you write down. It doesn't become a scheduled task, and nothing is promoted on your behalf. The agent can help you answer a question; deciding which questions you carry stays yours.",
      "Why only three at once? The same reason there are only four Shaping items. Agent work is fast, satisfying and visible, which makes it the easiest thing in your week to do instead of the work that was actually due. Three in flight, and a fourth asks you which one is finished.",
    ],
  },
  {
    title: "Repeating work",
    body: [
      "Some things come back. Nowspace treats them as two different species, because missing them means two different things.",
      "If missing it creates a debt — a bill unpaid, a chore undone, a customer unvisited — it's a recurring task. Tap the repeat icon on any Bucket task and pick when it comes back: weekly (with clickable days of the week, or none to just come up that week), or monthly on a day of the month. The task keeps its links and everything else it already has; the repeat icon moves to the left of the task, hovering it shows the schedule, and clicking it changes, pauses or stops the repeat. Sized tasks respawn Ready; unsized ones arrive as plain Captured and take the one-tap size like any capture — the funnel decides readiness, the repeat only decides when a copy appears.",
      "If missing it only breaks a pattern — practice, exercise, a morning ritual — it's a habit. Habits have no overdue state, because Tuesday's missed practice can't be done on Wednesday; there's nothing to catch up on, only a pattern to resume.",
      "There is only ever one live copy of a recurring task. If the bill task is still open when the next month's date arrives, Nowspace doesn't add a second — it moves the date forward and quietly notes the miss. Thirty overdue copies of the same chore is an accusation, not a plan, and Nowspace refuses to build one. If a recurring task keeps not happening, the weekly review will ask you one question: wrong cadence, too big, or not a task at all? Sometimes the honest answer is that it's become a habit — and there's a path for that.",
      "Some recurring work is measured from the last time it happened, not from the calendar — visiting a customer every six weeks or so. These don't appear as dated tasks, because the actual date needs agreeing with another human. Instead, when the interval has passed, the template surfaces in your weekly review, and accepting it creates a task whose first action is to propose a date. The review is the reminder; nothing pings you.",
    ],
  },
  {
    title: "Why Nowspace never notifies you about overdue work",
    body: [
      "It doesn't, and it won't. See the principles (Philosophy in the help menu).",
    ],
  },
  {
    title: "Habits — gentle rhythms",
    body: [
      "Recurring habits for body, mind and soul, ticked through the week. A small strip on the Plan tab keeps them visible without turning them into chores.",
      "Each habit's row on the Habits tab carries a small graph of the last twelve weeks and this one: a bar per week, the dashed line where a week counts as met. Hover a bar for its number.",
      "A target is a floor, not a ceiling. Once a weekly habit has met it, its chip folds to a small ✓ that's still one tap away — a sixth run on a 5x/week habit counts, and shows as 6/5.",
      "To shift your focus, pause a habit from the Habits tab. It leaves the Plan tab and the week's count, keeps its history, and comes back when you start it again. Both days are noted on the habit's line in Plan Week Habits.md — \", paused 2026-09-01..2026-09-14\" — so paused weeks show as a quiet · in the history rather than as missed ones, and an established habit stays established. A pause is a choice, not a lapse — nothing counts it against you.",
      "A habit can link the note that explains how — the steps of the form, the routine, the checklist. Pick it with the note button in the Habits editor (the same vault panel tasks use), or write \", [[Note name]]\" on the habit's line in Plan Week Habits.md. The note icon lives inside the habit's chip, wherever the habit does. You never need a placeholder task just to keep instructions findable.",
    ],
  },
  {
    title: "Time — one timer, honest logs",
    body: [
      "Start the timer on whatever you're doing; stop it from the bar at the bottom of the Plan tab or from the Time tab. Entries are edited in place — click a time, duration or description and type. Past entries can be added manually with a start and end or a duration.",
      "The filters sit at the top with the entry row under them, both stuck there as the log scrolls — starting or adding a time is one press away whatever you have scrolled past. From 768px the log and the distribution sit side by side: tap a slice or a legend row and the log beside it narrows to that company, and the chart opens into its sub-projects. In the narrower half of that range the legend sits under the donut rather than beside it, which keeps the whole column to 14rem and leaves the log the rest. Below 768px there is no room for a second column at all, so the chart anchors to the bottom of the screen and stays there while the log scrolls behind it \u2014 it is on screen either way, and the Chart button in the toolbar is what puts it away and gives the log the whole width. Export, at the right of the chart, copies the invoice summary for whichever company you have tapped and sets the summary at the bottom to it, so you can check the figures it copied.",
    ],
  },
  {
    title: "Settings — your setup, everywhere",
    body: [
      "Vault location, reference folders, contexts and the diary folder — plus the text size, the theme and this guide, at the top under Appearance & help. The theme also switches from the header: the sun or moon at the right of the tab bar, or Theme under More on a phone. It follows the device until you choose; System in Settings, or in More, makes it follow again. Shared settings live inside the vault itself, so if you sync the vault between machines, every install sees the same configuration. Theme and text size are the exceptions: they stay on the device you set them on, so a phone reading the same Nowspace as your laptop can be larger without making the laptop larger too. In a browser, its own zoom (⌘/Ctrl + and −) does the same thing; the desktop app has no zoom of its own, so ⌘ + and ⌘ − drive this setting instead.",
      "Contexts (work / volunteer / personal) let you filter the whole app to one part of life. Tag a task with @w, @v or @p to override its group's context, and @pin surfaces a personal task even while Work is selected.",
    ],
  },
  {
    title: "Finding a task",
    body: [
      "Search in the header (or \u2318K / Ctrl-K) searches the current Plan week and the Bucket together \u2014 or either alone with the scope chips. Results show where each task lives (day of the week, or bucket stage) and its group; picking one jumps to that tab, opens the group and flashes the task. Group names match too, so searching a group lists everything in it.",
    ],
  },
  {
    title: "Safety nets",
    body: [
      "Everything autosaves a moment after you stop editing. If the file changed on disk meanwhile — another device, or an editor like Obsidian — Nowspace never overwrites silently: a banner offers Compare (see exactly what differs), Keep mine, or Reload.",
      "Without a connection — a tunnel, a flight, a VPN that is off — a crossed-out cloud appears in the header, and you can go on editing this week, next week and the bucket, and moving tasks between them. Changes are kept on the device, also when you close the app or restart the phone, and it opens again without a connection. A dot on the cloud says some are waiting. Rest the mouse on it, or tap it, to see what needs a connection: starting a new week, bringing over tasks from last week, notes, goals, time tracking and settings.",
      "Back online with Nowspace open, your changes are merged into the files as they are by then, so what was done on another device stays too. Edits to a week that ended meanwhile go to that week. Only when the same text was changed in both places does the cloud stay, and lets you choose which to keep.",
      "When a new version of Nowspace is deployed, a pill appears offering a restart. Your data is never touched by updates — it's all in the vault files.",
    ],
  },
];

/** The funnel as a picture: where a captured thing can go, and what each
    move costs you in thinking. Drawn with currentColor and CSS variables so
    it reads in both themes, and scaled by viewBox so it survives a phone. */
function FunnelDiagram() {
  const box = { fill: "var(--bg-tertiary)", stroke: "var(--border-strong)" };
  const label = { fill: "var(--text)", fontSize: 11, fontWeight: 600 };
  const sub = { fill: "var(--text-tertiary)", fontSize: 8.5 };
  return (
    <svg viewBox="0 0 520 200" className="w-full my-2" role="img"
      aria-label="Capture, shaping, ready, then a weekday — with dormant and discarded as exits">
      <defs>
        <marker id="fa" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" fill="var(--text-tertiary)" />
        </marker>
      </defs>
      {[["Captured", 8, "anything, unjudged"], ["Shaping", 138, "one question at a time"],
        ["Ready", 268, "next action + size"], ["A weekday", 398, "it leaves the bucket"]].map(([name, x, hint], i) => (
        <g key={name as string}>
          <rect x={x as number} y={20} width={114} height={44} rx={8} {...box} strokeWidth={1} />
          <text x={(x as number) + 57} y={40} textAnchor="middle" {...label}>{name}</text>
          <text x={(x as number) + 57} y={54} textAnchor="middle" {...sub}>{hint}</text>
          {i < 3 && <line x1={(x as number) + 116} y1={42} x2={(x as number) + 128} y2={42}
            stroke="var(--text-tertiary)" strokeWidth={1.5} markerEnd="url(#fa)" />}
        </g>
      ))}
      {/* the two exits, reachable from anywhere on the left of the line */}
      {[["Dormant", 138, "wakes on a date"], ["Discarded", 268, "with a reason"]].map(([name, x, hint]) => (
        <g key={name as string}>
          <line x1={(x as number) + 57} y1={66} x2={(x as number) + 57} y2={116}
            stroke="var(--text-tertiary)" strokeWidth={1.2} strokeDasharray="3 3" markerEnd="url(#fa)" />
          <rect x={x as number} y={120} width={114} height={44} rx={8} {...box} strokeWidth={1} />
          <text x={(x as number) + 57} y={140} textAnchor="middle" {...label}>{name}</text>
          <text x={(x as number) + 57} y={154} textAnchor="middle" {...sub}>{hint}</text>
        </g>
      ))}
      <text x={8} y={188} {...sub}>Only Ready reaches a weekday. Dormant and Discarded are exits, not failures.</text>
    </svg>
  );
}

export default function HelpGuide({ onClose, initialSection }: { onClose: () => void; initialSection?: string }) {
  // Land on the section the ? came from. The guide's screenshots load late
  // and move everything below them, so a single scroll on mount aims at a
  // layout that no longer exists a moment later — keep nudging until the
  // heading is actually at the top, then stop.
  useEffect(() => {
    if (!initialSection) return;
    let tries = 0;
    const id = setInterval(() => {
      const el = document.getElementById(`guide-${initialSection}`);
      const scroller = el?.closest<HTMLElement>(".overflow-y-auto");
      if (el && scroller) {
        const delta = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
        if (Math.abs(delta) < 4) { clearInterval(id); return; }
        scroller.scrollTop += delta;
      }
      if (++tries > 12) clearInterval(id);   // ~1s, then leave it alone
    }, 80);
    return () => clearInterval(id);
  }, [initialSection]);

  return (
    <div className="fixed inset-0 z-[110] flex items-start justify-center p-4 sm:p-8 overflow-y-auto"
      style={{ backgroundColor: "rgb(0 0 0 / 0.55)" }} onClick={onClose}>
      <div className="w-full max-w-2xl rounded-xl shadow-2xl p-5 sm:p-6 my-4"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--card-border)" }}
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold" style={{ color: "var(--text)" }}>The Nowspace guide</h2>
          <button onClick={onClose} className="text-lg leading-none" style={{ color: "var(--text-tertiary)" }} aria-label="Close" title="Close"><Icon name="close" size={18} /></button>
        </div>
        <div className="space-y-6">
          {SECTIONS.map((sec) => (
            <section key={sec.title} id={sec.id ? `guide-${sec.id}` : undefined} style={{ scrollMarginTop: 8 }}>
              <h3 className="text-sm font-semibold mb-1.5" style={{ color: "var(--text)" }}>{sec.title}</h3>
              {sec.body.map((p, i) => (
                <p key={i} className="text-xs leading-relaxed mb-1.5" style={{ color: "var(--text-secondary)" }}>{p}</p>
              ))}
              {sec.diagram === "funnel" && <FunnelDiagram />}
              {sec.img && (
                <img src={sec.img} alt={sec.imgAlt || sec.title}
                  className={`w-full ${sec.imgClass || ""} rounded-lg my-2`}
                  style={{ border: "1px solid var(--border-strong)" }} />
              )}
              {sec.items && (
                <ul className="space-y-1.5 mt-2">
                  {sec.items.map((it) => (
                    <li key={it.icon ?? it.label ?? it.text} className="flex items-start gap-2 text-xs leading-relaxed">
                      <span className="shrink-0 w-8 inline-flex justify-center py-0.5 font-semibold rounded px-1"
                        style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text)" }}>{it.icon ? <Icon name={it.icon} size={16} /> : it.label}</span>
                      <span style={{ color: "var(--text-secondary)" }}>{it.text}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
