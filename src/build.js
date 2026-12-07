// Build switch. DEBUG is on only when the build has VITE_DEBUG=1 (the dev branch ships a .env with it; the release
// branch does not). With DEBUG off: no debug keys, no developer panels, no URL switches, no window.__* handles.
export const DEBUG = import.meta.env.VITE_DEBUG === '1';
/** the page's query string in debug builds; empty in release, so URL switches are locked */
export const urlParams = () => new URLSearchParams(DEBUG ? window.location.search : '');
