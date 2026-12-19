import { Icon } from "./Icon";
// The Nowspace philosophy — why the app is shaped the way it is. Mirrors
// docs/philosophy.md (the source for the future website); keep the two in
// step when editing. Opened from the ? help menu.

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "Write it down, then let go",
    body: [
      "A thought that is written down is a thought acknowledged — and parked. It might be a task, or something deeper that needs real thinking through some other day. In the age of AI it might be an idea at 3 a.m. that suddenly seems possible. The intention is never to spend time on the thought in the moment: capture it in seconds, trust that it's recorded, and return to your life.",
      "That trust is the whole trick. Once your mind believes the system, it stops rehearsing the list at night.",
    ],
  },
  {
    title: "Nowspace is for now — your vault is for knowledge",
    body: [
      "Nowspace deliberately does one thing: it manages now — this day, this week, this timer, this habit. The deeper organization of information belongs outside it, in your notes, where a second brain can grow at its own pace. Nowspace just gives that second brain a place to live day to day: the same plain files, the same folder, two views of one life.",
    ],
  },
  {
    title: "When you're stuck, lean on the tools",
    body: [
      "Getting started, staying focused, and ignoring the rest are skills — and Nowspace carries small tools for each.",
      "Focus (the compass needle) and the pomodoro timer: pick the one thing, bold it, start the timer. One task, one stretch of time.",
      "Ultra-focus: everything except the task at hand disappears behind curtains until you're done. What you can't see can't tempt you.",
      "Contexts: separate work, volunteer and private life — and during work hours, show only work. If you work from home, this is the fence that keeps private things from creeping into the workday.",
      "The pin: some private things genuinely must happen during work hours. Pin them — deliberate exceptions instead of an open gate.",
      "The white elephant (the steps icon): when something feels too tough to start, break it into baby steps. The first step is usually laughably small. That's the point.",
    ],
  },
  {
    title: "Big things shrink when you split them",
    body: [
      "A task that turns out to be a project doesn't have to loom. Split it with the white elephant, and when it deserves it, make it an epic: every step you finish is recorded as its own completed task on the day you did it. Progress becomes visible daily — the honest antidote to \"I worked all day and finished nothing.\"",
    ],
  },
  {
    title: "Horizons, not deadlines",
    body: [
      "Nowspace intentionally puts no dates on tasks. Dates manufacture stress and then expire into guilt. Instead, tasks live on gentle horizons — this week, next week, someday — and carry a simple priority: A must happen today, B should, C can, D is optional.",
      "Protect your A's, and don't let the rest creep in. A day with three finished A-tasks is a good day, whatever else happened.",
    ],
  },
  {
    title: "Debt and pattern are different things",
    body: [
      "A missed bill is owed; a missed practice is not. Software that models both the same way gets both wrong — obligations lose their deadline, or rituals acquire an overdue pile. Nowspace keeps them apart on purpose, and the test is one sentence: if missing it creates debt someone can collect, it's a task; if missing it only breaks a pattern, it's a habit.",
      "Recurring tasks are the one place a date exists — and even there it is a quiet fact on the copy, never an overdue state, never a color change. The date says when the obligation comes round; it does not accuse.",
    ],
  },
  {
    title: "A miss accuses the schedule, not you",
    body: [
      "When a recurring task keeps not happening, the interesting question is never \"why are you failing?\" — it is \"is this schedule real?\" So misses are recorded against the template, invisibly, and surface once, in the weekly review, as a question about the cadence. Wrong cadence, too big, or not a task at all: those are the honest answers, and adjusting the schedule to match reality is a correction, not a defeat.",
    ],
  },
  {
    title: "One copy, ever",
    body: [
      "There is no state in which recurring work piles up, because piling up is not discouraged — it is unrepresentable. A list with thirty overdue copies of the same chore has stopped being a plan and become a feeling, and it is not a feeling that helps.",
    ],
  },
  {
    title: "The review is the only reminder",
    body: [
      "Recurring work — even the customer visit that's now overdue — waits for the weekly review, where you have context and can actually decide. This is the same principle as everywhere else in Nowspace: nothing interrupts you, because a reminder that arrives when you can't act on it does nothing except make the loop louder.",
    ],
  },
  {
    title: "Balance is a practice",
    body: [
      "Habits in Nowspace are subtle reminders, not chores — a nudge to give good habits a chance and bad ones a challenge.",
      "And beyond the app: listen to your body. Don't let the desk, or the AI, overrule your life. The point of recording everything is to be able to stop thinking about it — take the mental break; the system will still know everything when you return.",
    ],
  },
  {
    title: "Bounded work, or no work",
    body: [
      "An unbounded task cannot be finished, so it cannot be closed, so it stays. It doesn't stay in the list — it stays in you, resurfacing on walks and at two in the morning, costing far more than the work would have. Nowspace refuses to schedule anything that hasn't been bound, not to be strict, but because scheduling an unbounded thing is a promise neither you nor the software can keep.",
      "Shaping is real work and gets real time. It is not administration.",
    ],
  },
  {
    title: "The limit is the feature",
    body: [
      "Four carried topics, and the software refuses the fifth. A limit that can be exceeded is a suggestion, and suggestions don't force trade-offs. The moment you have to decide what leaves is the only moment in the system where genuine prioritisation happens — so it is deliberately unavoidable, and deliberately rare.",
    ],
  },
  {
    title: "Capture is never judged",
    body: [
      "There are no required fields at capture, no categories to choose, no questions asked. This is the one place friction is unacceptable, because the entire value of an inbox is the trust that lets you let go of a thought. Judge at capture and the mind stops handing things over, which returns you to holding them yourself — the exact problem the inbox was for.",
      "All filtering happens later, in daylight, once a week.",
    ],
  },
  {
    title: "Nowspace does not interrupt you",
    body: [
      "No notifications about overdue work. No badges, no red counts, no streaks you can break, no nudges engineered to pull you back. A reminder about something you failed three weeks running arrives when you can't act on it and does nothing except make the loop louder — it converts your list into a source of guilt, and guilt is not a scheduling mechanism.",
      "Everything that needs your attention waits for the weekly review, where you have context and can actually decide. The trigger is a ritual you own, not a timer we set. This is the same principle as the rest of Nowspace: your attention is yours, and the software does not have a claim on it. No hidden hooks applies to your time as much as to your data.",
    ],
  },
  {
    title: "What we measure, and what we refuse to",
    body: [
      "We measure the system: how long topics sit unbound, how they leave, what fraction of an area's work never actually gets done. Those numbers tell you whether your setup is working.",
      "We do not measure you. There is no score for thinking, because thinking cannot be verified and anything scored eventually gets performed instead of done. You can track whether you opened the slate. You cannot track whether you thought, and Nowspace will not pretend otherwise.",
    ],
  },
  {
    title: "Dormant is a decision",
    body: [
      "Parking something with a date is a legitimate outcome, not a failure state, and it is the difference between a calm list and a heavy one. Most of what feels like too much work is actually too much undecided work.",
    ],
  },
  {
    title: "Nowspace hands over paths, never content",
    body: [
      "When you hand work to an agent, Nowspace tells it where to look. It never reads your notes and passes them along. Access is enforced where it can actually be enforced — by the operating system, outside this application — and Nowspace's job is to make sure the request you're about to make stays inside one area.",
      "This is deliberate humility about what a note-taking application can promise. Software that implements its own access control and asks you to trust it has given you a feeling rather than a boundary.",
    ],
  },
  {
    title: "Areas do not leak into each other",
    body: [
      "One area, one agent, one body of material. There is no way to ask an agent about two customers at once, and there won't be. If you need the comparison, that is a signal about how your notes are organised, not a limitation to work around.",
    ],
  },
  {
    title: "The agent answers your question; it does not choose it",
    body: [
      "Nothing an agent produces enters your plan directly. It arrives in your inbox, unjudged and unpromoted, and waits for the same weekly decision as everything else you capture. The single most valuable thing in this system is your own judgment about what deserves your attention, and it is the last thing that should be automated away.",
    ],
  },
  {
    title: "Sovereign by design",
    body: [
      "Everything Nowspace knows lives in plain, readable files on a disk you control. No accounts, no cloud you can't leave, no lock-in — open the folder in any editor and it's all just there, yours. This was a founding motivation, not an afterthought: a second brain you don't own is someone else's brain.",
    ],
  },
  {
    title: "Where it came from",
    body: [
      "Nowspace grew out of my own Obsidian vault. The knowledge lived happily there, but managing time on top of it became too complex — and the zen moment I was chasing (not worrying, because it's recorded for later) kept slipping away. So I built the missing surface: the calm, daily view onto files I already owned.",
    ],
  },
  {
    title: "If you want to read more",
    body: [
      "Getting Things Done — David Allen. The origin of capture-everything, horizons and the trusted system.",
      "Building a Second Brain — Tiago Forte. Why your notes deserve a life outside your head, and how to give them one.",
    ],
  },
];

export default function Philosophy({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[110] flex items-start justify-center p-4 sm:p-8 overflow-y-auto"
      style={{ backgroundColor: "rgb(0 0 0 / 0.55)" }} onClick={onClose}>
      <div className="w-full max-w-2xl rounded-xl shadow-2xl p-5 sm:p-6 my-4"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--card-border)" }}
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-semibold" style={{ color: "var(--text)" }}>The Nowspace philosophy</h2>
          <button onClick={onClose} className="text-lg leading-none" style={{ color: "var(--text-tertiary)" }} aria-label="Close" title="Close"><Icon name="close" size={18} /></button>
        </div>
        <p className="text-xs leading-relaxed mb-4" style={{ color: "var(--text-secondary)" }}>
          Nowspace exists so that <em>now</em> can be calm. Everything in it serves one
          goal: to let you enjoy life — and sleep — because whatever is on your mind
          has a place to live that isn't your head.
        </p>
        <div className="space-y-5">
          {SECTIONS.map((sec) => (
            <section key={sec.title}>
              <h3 className="text-sm font-semibold mb-1.5" style={{ color: "var(--text)" }}>{sec.title}</h3>
              {sec.body.map((p, i) => (
                <p key={i} className="text-xs leading-relaxed mb-1.5" style={{ color: "var(--text-secondary)" }}>{p}</p>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
