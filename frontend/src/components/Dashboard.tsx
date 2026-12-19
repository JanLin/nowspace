import { useEffect, useState } from "react";
import { api, type MemoryResponse } from "../api";

export default function Dashboard() {
  const [memory, setMemory] = useState<MemoryResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .getMemory()
      .then(setMemory)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="py-12 text-center text-theme-tertiary">Loading...</div>;
  }

  if (!memory) {
    return (
      <div className="py-12 text-center text-theme-tertiary">
        Could not load memory data.
      </div>
    );
  }

  const maxScore = 5;

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-semibold text-theme">
        Pillar Balance
      </h2>

      {/* Bar chart */}
      <div className="space-y-3">
        {memory.pillar_balance.map((pillar) => (
          <div key={pillar.name}>
            <div className="flex justify-between text-sm mb-1">
              <span className="text-theme">{pillar.name}</span>
              <span className="text-theme-secondary font-mono">
                {pillar.score}/{maxScore}
              </span>
            </div>
            <div className="h-3 bg-theme-tertiary rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${(pillar.score / maxScore) * 100}%`,
                  backgroundColor:
                    pillar.score <= 2
                      ? "var(--red-text)"
                      : pillar.score <= 3
                        ? "var(--amber-text)"
                        : "var(--accent)",
                }}
              />
            </div>
          </div>
        ))}
      </div>

      {/* Patterns */}
      <div>
        <h3 className="text-sm font-semibold text-theme mb-2">
          Patterns & Traps
        </h3>
        <ul className="space-y-1">
          {memory.patterns.map((p, i) => (
            <li key={i} className="text-sm text-theme-secondary flex items-start gap-2">
              <span className="text-[var(--amber-text)] mt-0.5">!</span>
              {p}
            </li>
          ))}
        </ul>
      </div>

      {/* Goals */}
      <div>
        <h3 className="text-sm font-semibold text-theme mb-2">
          Long Term Goals
        </h3>
        <ul className="space-y-1">
          {memory.goals.map((g, i) => (
            <li key={i} className="text-sm text-theme-secondary flex items-start gap-2">
              <span className="text-theme-active mt-0.5">*</span>
              {g}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
