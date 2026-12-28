export const getTokenSubject = (token: string): string | undefined => {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part)) return;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const { sub } = JSON.parse(atob(payload));
    if (typeof sub === "string" && sub.trim()) return sub;
  } catch {
    return undefined;
  }
};
