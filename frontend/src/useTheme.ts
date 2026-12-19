import { useState, useEffect } from "react";

export type Theme = "light" | "dark" | "system";

const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

/** The theme: a choice (light, dark, or follow the device, the default) and
 *  what that choice comes to right now. The header's switch shows the
 *  latter: the moon when dark is on, the sun when light is. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem("nowspace-theme") as Theme | null;
    return stored || "system";
  });
  const [deviceDark, setDeviceDark] = useState(systemDark);
  const dark = theme === "dark" || (theme === "system" && deviceDark);

  // Follow the device as it changes (sunset, a manual switch), whatever the
  // choice is: only "system" acts on it, but the value stays current.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => setDeviceDark(mq.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    // The markdown editor takes its palette from the nearest
    // data-color-mode ancestor. Setting it on <html> means every editor —
    // the note, the day's notes, anything added later — follows the theme
    // without each one having to remember to ask. Both were pinned to
    // "light", which is why a dark app had a white note in it.
    root.setAttribute("data-color-mode", dark ? "dark" : "light");
  }, [dark]);

  useEffect(() => { localStorage.setItem("nowspace-theme", theme); }, [theme]);

  return { theme, setTheme, dark };
}
