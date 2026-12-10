/**
 * System notifications for things that need the user while the window is not focused.
 * Permission is asked the first time a notification would be shown, never on page load
 * (DESIGN.md, Shell: attention reaches the user).
 */
export async function notifySystem(
  title: string,
  options: { body?: string; tag?: string; onClick?: () => void } = {},
): Promise<boolean> {
  if (!("Notification" in window) || document.hasFocus()) return false;
  try {
    if (Notification.permission === "default") await Notification.requestPermission();
  } catch (error) {
    console.warn("[notify] permission request failed", error);
    return false;
  }
  if (Notification.permission !== "granted") return false;
  const notification = new Notification(title, {
    body: options.body,
    tag: options.tag,
    icon: "/vataha-icon.svg",
  });
  notification.onclick = () => {
    window.focus();
    options.onClick?.();
    notification.close();
  };
  return true;
}
