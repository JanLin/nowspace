import { Icon } from "./Icon";
// The done circle: the guide's task-open and task-done line icons at a fixed
// pixel size, so it looks the same on every platform (the old Unicode ○/✓
// glyphs did not). Open picks up currentColor from the wrapping button, so
// existing hover colour classes keep working; done is always the accent.
export default function TaskCheck({ done, size = 14 }: { done: boolean; size?: number }) {
  return done
    ? <Icon name="task-done" size={size} style={{ color: "var(--accent)" }} />
    : <Icon name="task-open" size={size} />;
}
