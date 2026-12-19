import { useState, useEffect } from "react";
import { api } from "../api";

export default function Goals() {
  const [goals, setGoals] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchGoals = async () => {
    setLoading(true);
    setError("");
    try {
      const data = await api.getGoals();
      setGoals(data.goals);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch goals");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchGoals();
  }, []);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-theme">Weekly Goals</h2>
        <button
          onClick={fetchGoals}
          disabled={loading}
          className="px-3 py-1.5 text-sm text-theme-secondary border border-theme-strong rounded-lg hover:bg-theme-secondary disabled:opacity-50 transition-colors"
        >
          {loading ? "Loading..." : "Refresh"}
        </button>
      </div>

      <p className="text-xs text-theme-tertiary">
        Work goals that guide weekday prioritisation
      </p>

      {error && (
        <div className="p-3 bg-[var(--red-bg)] text-[var(--red-text)] rounded-lg text-sm">
          {error}
        </div>
      )}

      {goals.length > 0 ? (
        <div className="space-y-1">
          {goals.map((goal, i) => (
            <div
              key={i}
              className="flex items-start gap-2 py-1.5 px-2 rounded hover:bg-theme-secondary text-sm"
            >
              <span className="text-theme-active mt-0.5 shrink-0">&#9679;</span>
              <span className="text-theme">{goal}</span>
            </div>
          ))}
        </div>
      ) : (
        !loading && (
          <div className="py-8 text-center text-theme-tertiary text-sm">
            No goals set for this week
          </div>
        )
      )}
    </div>
  );
}
