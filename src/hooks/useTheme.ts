import { useEffect } from "react";
import { useSettings } from "./useMail";

/** Applies the light/dark class from settings, following the OS in "system" mode. */
export function useTheme() {
  const { data } = useSettings();
  const theme = data?.theme ?? "system";

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && mq.matches);
      document.documentElement.classList.toggle("dark", dark);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
}
