/** Use the same blocking browser dialog for form submissions, links and local changes. */
export function confirmAction(message: string, selectedLabel?: string) {
  return window.confirm(selectedLabel ? message.replace("{selection}", () => selectedLabel) : message);
}
