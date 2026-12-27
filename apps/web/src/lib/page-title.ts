/** A route's `head`: names the browser tab after the page. */
export const pageTitle = (title: string) => ({ meta: [{ title: `${title} · capp` }] });
