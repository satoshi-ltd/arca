let saved = null;
export const rememberTheme = (theme) => {
  saved = theme || null;
};
export const crashScheme = (system, theme = saved) =>
  theme === "light" || theme === "dark" ? theme : system === "dark" ? "dark" : "light";
