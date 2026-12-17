// P674: the website address the browser surface copies (and opens outside the App): the page shown now, else the
// route's target; none once the website is known to be unavailable. It does not wait for the page to load.
export function browserShareTarget(unavailable: boolean, currentTarget: string, target: string): string {
  if (unavailable) return '';
  return currentTarget || target;
}
