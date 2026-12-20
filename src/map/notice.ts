/** A short message over the map ("No street near here"): one element, replaced by the next message, gone after a few seconds. */
let timer: ReturnType<typeof setTimeout> | undefined;

export function showNotice(text: string, ms = 4000): void {
  let e = document.getElementById('notice');
  if (!e) {
    e = document.createElement('div');
    e.id = 'notice';
    document.body.append(e);
  }
  e.textContent = text;
  e.hidden = false;
  clearTimeout(timer);
  const shown = e;
  timer = setTimeout(() => { if (shown.textContent === text) shown.hidden = true; }, ms);
}
